package cn.folddesk.live;

import android.net.Network;
import android.os.SystemClock;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.net.URI;
import java.util.Collections;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import org.java_websocket.client.WebSocketClient;
import org.java_websocket.drafts.Draft_6455;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONObject;

/** Fixed public mailbox. Socket routing and TLS finish before the mailbox ID is sent. */
final class DiscoveryClient implements AutoCloseable {
    interface Guard { void check() throws IOException; }
    private static final String HOST="0.peerjs.com";
    private final PairChannel channel;
    private final ArrayBlockingQueue<String> inbox=new ArrayBlockingQueue<>(12);
    private volatile Socket transport;
    private volatile WebSocketClient ws;
    private volatile boolean ended;
    private static final String END="";

    DiscoveryClient(String token,String pin) throws Exception { channel=new PairChannel(token,pin); }
    private DiscoveryClient(PairChannel invitation) { channel=invitation; }
    static DiscoveryClient wakeClient(String token,String pin) throws Exception {
        return new DiscoveryClient(new PairChannel(token,pin,true));
    }

    private void finishInput() {
        ended=true;
        inbox.clear();
        inbox.offer(END);
    }
    private void connect(Network net,Guard guard) throws Exception {
        guard.check();
        InetAddress[] addresses=RouteRace.bounded(()->net.getAllByName(HOST),()->{
            guard.check();
            if(ended)throw new IOException("连接已结束");
        },4500);
        Socket connected=SignalSockets.connect(net.getSocketFactory(),addresses,()->{
            guard.check();
            if(ended)throw new IOException("连接已结束");
        });
        transport=connected;
        if(ended){connected.close();throw new IOException("连接已结束");}
        guard.check();
        connected.setSoTimeout(5000);
        SSLSocket tls=(SSLSocket)((SSLSocketFactory)SSLSocketFactory.getDefault()).createSocket(connected,HOST,443,true);
        transport=tls;
        SSLParameters params=tls.getSSLParameters();
        params.setEndpointIdentificationAlgorithm("HTTPS");
        tls.setSSLParameters(params);
        guard.check();
        tls.startHandshake();
        tls.setSoTimeout(0);
        guard.check();
        URI url=new URI("wss://"+HOST+"/peerjs?key=peerjs&id="+channel.phone+
                        "&token="+PairChannel.randomHex(24)+"&version=1.5.5");
        WebSocketClient client=new WebSocketClient(url,new Draft_6455(Collections.emptyList(),PairChannel.LIMIT),null,5000) {
            @Override public void onOpen(ServerHandshake response) {}
            @Override public void onMessage(String msg) {
                if(msg.length()>=PairChannel.LIMIT || !inbox.offer(msg)) {finishInput();close();}
            }
            @Override public void onClose(int code,String reason,boolean remote) {finishInput();}
            @Override public void onError(Exception error) {finishInput();}
        };
        ws=client;
        client.setSocket(tls);
        guard.check();
        if(!client.connectBlocking(5,TimeUnit.SECONDS))throw new IOException("公共信令连接超时");
    }
    // A busy subscription may complete poll/ack pairs faster than the interval.
    // Track the heartbeat across requests on this one WebSocket.
    private long heartbeat;
    private JSONObject await(String step,long deadline,Guard guard) throws Exception {
        if(heartbeat==0)heartbeat=SystemClock.elapsedRealtime()+12000;
        while(SystemClock.elapsedRealtime()<deadline) {
            guard.check();
            if(ended)throw new IOException("公共信令连接已结束");
            if((channel.host.startsWith("fdw-") || channel.call.startsWith("fdn-")) && SystemClock.elapsedRealtime()>=heartbeat){
                ws.send("{\"type\":\"HEARTBEAT\"}");
                heartbeat=SystemClock.elapsedRealtime()+12000;
            }
            String raw=inbox.poll(300,TimeUnit.MILLISECONDS);
            if(raw==null)continue;
            if(END.equals(raw))throw new IOException("公共信令不可用");
            JSONObject packet;
            try { packet=new JSONObject(raw); }
            catch (org.json.JSONException invalid) { continue; }
            String type=packet.optString("type");
            if("OPEN".equals(step) && "OPEN".equals(type))return packet;
            if("ID-TAKEN".equals(type) || "ERROR".equals(type) ||
                    (("EXPIRE".equals(type) || "LEAVE".equals(type)) && channel.host.equals(packet.optString("src"))))
                throw new IOException("电脑暂未连接公共信令，请在电脑确认外网直连状态");
            try {
                JSONObject result=channel.receive(packet,step);
                if(result!=null)return result;
            } catch (java.security.GeneralSecurityException | org.json.JSONException | IllegalArgumentException | IOException invalid) {
                // Other or unauthenticated messages cannot cancel this phone's pending invitation.
            }
        }
        throw new IOException("没有收到已配对电脑的回应");
    }
    JSONObject offer(Network net,String token,JSONObject offer,long seq,Guard guard) throws Exception {
        if (!channel.host.startsWith("fdh-"))throw new IOException("连接目标错误");
        long deadline=SystemClock.elapsedRealtime()+32000;
        connect(net,guard);
        await("OPEN",Math.min(deadline,SystemClock.elapsedRealtime()+5000),guard);
        guard.check();
        JSONObject body=new JSONObject(offer.toString()).put("token",token).put("seq",seq).put("issued",System.currentTimeMillis()/1000);
        guard.check();
        ws.send(channel.send("offer",body).toString());
        JSONObject result=await("answer",deadline,guard);
        if(result.getLong("seq")!=seq)throw new IOException("电脑响应与本次连接不符");
        return result;
    }
    // A separate, explicit status subscription. No desktop offer, address, credential or user text.
    private String noticeProof;
    static DiscoveryClient notices(String token,String pin)throws Exception {
        return new DiscoveryClient(new PairChannel(token,pin,false,true));
    }
    JSONObject exchange(Network net,String op,JSONObject request,Guard guard)throws Exception {
        if(!channel.call.startsWith("fdn-"))throw new IOException();
        if(ws==null){
            connect(net,guard);
            await("OPEN",SystemClock.elapsedRealtime()+6000,guard);
            exchange(net,"hello",new JSONObject(),guard);
        }
        String rid=PairChannel.randomHex(16);
        JSONObject body=new JSONObject().put("purpose","status-v1").put("op",op)
            .put("sdp","v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=application 0 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\n")
            .put("issued",System.currentTimeMillis()/1000).put("request",rid);
        if(!"hello".equals(op)){
            body.put("proof",noticeProof).put("notificationsEnabled",request.getBoolean("notificationsEnabled"));
            if("poll".equals(op)){
                body.put("events",request.getJSONArray("events")).put("labels",1);
                if(request.has("androidPush"))body.put("androidPush",request.get("androidPush"));
                if(request.optInt("pushReport")==1)body.put("pushReport",1);
            }
            else if("ack".equals(op))body.put("ackIds",request.getJSONArray("ackIds"))
                    .put("blocked",request.getJSONArray("blocked"));
            else throw new IOException();
        }
        guard.check();
        ws.send(channel.send("offer",body).toString());
        JSONObject result=await("answer",SystemClock.elapsedRealtime()+("poll".equals(op)?25000:8500),guard);
        guard.check();
        if(!rid.equals(result.optString("request"))||!"status-v1".equals(result.optString("purpose"))
                ||!result.optString("proof").matches("[a-f0-9]{32}"))throw new IOException();
        noticeProof=result.getString("proof");
        return result;
    }

