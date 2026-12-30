package cn.folddesk.live;

import java.io.*;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Random;
import java.util.regex.*;
import java.util.zip.DeflaterOutputStream;

// Test the actual Android-independent transport with an ephemeral loopback host.
final class PhoneImageWire {
    public static void main(String[] args) throws Exception {
        BufferedReader reader=new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String addr=reader.readLine(), pin=reader.readLine(), token=reader.readLine();
        if (!addr.matches("https://127\\.0\\.0\\.1:[0-9]{1,5}")) throw new IOException("local only");
        PinnedHttps.Open open=url->url.openConnection(Proxy.NO_PROXY);
        byte[] raw=new byte[1200*1000*3];
        new Random(619).nextBytes(raw);
        raw[0]=17;raw[1]=35;raw[2]=100;
        ByteArrayOutputStream data=new ByteArrayOutputStream();
        try (DeflaterOutputStream z=new DeflaterOutputStream(data)){ z.write(raw); }
        byte[] body=data.toByteArray();
        StringBuilder hash=new StringBuilder();
        for(byte b:MessageDigest.getInstance("SHA-256").digest(body))
            hash.append(Integer.toHexString(256+(b&255)).substring(1));
        byte[] meta=("{\"action\":\"save\",\"width\":1200,\"height\":1000,\"bytes\":"+body.length+
            ",\"digest\":\""+hash+"\"}").getBytes(StandardCharsets.UTF_8);
        try {
            PinnedHttps.postImage(open,addr,pin.replaceAll(".","0"),token,meta,null,()->{});
            throw new AssertionError("bad pin accepted");
        } catch(PinnedHttps.Unreachable expected) {}
        String r=PinnedHttps.postImage(open,addr,pin,token,meta,null,()->{});
        Matcher m=Pattern.compile("\"ticket\"\\s*:\\s*\"([A-Za-z0-9_-]{32})\"").matcher(r);
        if(!m.find()) throw new AssertionError("ticket");
        int[] chunks={0};
        r=PinnedHttps.postImage(open,addr,pin,token,body,m.group(1),()->{chunks[0]++;});
        if(!r.contains("\"saved\"")||chunks[0]<50) throw new AssertionError("request");
        for(byte b:MessageDigest.getInstance("SHA-256").digest(raw))
            System.out.print(Integer.toHexString(256+(b&255)).substring(1));
    }
}
