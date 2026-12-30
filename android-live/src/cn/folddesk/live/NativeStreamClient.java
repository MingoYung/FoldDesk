package cn.folddesk.live;

import android.net.Network;
import android.os.SystemClock;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.drafts.Draft_6455;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONObject;

import java.io.IOException;
import java.net.Socket;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;

/**
 * Direct Pinned-TLS WebSocket client for Fold Desk Turbo mode (/stream).
 * Binds strictly to Android's verified physical non-VPN Network, pins the host's SHA-256 leaf
 * certificate before sending any credentials, disables Nagle (TCP_NODELAY), feeds binary H.264
 * frames straight into NativeVideoView's hardware MediaCodec, and carries control JSON with ~1ms overhead.
 */
final class NativeStreamClient implements AutoCloseable {
    interface Listener {
        void onControlMessage(JSONObject packet);
        void onTelemetry(JSONObject stats);
        void onClosed(String reason);
    }

    private static final int HEADER_SIZE = 20;
    private static final byte MSG_VIDEO_H264 = 0x01;
    private static final int MAX_WS_FRAME = 4 * 1024 * 1024;
    private static final int MAX_OUTBOUND_QUEUE = 64;
    private static final int DELTA_SHED_THRESHOLD = 6;

    // Send the mic gate on the same path as PCM. Otherwise the separate
    // control writer can deliver 'enabled' after the first cached voice frame.
    private final Object voiceLock=new Object();
    private boolean voiceEnabled;
    private boolean voiceCommand(WebSocketClient client,String json,boolean enabled) {
        synchronized(voiceLock) {
            voiceEnabled=false;
            if(closed.get() || !client.isOpen())return false;
            try {
                client.send(json);
                txBytes.addAndGet(json.length());
                voiceEnabled=enabled;
                return true;
            } catch(RuntimeException disconnected) {return false;}
        }
    }

    final SessionAudio sounds=new SessionAudio(new SessionAudio.Events(){
        public void send(byte[] packet){
            WebSocketClient client=ws;
            if(client!=null&&!closed.get()&&client.isOpen()){
                // Tolerate momentary control traffic without accumulating stale microphone packets.
                long until=SystemClock.elapsedRealtime()+8;
                while(client.hasBufferedData() && SystemClock.elapsedRealtime()<until && !closed.get())SystemClock.sleep(1);
                synchronized(voiceLock){
                    if(!voiceEnabled || client.hasBufferedData() || closed.get() || !client.isOpen())return;
                    client.send(packet);
                    txBytes.addAndGet(packet.length);
                }
            }
        }
        public void failed(boolean mic){
            JSONObject p=new JSONObject();
            try{p.put("type","localAudioError").put("mic",mic);}catch(Exception ignored){}
            listener.onControlMessage(p);
        }
    });
    volatile DesktopRecording recording;
    String desktopMode="1080";
    private final NativeVideoView videoView;
    private final Listener listener;
    private final AtomicBoolean closed = new AtomicBoolean();
    private final AtomicLong rxBytes = new AtomicLong();
    private final AtomicLong txBytes = new AtomicLong();
    private final AtomicLong videoBytes = new AtomicLong();
    private final LinkedBlockingQueue<String> outboundQueue = new LinkedBlockingQueue<>(MAX_OUTBOUND_QUEUE);
    private volatile WebSocketClient ws;
    private volatile Socket rawSocket;
    private volatile Thread writerThread;
    String switchProof;
    private final StreamHealth health=new StreamHealth();
    private volatile boolean standby;
    private volatile long nextHeartbeat;

    void standby(boolean on) {
        if(on){
            standby=true;
            nextHeartbeat=SystemClock.elapsedRealtime()+12000;
            outboundQueue.clear();
            sounds.stopMic();
            sounds.playback(false);
        }else{
            lastSampleMs=health.reset(SystemClock.elapsedRealtime());
            lastRxBytes=rxBytes.get();
            lastTxBytes=txBytes.get();
            lastVideoBytes=videoBytes.get();
            standby=false;
        }
    }
    boolean standbyAlive(long now){
        WebSocketClient client=ws;
        return !closed.get() && client!=null && client.isOpen() && health.standbyAlive(now);
    }
    boolean recentReply() {
        return !closed.get() && health.recent(SystemClock.elapsedRealtime());
    }
    private volatile int lastRttMs = -1;
    private ScheduledExecutorService ticker;
    private long lastSampleMs;
    private long lastRxBytes;
    private long lastTxBytes;
    private long lastVideoBytes;

