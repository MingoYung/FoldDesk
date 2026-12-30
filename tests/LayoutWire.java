package cn.folddesk.live;
import java.io.*;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;

// Only the temporary host created by layouts_tls.py. No account or device data.
final class LayoutWire {
    public static void main(String[] args) throws Exception {
        BufferedReader reader=new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String addr=reader.readLine(), pin=reader.readLine(), token=reader.readLine();
        if(!addr.matches("https://127\\.0\\.0\\.1:[0-9]{1,5}")) throw new IOException("local only");
        PinnedHttps.Open open=url->url.openConnection(Proxy.NO_PROXY);
        String payload=reader.readLine();
        try {
            PinnedHttps.layout(open,addr,new String(new char[64]).replace((char)0,'0'),token,payload,()->{});
            throw new AssertionError("wrong pin accepted");
        } catch(PinnedHttps.Unreachable expected) {}
        try {
            PinnedHttps.layout(open,addr,pin,token,payload,()->{throw new IOException("session ended");});
            throw new AssertionError("closed transport accepted");
        } catch(IOException expected) {}
        String saved=PinnedHttps.layout(open,addr,pin,token,payload,()->{});
        if(!saved.contains("saved")) throw new AssertionError();
        String reply=PinnedHttps.layout(open,addr,pin,token,reader.readLine(),()->{});
        System.out.write(reply.getBytes(StandardCharsets.UTF_8));
    }
}
