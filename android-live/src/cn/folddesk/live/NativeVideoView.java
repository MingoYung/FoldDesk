package cn.folddesk.live;

import android.content.Context;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.media.MediaCodec;
import android.media.MediaFormat;
import android.os.Build;
import android.os.Process;
import android.os.SystemClock;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;

import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Hardware-accelerated, zero-buffer H.264 Annex-B decoder & display directly onto a TextureView.
 * Sits beneath the transparent WebView inside LiveViewport so rotation, fold/unfold, IME resize,
 * and floating glass keycaps composite in the exact same HWUI frame with ~5-12ms decode+render.
 */
final class NativeVideoView extends TextureView implements TextureView.SurfaceTextureListener {
    interface Callbacks {
        void onNeedKeyframe();
        void onVideoSizeChanged(int width, int height);
    }

    private final Object lock = new Object();
    private volatile Callbacks callbacks;
    private volatile boolean active;
    private Surface surface;
    private volatile MediaCodec codec;
    private Thread drainThread;
    private final AtomicBoolean draining = new AtomicBoolean();
    private final AtomicInteger fpsCounter = new AtomicInteger();
    private final AtomicInteger rendered = new AtomicInteger();
    int renderedFrames() { return rendered.get(); }
    void repairDecoder(long stream, int expected) {
        synchronized(lock) {
            if(!active || owner!=stream || expected!=rendered.get()) return;
            resetDecoderLocked();
            requestLocked();
        }
    }
    private volatile int lastFps;
    private long fpsWindowStartMs = SystemClock.elapsedRealtime();

    // Coded size is the input stream identity. Cropping affects display geometry only.
    private int codedWidth, codedHeight;
    private volatile int videoWidth, videoHeight;
    private float zoom = 1f, anchorX = .5f, anchorY = .5f;
    private final Matrix contentMatrix = new Matrix();
    private final VideoSync sync = new VideoSync();
    private final Runnable retry = this::retrySync;
    private int viewWidth;
    private int viewHeight;

    NativeVideoView(Context context) {
        super(context);
        setOpaque(false);
        setVisibility(View.INVISIBLE);
        setSurfaceTextureListener(this);
    }

    // One TextureView is shared by multiple generations of the control page.
    // A retiring socket must not hide a newer decoder or feed it stale frames.
    private long latestStream, owner;
    private boolean disposed;
    long reserveStream() {
        synchronized(lock){return ++latestStream;}
    }
    boolean activate(long stream,Callbacks cb) {
        synchronized(lock){
            if(disposed || stream!=latestStream)return false;
            if(active)resetDecoderLocked();
            owner=stream;
            rendered.set(0);
            fpsCounter.set(0);
            lastFps=0;
            callbacks=cb;
            active=true;
            sync.newSurface();
            showStream(true);
            return true;
        }
    }
    void deactivate(long stream) {
        synchronized(lock){
            if(!active || owner!=stream)return;
            active=false;
            owner=0;
            callbacks=null;
            resetDecoderLocked();
            showStream(false);
        }
    }
    private void showStream(boolean on) {
        post(() -> {
            if (active != on) return;
            setVisibility(on ? View.VISIBLE : View.INVISIBLE);
            if (!on) {
                removeCallbacks(retry);
                zoom = 1f;
                anchorX = anchorY = .5f;
                videoWidth = videoHeight = lastFps = 0;
                fpsCounter.set(0);
            } else {
                retrySync();
            }
        });
    }