    private final long stream;
    NativeStreamClient(NativeVideoView videoView, Listener listener) {
        this.videoView = videoView;
        stream=videoView.reserveStream();
        this.listener = listener;
    }

    private volatile boolean cancelled;
    private volatile boolean verified;
    boolean reachedHost(){return verified;}
    boolean connected(){
        WebSocketClient link=ws;
        return !cancelled && !closed.get() && link!=null && link.isOpen();
    }
    void repairDecoder(int expected) {
        if(!standby && connected()) videoView.repairDecoder(stream,expected);
    }
    // Closing only the old dial socket unblocks TCP/TLS. Audio, decoder and
    // WebSocket teardown are still owned by the serial worker.
    void cancelDial(){
        cancelled=true;
        Socket pending=rawSocket;
        if(pending!=null)new Thread(()->{
            try{pending.close();}catch(IOException ignored){}
        },"FoldDesk-cancel-dial").start();
    }
    private void checkDial() throws IOException{
        if(cancelled || closed.get())throw new IOException("会话已取消");
    }

    /** Connect synchronously (call on LiveBridge worker thread). Throws IOException on failure. */
    void connect(Network net, String httpsEndpoint, String pin, String token, String deviceName) throws Exception {
        URI base = new URI(PinnedHttps.endpoint(httpsEndpoint));
        String host = base.getHost();
        int port = base.getPort() > 0 ? base.getPort() : 443;
        URI wsUri = new URI("wss", null, host, port, "/stream", null, null);
        String bareHost = PinnedHttps.unbracket(host);
        boolean ipLiteral = PinnedHttps.isIpLiteral(bareHost);
        java.net.InetAddress[] targets = ipLiteral
                ? new java.net.InetAddress[]{ java.net.InetAddress.getByName(bareHost) }
                : RouteRace.bounded(()->net.getAllByName(bareHost),this::checkDial,4500);
        if (targets == null || targets.length == 0) {
            throw new IOException("无法解析电脑地址");
        }

        Socket sock=SignalSockets.media(net.getSocketFactory(),targets,port,this::checkDial);
        rawSocket=sock;
        checkDial();
        sock.setTcpNoDelay(true);
        try { sock.setReceiveBufferSize(262144); } catch (IOException ignored) {}
        sock.setSoTimeout(5000);

        SSLContext ctx = PinnedHttps.createPinnedContext(pin);
        SSLSocket tls = (SSLSocket) ctx.getSocketFactory().createSocket(sock, bareHost, port, true);
        rawSocket = tls;
        checkDial();
        tls.setTcpNoDelay(true);
        tls.startHandshake();
        PinnedHttps.verifyCertificate((X509Certificate) tls.getSession().getPeerCertificates()[0], pin);
        verified=true;
        tls.setSoTimeout(0);

        Map<String, String> headers = new HashMap<>();
        headers.put("Authorization", "Bearer " + token);
        headers.put("X-FoldDesk-Screen",desktopMode);
        if(switchProof!=null)headers.put("X-FoldDesk-Switch", switchProof);
        if (deviceName != null && !deviceName.isEmpty()) {
            headers.put("X-FoldDesk-Device", deviceName);
        }

        final AtomicBoolean opened = new AtomicBoolean();
        WebSocketClient client = new WebSocketClient(
                wsUri, new Draft_6455(Collections.emptyList(), MAX_WS_FRAME), headers, 4000
        ) {
            @Override protected void onSetSSLParameters(javax.net.ssl.SSLParameters sslParameters) {
                // Leaf certificate SHA-256 was already pinned & verified before WebSocket handshake.
            }

            @Override public void onOpen(ServerHandshake hs) {
                opened.set(true);
            }

            @Override public void onMessage(ByteBuffer bytes) {
                if (closed.get() || standby || bytes == null) return;
                int len = bytes.remaining();
                rxBytes.addAndGet(len);
                if(len==961 && bytes.get(bytes.position())==2){sounds.receive(bytes);return;}
                if (len <= HEADER_SIZE) return;
                bytes.order(ByteOrder.BIG_ENDIAN);
                int start = bytes.position();
                byte msgType = bytes.get(start);
                if (msgType != MSG_VIDEO_H264) return;
                int sequence = bytes.getInt(start + 6);
                int width = bytes.getShort(start + 2) & 0xFFFF;
                int height = bytes.getShort(start + 4) & 0xFFFF;
                long ptsUs = bytes.getLong(start + 12);
                int payloadLen = len - HEADER_SIZE;
                videoBytes.addAndGet(payloadLen);
                if(width>0 && height>0)health.picture(SystemClock.elapsedRealtime());
                DesktopRecording sink=recording;
                if(sink!=null) {
                    try {sink.frame(NativeStreamClient.this,bytes,start+HEADER_SIZE,payloadLen,width,height,sequence,ptsUs);}
                    catch(RuntimeException ex){sink.finish("录制中止");}
                }
                try {
                    videoView.submitFrame(stream,bytes, start + HEADER_SIZE, payloadLen, width, height, sequence, ptsUs);
                } catch (RuntimeException unexpected) { videoView.recoverFrame(stream); }
            }

            @Override public void onMessage(String text) {
                if (closed.get() || text == null || text.length() > 8192) return;
                rxBytes.addAndGet(text.length());
                try {
                    JSONObject pkt = new JSONObject(text);
                    if ("pong".equals(pkt.optString("type"))) {
                        health.pong(SystemClock.elapsedRealtime());
                        long sentAt = pkt.optLong("t", 0L);
                        if (sentAt > 0L) {
                            long delta = SystemClock.elapsedRealtime() - sentAt;
                            if (delta >= 0 && delta < 30000) lastRttMs = (int) delta;
                        }
                        return;
                    }
                    if("status".equals(pkt.optString("type"))&&pkt.optInt("audioV")==1)
                        pkt.put("localSilenced",sounds.status(pkt.optBoolean("micDemand")&&"watching".equals(pkt.optString("micWatch"))));
                    listener.onControlMessage(pkt);
                } catch (Exception ignored) {}
            }

            @Override public void onClose(int code, String reason, boolean remote) {
                if (closed.compareAndSet(false, true)) {
                    stopWriterAndTicker();
                    videoView.deactivate(stream);
                    listener.onClosed(reason != null && !reason.isEmpty() ? reason : "极速直连通道已断开");
                }
            }

            @Override public void onError(Exception ex) {
                if (opened.get() && closed.compareAndSet(false, true)) {
                    stopWriterAndTicker();
                    videoView.deactivate(stream);
                    listener.onClosed("极速直连通道已中断");
                }
            }
        };
        ws = client;
        client.setTcpNoDelay(true);
        client.setConnectionLostTimeout(0);
        client.setSocket(tls);
        checkDial();
        boolean ok = client.connectBlocking(4, TimeUnit.SECONDS);
        if (!ok || !opened.get()) {
            try { client.close(); } catch (RuntimeException ignored) {}
            try { tls.close(); } catch (IOException ignored) {}
            throw new IOException("电脑不支持极速原生通道或连接超时");
        }

        synchronized(this) {
            if(closed.get() || !videoView.activate(stream,new NativeVideoView.Callbacks() {
                @Override public void onNeedKeyframe() {
                    sendText("{\"type\":\"keyframe\"}");
                }
                @Override public void onVideoSizeChanged(int width, int height) {
                    emitTelemetryNow();
                }
            }))throw new IOException("直连已结束或被新连接替换");
            startWriter(client);
            startTicker();
        }
    }

