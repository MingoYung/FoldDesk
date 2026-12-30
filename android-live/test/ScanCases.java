package cn.folddesk.live;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.util.Collections;
import javax.imageio.ImageIO;

/** Generated, non-routable fixtures. Exercises the exact parser and frame/pixel decoder compiled into Android. */
public final class ScanCases {
    private static int checks;
    private static void require(boolean condition, String test) {
        if (!condition) throw new AssertionError(test);
        checks++;
    }
    private static String escape(String value) throws Exception { return URLEncoder.encode(value, "UTF-8"); }

    public static void main(String[] args) throws Exception {
        String fp = String.join("", Collections.nCopies(64, "a"));
        String prefix = "folddesk://pair?v=1&lan=";
        String lan = escape("https://10.2.3.4:47989");
        String tail = "&fp=" + fp + "&code=0011-2233-4455-6677&name=" + escape("书房电脑 A");
        String valid = prefix + lan + tail;
        ScanCode code = ScanCode.parse(valid);
        require(code != null && code.wan.isEmpty() && code.name.equals("书房电脑 A") &&
                code.code.equals("0011223344556677") && code.fingerprint.equals(fp), "LAN fields");
        ScanCode dual = ScanCode.parse(valid + "&wan=" + escape("https://host.example.invalid:47989"));
        require(dual != null && dual.wan.equals("https://host.example.invalid:47989"), "optional HTTPS WAN");
        require(ScanCode.parse(prefix + escape("https://[2001:db8::10]:47989/") + tail) != null, "IPv6");
        ScanCode routeCode = ScanCode.parse("folddesk://route?v=1&lan=" + lan + "&fp=" + fp + "&name=" + escape("书房电脑 A"));
        require(routeCode != null && routeCode.routeOnly && routeCode.code.isEmpty(), "route QR without pairing code");
        require(ScanCode.parse("folddesk://route?v=1&lan=" + lan + tail) == null, "route QR must reject code field");
        require(PinnedHttps.sameHost("[2409:8a00:32a7:d130:f8b6:ba19:8d29:92c7]", "2409:8a00:32a7:d130:f8b6:ba19:8d29:92c7"), "IPv6 bracket vs unbracketed host");
        require(PinnedHttps.sameHost("[2409:8a00:0000:0000:0000:0000:0000:0001]", "2409:8a00::1"), "IPv6 canonical equivalence");
        require(!PinnedHttps.sameHost("[2409:8a00::1]", "2409:8a00::2"), "different IPv6 rejected");
        require(PinnedHttps.isPrivateLanEndpoint("https://192.168.1.12:47989"), "RFC1918 LAN check");
        require(!PinnedHttps.isPrivateLanEndpoint("https://[2409:8a00::1]:47989"), "global IPv6 not private LAN");
        require(ScanCode.parse(valid.replace("0011-2233-4455-6677","ABCDEF1234567890")) != null, "compact code");
        String[] rejected = {
            valid + "&fp=" + fp, valid + "&extra=1", valid + "&wan=", valid + "&", valid + "#other",
            valid.replace("pair?", "pair/?"), valid.replace("v=1", "v=2"),
            valid.replace("pair?", "pair:4?"), valid.replace("folddesk:", "https:"),
            valid.replace("&code=", "&%63ode="), valid.replace(fp, fp.substring(1)), valid.replace(fp, fp.substring(1)+"x"),
            valid.replace("0011-2233-4455-6677", "0011-22334455-6677"), valid.replace("0011-2233-4455-6677","FFFF"),
            valid.replace("name=", "name=%00"), valid.replace("name=", "name=%E2%80%AE"), valid.replace("name=", "name=%C0%AF"),
            valid + "&name=other", valid.replace("&name=", "&note="), valid + "&wan=" + escape("https://example.invalid?login=true"),
            prefix + escape("http://host.example.invalid") + tail, prefix + escape("https://u:pw@host.example.invalid") + tail,
            prefix + escape("https://host.example.invalid:0") + tail, prefix + escape("https://host.example.invalid:65536") + tail,
            prefix + escape("https://host.example.invalid:") + tail, prefix + escape("https://host.example.invalid/route") + tail,
            prefix + escape(" https://host.example.invalid") + tail, prefix + escape("https://host.example.invalid#loc") + tail,
            prefix + escape("https://127.0.0.1%2fevil.invalid") + tail, valid + String.join("",Collections.nCopies(5000,"a"))
        };
        for (String bad : rejected) require(ScanCode.parse(bad) == null, "rejected invalid invitation");

        BitMatrix qr = new QRCodeWriter().encode(valid, BarcodeFormat.QR_CODE, 560, 560);
        int w = 832, h = 630, left = 7, top = 4, stride = (w + 12) * 2 + 23;
        int[] pixels = new int[w * h];
        ByteBuffer cameraPlane = ByteBuffer.allocate(6 + stride * (h + top));
        cameraPlane.position(6);
        BufferedImage image = new BufferedImage(w,h,BufferedImage.TYPE_INT_RGB);
        for(int y=0;y<h;y++) {
            for(int x=0;x<w;x++) {
                int qx=y-28, qy=qr.getHeight()-1-(x-115);
                boolean black = qx>=0 && qy>=0 && qx<qr.getWidth() && qy<qr.getHeight() && qr.get(qx,qy);
                pixels[y*w+x] = black ? 0xff151515 : 0xffededed;
                cameraPlane.put(6 + (y+top)*stride + (x+left)*2, (byte)(black?21:237));
            }
        }
        image.setRGB(0,0,w,h,pixels,0,w);
        ByteArrayOutputStream png = new ByteArrayOutputStream();
        ImageIO.write(image,"png",png);
        BufferedImage restored = ImageIO.read(new ByteArrayInputStream(png.toByteArray()));
        int[] rgba = restored.getRGB(0,0,w,h,null,0,w);
        require(valid.equals(ScanDecoder.pixels(w,h,rgba)), "PNG import / rotated QR");
        require(valid.equals(ScanDecoder.frame(cameraPlane,stride,2,left,top,w,h)), "rotated Y plane with row/pixel padding and crop");
        ByteBuffer compact = ByteBuffer.allocate(w*h);
        for(int k=0;k<pixels.length;k++) compact.put(k,(byte)(255-(pixels[k]&255)));
        require(valid.equals(ScanDecoder.frame(compact,w,1,0,0,w,h)), "inverted contiguous Y plane");
        require(ScanDecoder.frame(ByteBuffer.allocate(4),stride,2,left,top,w,h)==null, "truncated plane");
        require(ScanDecoder.frame(ByteBuffer.allocate(4),1,1,0,0,0,3)==null, "invalid crop");
        require(ScanDecoder.frame(ByteBuffer.allocate(4),Integer.MAX_VALUE,Integer.MAX_VALUE,0,0,9000,9000)==null, "excessive frame dimensions");
        require(ScanDecoder.pixels(4,4,new int[3])==null, "truncated RGB");
        System.out.println("Passed " + checks + " checks: pairing grammar, local PNG decode and camera luminance decode.");
    }
}
