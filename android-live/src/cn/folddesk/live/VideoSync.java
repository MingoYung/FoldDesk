package cn.folddesk.live;

import java.nio.ByteBuffer;

/** Only an IDR can start a new reference chain. All methods are called under the decoder lock. */
final class VideoSync {
    private static final long RETRY_MS = 400;
    private boolean waiting = true;
    private int next;
    private long retryAfter;

    boolean accept(int sequence, boolean idr) {
        // Java's signed int wraps exactly like the uint32 counter on the wire.
        if (sequence != next) waiting = true;
        next = sequence + 1;
        return idr || !waiting;
    }

    void queuedIDR() {
        waiting = false;
        retryAfter = 0;
    }

    void lost() { waiting = true; }

    void newSurface() {
        waiting = true;
        retryAfter = 0;
    }

    boolean shouldRequest(long now) {
        if (!waiting || now < retryAfter) return false;
        retryAfter = now + RETRY_MS;
        return true;
    }

    // The host flag describes a request to the encoder, not necessarily the emitted NAL.
    // Stop at the first slice so normal P frames only cost a few byte reads.
    static int firstSlice(ByteBuffer b, int offset, int size) {
        if (offset < 0 || size < 4 || offset > b.limit() - size) return 0;
        int end = offset + size;
        for (int i = offset; i <= end - 4; i++) {
            if (b.get(i) != 0 || b.get(i+1) != 0 || b.get(i+2) != 1) continue;
            int header = b.get(i+3) & 255;
            if ((header & 128) != 0) return 0;
            int type = header & 31;
            if (type >= 1 && type <= 5) return type;
            i += 2;
        }
        return 0;
    }
}