    private void startWriter(final WebSocketClient client) {
        Thread t = new Thread(() -> {
            while (!closed.get()) {
                String msg;
                try {
                    msg = outboundQueue.take();
                } catch (InterruptedException e) {
                    break;
                }
                if (closed.get() || !client.isOpen()) break;
                try {
                    client.send(msg);
                    txBytes.addAndGet(msg.length());
                } catch (RuntimeException err) {
                    if (closed.get()) break;
                }
            }
        }, "folddesk-turbo-tx");
        t.setDaemon(true);
        writerThread = t;
        t.start();
    }

    boolean sendText(String json) {
        WebSocketClient client = ws;
        if (closed.get() || client == null || !client.isOpen() || json == null) return false;
        // Both lifecycle callbacks can arrive first. Never drop the pause with a queue clear.
        if(json.contains("\"standby\"") || json.contains("\"resume\"")) {
            try {
                String type=new JSONObject(json).optString("type");
                if("standby".equals(type) || "resume".equals(type)){
                    outboundQueue.clear();
                    client.send(json);
                    txBytes.addAndGet(json.length());
                    return true;
                }
            } catch(org.json.JSONException | RuntimeException invalid) {return false;}
        }
        if(json.contains("\"microphone\"")) {
            try {
                JSONObject command=new JSONObject(json);
                if("microphone".equals(command.optString("type")))
                    return voiceCommand(client,json,command.getBoolean("enabled"));
            } catch(org.json.JSONException invalid) {return false;}
        }
        if(standby && json.contains("\"keyframe\""))return false;
        // Shed stale relative pointer deltas immediately under outbound congestion; never drop button/key events.
        if (outboundQueue.size() >= DELTA_SHED_THRESHOLD && json.contains("\"pointerDelta\"")) {
            return false;
        }
        return outboundQueue.offer(json);
    }

