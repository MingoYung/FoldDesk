package cn.folddesk.live;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.*;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Size;
import android.view.Surface;
import android.view.TextureView;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** One camera attempt. Call open/close on the main thread. Frames are decoded off the UI thread. */
final class ScanCamera {
    interface Listener {
        void read(String text);
        void unavailable();
    }
    private final CameraManager manager;
    private final TextureView view;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final HandlerThread frames = new HandlerThread("fold-desk-qr");
    private Handler decode;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private Surface surface;
    private ImageReader reader;
    private Size size;
    private int sensorOrientation;
    private boolean front;
    private boolean continuousFocus;
    private volatile boolean closed;
    private long nextFrame;

    ScanCamera(Context context, TextureView view, Listener listener) {
        this.manager = context.getSystemService(CameraManager.class);
        this.view = view;
        this.listener = listener;
    }

    private String selectCamera() throws CameraAccessException {
        String best = null;
        int rank = -1;
        for (String id : manager.getCameraIdList()) {
            CameraCharacteristics c = manager.getCameraCharacteristics(id);
            StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (map == null) continue;
            Size[] rgb = map.getOutputSizes(SurfaceTexture.class);
            Size[] yuv = map.getOutputSizes(ImageFormat.YUV_420_888);
            if (rgb == null || yuv == null) continue;
            Set<Size> compatible = new HashSet<>(Arrays.asList(rgb));
            Size choice = null;
            long distance = Long.MAX_VALUE;
            for (Size item : yuv) {
                int width = item.getWidth(), height = item.getHeight();
                if (width > 1920 || height > 1920 || !compatible.contains(item)) continue;
                long delta = Math.abs((long)width * height - 1280L * 720);
                if (delta < distance) { choice = item; distance = delta; }
            }
            Integer facing = c.get(CameraCharacteristics.LENS_FACING);
            int priority = facing != null && facing == CameraCharacteristics.LENS_FACING_BACK ? 2 : 1;
            if (choice == null || priority <= rank) continue;
            best = id;
            size = choice;
            rank = priority;
            front = facing != null && facing == CameraCharacteristics.LENS_FACING_FRONT;
            Integer orientation = c.get(CameraCharacteristics.SENSOR_ORIENTATION);
            sensorOrientation = orientation == null ? 0 : orientation;
            int[] modes = c.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
            continuousFocus = false;
            if (modes != null) for (int mode : modes) {
                if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) continuousFocus = true;
            }
        }
        return best;
    }

    void open() {
        try {
            String id = selectCamera();
            SurfaceTexture texture = view.getSurfaceTexture();
            if (id == null || texture == null) { fail(); return; }
            frames.start();
            decode = new Handler(frames.getLooper());
            texture.setDefaultBufferSize(size.getWidth(), size.getHeight());
            surface = new Surface(texture);
            updateTransform();
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(this::frame, decode);
            manager.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    if (closed) { device.close(); return; }
                    camera = device;
                    startSession();
                }
                @Override public void onDisconnected(CameraDevice device) { device.close(); fail(); }
                @Override public void onError(CameraDevice device, int error) { device.close(); fail(); }
            }, main);
        } catch (CameraAccessException | RuntimeException unavailable) { fail(); }
    }

    void updateTransform() {
        if (size == null || view.getWidth() == 0 || view.getHeight() == 0 || view.getDisplay() == null) return;
        int w = view.getWidth(), h = view.getHeight();
        int rotation = view.getDisplay().getRotation();
        int relative = (sensorOrientation + (front ? 1 : -1) * rotation * 90 + 360) % 360;
        int bw = relative % 180 == 0 ? size.getWidth() : size.getHeight();
        int bh = relative % 180 == 0 ? size.getHeight() : size.getWidth();
        float scale = Math.max((float)w / bw, (float)h / bh);
        float dw = bw * scale, dh = bh * scale;
        Matrix transform = new Matrix();
        RectF bounds = new RectF(0, 0, w, h);
        RectF target = new RectF((w - dw)/2, (h - dh)/2, (w + dw)/2, (h + dh)/2);
        if (rotation == Surface.ROTATION_90 || rotation == Surface.ROTATION_270) {
            target = new RectF((w - dh)/2, (h - dw)/2, (w + dh)/2, (h + dw)/2);
        }
        transform.setRectToRect(bounds, target, Matrix.ScaleToFit.FILL);
        transform.postRotate(-90f * rotation, w / 2f, h / 2f);
        view.setTransform(transform);
    }

    private void startSession() {
        try {
            Surface scanSurface = reader.getSurface();
            CaptureRequest.Builder request = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            request.addTarget(surface);
            request.addTarget(scanSurface);
            if (continuousFocus) request.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            camera.createCaptureSession(Arrays.asList(surface, scanSurface), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession ready) {
                    if (closed) { ready.close(); return; }
                    session = ready;
                    try { ready.setRepeatingRequest(request.build(), null, main); }
                    catch (CameraAccessException | RuntimeException unavailable) { fail(); }
                }
                @Override public void onConfigureFailed(CameraCaptureSession failed) { failed.close(); fail(); }
            }, main);
        } catch (CameraAccessException | RuntimeException unavailable) { fail(); }
    }

    private void frame(ImageReader source) {
        try (Image image = source.acquireLatestImage()) {
            if (closed || image == null || SystemClock.elapsedRealtime() < nextFrame) return;
            nextFrame = SystemClock.elapsedRealtime() + 220;
            Image.Plane plane = image.getPlanes()[0];
            Rect crop = image.getCropRect();
            String text = ScanDecoder.frame(plane.getBuffer(), plane.getRowStride(), plane.getPixelStride(),
                    crop.left, crop.top, crop.width(), crop.height());
            if (text != null && !closed) main.post(() -> { if (!closed) listener.read(text); });
        } catch (IllegalStateException stopped) { /* A closed camera no longer owns its surfaces. */ }
    }

    private void fail() {
        if (closed) return;
        close();
        listener.unavailable();
    }

    void close() {
        if (closed) return;
        closed = true;
        if (session != null) session.close();
        if (camera != null) camera.close();
        if (surface != null) surface.release();
        final ImageReader sink = reader;
        if (decode != null) {
            decode.post(() -> { if (sink != null) sink.close(); frames.quitSafely(); });
        }
    }
}