    interface WakeProgress { void update(String state); }
    // A wake invitation is a separate pre-ICE call. Never forward the pairing token or a target.
    void wake(Network net,String raw,Guard guard,WakeProgress progress) throws Exception {
        if(!channel.host.startsWith("fdw-"))throw new IOException("唤醒目标错误");
        String sdp=PairChannel.publicSdp(raw);
        if(sdp.length()>5000 || !sdp.startsWith("v=0\r\n") ||
                !sdp.contains("\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n") ||
                sdp.indexOf("\r\nm=")!=sdp.lastIndexOf("\r\nm="))
            throw new IOException("手机无法准备唤醒连接");
        try {
            connect(net,guard);
            await("OPEN",SystemClock.elapsedRealtime()+5000,guard);
        } catch(java.net.UnknownHostException error) {
            guard.check();
            throw new IOException("手机无法解析外网信令地址，未发送唤醒请求（W6）");
        } catch(javax.net.ssl.SSLException error) {
            guard.check();
            throw new IOException("手机未通过信令服务的安全验证，未发送唤醒请求（W7）");
        } catch(Exception error) {
            guard.check();
            throw new IOException("手机暂时连不上外网信令，未发送唤醒请求（W8）");
        }
        long seq=System.currentTimeMillis();
        JSONObject invite=new JSONObject().put("sdp",sdp).put("wake",true)
                .put("seq",seq).put("issued",seq/1000);
        String message=channel.send("offer",invite).toString();
        guard.check();
        try {ws.send(message);} catch(RuntimeException failure) {
            throw new IOException("唤醒请求发送中断，请稍后直接连接。未自动重发");
        }
        boolean received=false,networkSeen=false;
        long limit=SystemClock.elapsedRealtime()+14200;
        for (;;) {
            JSONObject answer;
            try {
                answer=await("answer",limit,guard);
            } catch(Exception failure) {
                guard.check();
                throw new IOException(received ? "等待电脑上线时连接中断，请稍后直接连接电脑" :
                        "已发送请求，未收到 N100 的有效确认。请检查家庭网络和手机时间（W9）");
            }
            guard.check();
            if(answer.getLong("seq")!=seq)throw new IOException("唤醒响应与本次连接不符");
            String state=answer.getString("state");
            if("ready".equals(state))return;
            if("timeout".equals(state))
                throw new IOException(networkSeen ? "电脑已在家庭网络响应，但 Fold Desk 尚未就绪。请检查 Windows 是否已登录" :
                    "未确认电脑上线。请检查电脑电源、网线和关机唤醒设置");
            if(!"sent".equals(state) && !"pending".equals(state) && !"awake".equals(state))
                throw new IOException("N100 未能确认这台电脑的有线网络或身份，已停止唤醒");
            if(!received || ("awake".equals(state) && !networkSeen))progress.update(state);
            if("awake".equals(state))networkSeen=true;
            if(!received) {
                received=true;
                limit=SystemClock.elapsedRealtime()+96000;
            }
        }
    }
    @Override public void close() {
        finishInput();
        WebSocketClient client=ws;
        if(client!=null)try {client.close();} catch(RuntimeException ignored) {}
        Socket socket=transport;
        if(socket!=null)try {socket.close();} catch(IOException ignored) {}
    }
}