    private void startTicker() {
        lastSampleMs = health.reset(SystemClock.elapsedRealtime());
        lastRxBytes = 0;
        lastTxBytes = 0;
        lastVideoBytes = 0;
        ticker = Executors.newSingleThreadScheduledExecutor();
        ticker.scheduleAtFixedRate(() -> {
            if (closed.get()) return;
            if(standby){
                long now=SystemClock.elapsedRealtime();
                if(now>=nextHeartbeat){
                    nextHeartbeat=now+12000;
                    sendText("{\"type\":\"ping\",\"t\":"+now+"}");
                }
                return;
            }
            if(health.expired(SystemClock.elapsedRealtime())) {
                close();
                listener.onClosed("直连心跳超时");
                return;
            }
            videoView.retrySync();
            sendText("{\"type\":\"ping\",\"t\":" + SystemClock.elapsedRealtime() + "}");
            emitTelemetryNow();
        }, 200, 1000, TimeUnit.MILLISECONDS);
    }

    private void emitTelemetryNow() {
        if (closed.get()) return;
        long now = SystemClock.elapsedRealtime();
        long elapsedMs = Math.max(100L, now - lastSampleMs);
        long curRx = rxBytes.get();
        long curTx = txBytes.get();
        long curVid = videoBytes.get();
        double sec = elapsedMs / 1000.0;
        double downBps = Math.max(0L, curRx - lastRxBytes) * 8.0 / sec;
        double upBps = Math.max(0L, curTx - lastTxBytes) * 8.0 / sec;
        double vidBps = Math.max(0L, curVid - lastVideoBytes) * 8.0 / sec;
        lastSampleMs = now;
        lastRxBytes = curRx;
        lastTxBytes = curTx;
        lastVideoBytes = curVid;
        try {
            JSONObject obj = new JSONObject();
            obj.put("route", "direct");
            obj.put("upBps", upBps);
            obj.put("downBps", downBps);
            obj.put("upBytes", curTx);
            obj.put("downBytes", curRx);
            obj.put("videoBps", vidBps);
            obj.put("hasTrafficSample", true);
            obj.put("hasVideoSample", curVid > 0);
            obj.put("videoFps", videoView.sampleFps());
            obj.put("rendered", videoView.renderedFrames());
            if (lastRttMs >= 0) obj.put("rttMs", lastRttMs);
            obj.put("jitterMs", 0);
            obj.put("videoWidth", videoView.getVideoWidth());
            obj.put("videoHeight", videoView.getVideoHeight());
            listener.onTelemetry(obj);
        } catch (Exception ignored) {}
    }

    private synchronized void stopWriterAndTicker() {
        sounds.close();
        DesktopRecording sink=recording;
        recording=null;
        if(sink!=null)sink.finish("连接结束");
        ScheduledExecutorService t = ticker;
        ticker = null;
        if (t != null) t.shutdownNow();
        outboundQueue.clear();
        Thread w = writerThread;
        writerThread = null;
        if (w != null && w != Thread.currentThread()) {
            w.interrupt();
            try { w.join(120); } catch (InterruptedException ignored) {}
        }
    }

    @Override public void close() {
        if (!closed.compareAndSet(false, true)) return;
        stopWriterAndTicker();
        videoView.deactivate(stream);
        WebSocketClient client = ws;
        ws = null;
        if (client != null) {
            try { if (client.isOpen()) client.send("{\"type\":\"disconnect\"}"); } catch (RuntimeException ignored) {}
            try { client.close(); } catch (RuntimeException ignored) {}
        }
        Socket sock = rawSocket;
        rawSocket = null;
        if (sock != null) {
            try { sock.close(); } catch (IOException ignored) {}
        }
    }
}
