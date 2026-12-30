package cn.folddesk.live;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Read the one image selected by the user, bounded in encoded and decoded size. */
final class ScanImage {
    private static final int BYTE_LIMIT = 12 * 1024 * 1024;
    private static final long MAX_SOURCE_PIXELS = 100_000_000L;
    private volatile boolean cancelled;
    private InputStream active;

    synchronized void cancel() {
        cancelled = true;
        if (active != null) try { active.close(); } catch (IOException ignored) {}
    }

    String read(ContentResolver resolver, Uri uri) throws IOException {
        if (uri == null || !"content".equals(uri.getScheme())) throw new IOException();
        byte[] encoded;
        try (InputStream input = resolver.openInputStream(uri)) {
            synchronized (this) {
                if (input == null || cancelled) return null;
                active = input;
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] chunk = new byte[32768];
            int count;
            while (!cancelled && (count = input.read(chunk)) != -1) {
                if (output.size() + count > BYTE_LIMIT) throw new IOException();
                output.write(chunk, 0, count);
            }
            if (cancelled) return null;
            encoded = output.toByteArray();
        } finally {
            synchronized (this) { active = null; }
        }
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(encoded, 0, encoded.length, options);
        long area = (long)options.outWidth * options.outHeight;
        if (options.outWidth < 1 || options.outHeight < 1 || area > MAX_SOURCE_PIXELS) throw new IOException();
        int sample = 1;
        while (area / ((long)sample * sample) > 3_000_000) sample *= 2;
        options.inJustDecodeBounds = false;
        options.inSampleSize = sample;
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        if (cancelled) return null;
        Bitmap bitmap = BitmapFactory.decodeByteArray(encoded, 0, encoded.length, options);
        if (bitmap == null) throw new IOException();
        try {
            if (cancelled) return null;
            int width = bitmap.getWidth(), height = bitmap.getHeight();
            if ((long)width * height > 4_200_000) throw new IOException();
            int[] pixels = new int[width * height];
            bitmap.getPixels(pixels, 0, width, 0, 0, width, height);
            return ScanDecoder.pixels(width, height, pixels);
        } finally { bitmap.recycle(); }
    }
}
