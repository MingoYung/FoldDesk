package cn.folddesk.live;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

/** Pure JVM test with optional Annex-B input, AUD before each frame, GOP 12, no B frames. */
public final class VideoSyncCases {
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }
    public static void main(String[] args) throws Exception {
        VideoSync sync = new VideoSync();
        check(!sync.accept(41, false), "startup P");
        check(sync.shouldRequest(100) && !sync.shouldRequest(499), "throttled");
        sync.newSurface();
        check(sync.shouldRequest(101), "new surface must refresh even on a static desktop");
        check(sync.accept(-1, true) && !sync.accept(0, false), "failed IDR must not open gate");
        check(sync.accept(-1, true), "IDR");
        sync.queuedIDR();
        check(sync.accept(0, false) && sync.accept(1, false), "wrap");
        check(!sync.accept(3, false) && !sync.accept(4, false), "gap");
        check(sync.accept(5, true), "resync");
        sync.queuedIDR();
        sync.lost();
        check(!sync.accept(6, false), "local queue drop");
        if (args.length == 0) { System.out.println("VideoSync unit checks passed"); return; }
        byte[] bytes = Files.readAllBytes(Paths.get(args[0]));
        ByteBuffer buf = ByteBuffer.wrap(bytes);
        List<Integer> starts = new ArrayList<>();
        for (int i=0; i+3<bytes.length; i++) {
            if (bytes[i]==0 && bytes[i+1]==0 && bytes[i+2]==1 && (bytes[i+3]&31)==9)
                starts.add(i>0 && bytes[i-1]==0 ? i-1 : i);
        }
        check(starts.size()==48, "expected 48 frames");
        starts.add(bytes.length);
        ByteArrayOutputStream recovered = new ByteArrayOutputStream();
        List<String> keep = new ArrayList<>();
        for (int n=0; n<48; n++) {
            int off = starts.get(n), size = starts.get(n+1)-off;
            boolean idr = VideoSync.firstSlice(buf, off, size)==5;
            check(idr==(n%12==0), "NAL type at " + n);
            if (n==5) continue; // simulate loss on the wire
            boolean allowed=sync.accept(n, idr);
            if (n==16 || n==24) { sync.lost(); continue; } // decoder rejected a P, then an IDR
            check(allowed==(n<5 || (n>=12 && n<16) || n>=36), "bad reference chain " + n);
            if (!allowed) continue;
            recovered.write(bytes, off, size);
            if (idr) sync.queuedIDR();
            keep.add(Integer.toString(n));
        }
        Files.write(Paths.get(args[1]), recovered.toByteArray());
        Files.write(Paths.get(args[2]), keep);
        System.out.println("VideoSync checked 48 frames, accepted " + keep.size() + " intact frames");
    }
}
