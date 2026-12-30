package cn.folddesk.live;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.nio.ByteBuffer;
import java.util.Collections;
import java.util.Map;

/** Both Camera2 Y planes and local images enter the same QR-only decoder. */
final class ScanDecoder {
    private static final long MAX_PIXELS = 4_200_000;
    private static final Map<DecodeHintType,Object> HINTS = Collections.singletonMap(DecodeHintType.TRY_HARDER, Boolean.TRUE);

    static String frame(ByteBuffer plane, int rowStride, int pixelStride, int left, int top, int width, int height) {
        if (plane == null || width < 1 || height < 1 || left < 0 || top < 0 || rowStride < 1 || pixelStride < 1 ||
                (long)width * height > MAX_PIXELS || ((long)left + width - 1) * pixelStride >= rowStride) return null;
        ByteBuffer src = plane.duplicate();
        long start = src.position() + (long)top * rowStride + (long)left * pixelStride;
        long last = start + (height - 1L) * rowStride + (width - 1L) * pixelStride;
        if (last >= src.limit() || last < start) return null;
        byte[] luma = new byte[width * height];
        for (int y = 0; y < height; y++) {
            int row = (int)(start + (long)y * rowStride);
            if (pixelStride == 1) {
                src.position(row);
                src.get(luma, y * width, width);
            } else {
                for (int x = 0; x < width; x++) luma[y * width + x] = src.get(row + x * pixelStride);
            }
        }
        return decode(new PlanarYUVLuminanceSource(luma, width, height, 0, 0, width, height, false));
    }

    static String pixels(int width, int height, int[] pixels) {
        if (width < 1 || height < 1 || pixels == null || (long)width * height > MAX_PIXELS ||
                (long)width * height > pixels.length) return null;
        return decode(new RGBLuminanceSource(width, height, pixels));
    }

    private static String decode(LuminanceSource source) {
        QRCodeReader reader = new QRCodeReader();
        try {
            return reader.decode(new BinaryBitmap(new HybridBinarizer(source)), HINTS).getText();
        } catch (ReaderException noCode) {
            try {
                return reader.decode(new BinaryBitmap(new HybridBinarizer(source.invert())), HINTS).getText();
            } catch (ReaderException missing) { return null; }
        }
    }
}