    /** Keep the TextureView at the clipped workspace size even at 5x zoom. */
    void setStageRect(int left, int top, int w, int h, float scale, float x, float y) {
        post(() -> {
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) getLayoutParams();
            if (lp.leftMargin != left || lp.topMargin != top || lp.width != w || lp.height != h) {
                lp.leftMargin = left;
                lp.topMargin = top;
                lp.width = w;
                lp.height = h;
                setLayoutParams(lp);
            }
            zoom = scale;
            anchorX = x;
            anchorY = y;
            if (getWidth() == w && getHeight() == h) applyContainTransform();
        });
    }

    @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        super.onSizeChanged(w, h, oldW, oldH);
        viewWidth = w;
        viewHeight = h;
        applyContainTransform();
    }

    int sampleFps() {
        long now = SystemClock.elapsedRealtime();
        long elapsed = now - fpsWindowStartMs;
        if (elapsed >= 500) {
            int count = fpsCounter.getAndSet(0);
            lastFps = Math.round((count * 1000f) / elapsed);
            fpsWindowStartMs = now;
        }
        return lastFps;
    }

    int getVideoWidth() { return videoWidth; }
    int getVideoHeight() { return videoHeight; }

    /** Same contain + pan fractions as the WebView. Never stretch to fill the window. */
    private void applyContainTransform() {
        int vw = viewWidth, vh = viewHeight, cw = videoWidth, ch = videoHeight;
        if (vw <= 0 || vh <= 0 || cw <= 0 || ch <= 0) return;
        float scale = Math.min((float) vw / cw, (float) vh / ch) * zoom;
        float w = cw * scale, h = ch * scale;
        contentMatrix.setScale(w / vw, h / vh);
        contentMatrix.postTranslate((vw - w) * anchorX, (vh - h) * anchorY);
        setTransform(contentMatrix);
    }

    void retrySync() {
        synchronized (lock) { requestLocked(); }
    }

    private void requestLocked() {
        Callbacks cb = callbacks;
        if (active && cb != null && surface != null && surface.isValid()
                && sync.shouldRequest(SystemClock.elapsedRealtime())) {
            cb.onNeedKeyframe();
            // A static desktop may stop sending altogether until asked again.
            removeCallbacks(retry);
            postDelayed(retry, 410);
        }
    }

    void recoverFrame(long stream) {
        synchronized(lock){if(active && owner==stream)recoverFrame();}
    }
    private void recoverFrame() {
        synchronized (lock) {
            sync.lost();
            requestLocked();
        }
    }

    /** Every missing reference, including a local decoder stall, breaks the P chain. */
    void submitFrame(long stream, ByteBuffer payload, int offset, int length, int width, int height, int sequence, long ptsUs) {
        if (!active) return;
        synchronized (lock) {
            if (!active || owner!=stream || surface == null || !surface.isValid()) return;
            int slice = VideoSync.firstSlice(payload, offset, length);
            boolean idr = slice == 5;
            if (slice == 0 || width <= 0 || height <= 0 || width > 8192 || height > 8192
                    || !sync.accept(sequence, idr)) {
                recoverFrame();
                return;
            }
            if (codec == null || width != codedWidth || height != codedHeight) {
                if (!idr || !configureCodecLocked(width, height, payload, offset, length)) {
                    recoverFrame();
                    return;
                }
            }
            MediaCodec c = codec;
            try {
                int idx = c.dequeueInputBuffer(idr ? 32000 : 16000);
                if (idx < 0) {
                    if (idr) resetDecoderLocked();
                    recoverFrame();
                    return;
                }
                ByteBuffer buffer = c.getInputBuffer(idx);
                if (buffer == null || buffer.capacity() < length) {
                    resetDecoderLocked();
                    recoverFrame();
                    return;
                }
                ByteBuffer data = payload.duplicate();
                data.position(offset);
                data.limit(offset + length);
                buffer.clear();
                buffer.put(data);
                c.queueInputBuffer(idx, 0, length, ptsUs, idr ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
                if (idr) {
                    sync.queuedIDR();
                    removeCallbacks(retry);
                }
            } catch (RuntimeException failed) {
                resetDecoderLocked();
                recoverFrame();
            }
        }
    }

    private static byte[][] extractSpsPps(ByteBuffer buf, int offset, int length) {
        byte[] sps = null;
        byte[] pps = null;
        int end = offset + length;
        int i = offset;
        while (i + 3 < end) {
            int startCodeLen = 0;
            if (buf.get(i) == 0 && buf.get(i + 1) == 0 && buf.get(i + 2) == 1) {
                startCodeLen = 3;
            } else if (i + 4 < end && buf.get(i) == 0 && buf.get(i + 1) == 0 && buf.get(i + 2) == 0 && buf.get(i + 3) == 1) {
                startCodeLen = 4;
            }
            if (startCodeLen == 0) {
                i++;
                continue;
            }
            int nalStart = i + startCodeLen;
            int j = nalStart;
            while (j + 3 < end) {
                if (buf.get(j) == 0 && buf.get(j + 1) == 0 && (buf.get(j + 2) == 1 || (j + 3 < end && buf.get(j + 2) == 0 && buf.get(j + 3) == 1))) {
                    break;
                }
                j++;
            }
            int nalEnd = (j + 3 < end) ? j : end;
            if (nalStart < nalEnd) {
                int nalType = buf.get(nalStart) & 0x1F;
                if (nalType == 7 || nalType == 8) {
                    int nLen = nalEnd - nalStart;
                    byte[] copy = new byte[4 + nLen];
                    copy[0] = 0; copy[1] = 0; copy[2] = 0; copy[3] = 1;
                    for (int k = 0; k < nLen; k++) copy[4 + k] = buf.get(nalStart + k);
                    if (nalType == 7) sps = copy;
                    else pps = copy;
                    if (sps != null && pps != null) break;
                }
            }
            i = nalEnd;
        }
        return new byte[][]{sps, pps};
    }

    private boolean configureCodecLocked(int width, int height, ByteBuffer keyPayload, int offset, int length) {
        resetDecoderLocked();
        if (surface == null || !surface.isValid()) return false;
        try {
            byte[][] csd = extractSpsPps(keyPayload, offset, length);
            if (csd[0] == null || csd[1] == null) return false;
            MediaCodec dec = MediaCodec.createDecoderByType("video/avc");
            codec = dec;  // Also release dec if configure/start fails.
            MediaFormat fmt = MediaFormat.createVideoFormat("video/avc", width, height);
            int inputBytes = Math.max(Math.max(512 * 1024, width * height), length);
            fmt.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, Math.min(4 * 1024 * 1024, inputBytes));
            fmt.setByteBuffer("csd-0", ByteBuffer.wrap(csd[0]));
            fmt.setByteBuffer("csd-1", ByteBuffer.wrap(csd[1]));
            // Use the platform's regular reference buffering, including on Kirin.
            // Avoid stacking vendor low-latency overrides with an unbounded operating rate.
            if (Build.VERSION.SDK_INT >= 23) fmt.setInteger(MediaFormat.KEY_PRIORITY, 0);
            dec.configure(fmt, surface, null, 0);
            dec.start();
            codedWidth = videoWidth = width;
            codedHeight = videoHeight = height;
            draining.set(true);
            final MediaCodec activeCodec = dec;
            drainThread = new Thread(() -> drainLoop(activeCodec), "folddesk-h264-drain");
            drainThread.start();
            post(() -> {
                if (codec != activeCodec) return;
                applyContainTransform();
                Callbacks cb = callbacks;
                if (cb != null) cb.onVideoSizeChanged(width, height);
            });
            return true;
        } catch (Exception err) {
            resetDecoderLocked();
            return false;
        }
    }

    private void drainLoop(MediaCodec activeCodec) {
        try { Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_DISPLAY); } catch (RuntimeException ignored) {}
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        while (draining.get() && codec == activeCodec) {
            try {
                int outIdx = activeCodec.dequeueOutputBuffer(info, 10_000);
                if (outIdx >= 0) {
                    // Render immediately to TextureView Surface with ZERO presentation timestamp hold!
                    boolean render = info.size > 0;
                    activeCodec.releaseOutputBuffer(outIdx, render);
                    if (render && codec==activeCodec) {
                        fpsCounter.incrementAndGet();
                    }
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = activeCodec.getOutputFormat();
                    int w = outFmt.containsKey(MediaFormat.KEY_WIDTH) ? outFmt.getInteger(MediaFormat.KEY_WIDTH) : videoWidth;
                    int h = outFmt.containsKey(MediaFormat.KEY_HEIGHT) ? outFmt.getInteger(MediaFormat.KEY_HEIGHT) : videoHeight;
                    if (outFmt.containsKey("crop-right") && outFmt.containsKey("crop-left")) {
                        w = outFmt.getInteger("crop-right") - outFmt.getInteger("crop-left") + 1;
                    }
                    if (outFmt.containsKey("crop-bottom") && outFmt.containsKey("crop-top")) {
                        h = outFmt.getInteger("crop-bottom") - outFmt.getInteger("crop-top") + 1;
                    }
                    if (w > 0 && h > 0 && (w != videoWidth || h != videoHeight)) {
                        final int fw = w, fh = h;
                        post(() -> {
                            if (codec != activeCodec) return;
                            videoWidth = fw;
                            videoHeight = fh;
                            applyContainTransform();
                            Callbacks cb = callbacks;
                            if (cb != null) cb.onVideoSizeChanged(fw, fh);
                        });
                    }
                }
            } catch (RuntimeException failure) {
                // Never wait for lock on a thread resetDecoderLocked can be joining.
                post(() -> {
                    synchronized (lock) {
                        if (codec != activeCodec) return;
                        resetDecoderLocked();
                        requestLocked();
                    }
                });
                break;
            }
        }
    }

    void resetDecoder() {
        synchronized (lock) {
            resetDecoderLocked();
        }
    }

    private void resetDecoderLocked() {
        draining.set(false);
        MediaCodec prev = codec;
        codec = null;
        sync.lost();
        if (prev != null) {
            try { prev.stop(); } catch (RuntimeException ignored) {}
            try { prev.release(); } catch (RuntimeException ignored) {}
        }
        Thread t = drainThread;
        drainThread = null;
        if (t != null && t != Thread.currentThread()) {
            try { t.join(250); } catch (InterruptedException ignored) {}
        }
    }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture st, int width, int height) {
        synchronized (lock) {
            if (surface != null) {
                try { surface.release(); } catch (RuntimeException ignored) {}
            }
            surface = new Surface(st);
            viewWidth = getWidth();
            viewHeight = getHeight();
            resetDecoderLocked();
            sync.newSurface();
        }
        applyContainTransform();
        retrySync();
    }

    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture st, int width, int height) {
        // Buffer dimensions can differ from the actual laid-out view on foldables.
        viewWidth = getWidth();
        viewHeight = getHeight();
        applyContainTransform();
    }

    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture st) {
        synchronized (lock) {
            resetDecoderLocked();
            if (surface != null) {
                try { surface.release(); } catch (RuntimeException ignored) {}
                surface = null;
            }
        }
        return true;
    }

    @Override public void onSurfaceTextureUpdated(SurfaceTexture st) {
        // A codec output buffer can be released while no texture is presented.
        if(active && st==getSurfaceTexture()) rendered.incrementAndGet();
    }

    void dispose() {
        removeCallbacks(retry);
        synchronized (lock) {
            disposed=true;
            active=false;
            callbacks=null;
            resetDecoderLocked();
            if (surface != null) {
                try { surface.release(); } catch (RuntimeException ignored) {}
                surface = null;
            }
        }
    }
}
