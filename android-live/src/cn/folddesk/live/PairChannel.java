package cn.folddesk.live;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

/** Only the native process has the paired credential. The broker carries an authenticated, opaque envelope. */
final class PairChannel {
    static final int LIMIT = 160 * 1024;
    private static final String PROOF="a=x-fold-desk-auth:";
    private static final SecureRandom RANDOM = new SecureRandom();
    final String host, phone, call;
    private final SecretKeySpec outgoing, incoming;

    static String randomHex(int size) {
        byte[] bytes=new byte[size];
        RANDOM.nextBytes(bytes);
        return hex(bytes,bytes.length);
    }
    private static String hex(byte[] bytes,int length) {
        char[] alphabet="0123456789abcdef".toCharArray(), result=new char[length*2];
        for(int i=0;i<length;i++){int b=bytes[i]&255; result[2*i]=alphabet[b>>>4]; result[2*i+1]=alphabet[b&15];}
        return new String(result);
    }
    private static byte[] hmac(byte[] key,byte[] data) throws Exception {
        Mac mac=Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key,"HmacSHA256"));
        return mac.doFinal(data);
    }
    private static byte[] derive(byte[] prk,String label) throws Exception {
        byte[] info=("Fold Desk rendezvous v2/"+label).getBytes(StandardCharsets.US_ASCII);
        byte[] block=Arrays.copyOf(info,info.length+1); block[info.length]=1;
        return hmac(prk,block);
    }
    PairChannel(String token,String fingerprint) throws Exception {
        this(token,fingerprint,false);
    }
    PairChannel(String token,String fingerprint,boolean wake) throws Exception {
        this(token,fingerprint,wake,false);
    }
    PairChannel(String token,String fingerprint,boolean wake,boolean notice) throws Exception {
        String pin=PinnedHttps.fingerprint(fingerprint);
        byte[] salt=new byte[32];
        for(int i=0;i<32;i++)salt[i]=(byte)Integer.parseInt(pin.substring(i*2,i*2+2),16);
        byte[] hash=MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
        byte[] prk=hmac(salt,hash);
        if(wake)prk=derive(prk,"wake v1");
        host=(wake ? "fdw-" : "fdh-")+hex(derive(prk,"address"),24);
        phone="fdp-"+randomHex(16); call=(notice?"fdn-":"fdc-")+randomHex(16);
        outgoing=new SecretKeySpec(derive(prk,"phone to host"),"AES");
        incoming=new SecretKeySpec(derive(prk,"host to phone"),"AES");
    }
    private byte[] context(String step) {
        return ("FD2|"+host+"|"+phone+"|"+call+"|"+step).getBytes(StandardCharsets.US_ASCII);
    }
    static String publicSdp(String raw) {
        StringBuilder out=new StringBuilder();
        for(String line:raw.split("\\r?\\n")) {
            if(line.isEmpty() || line.startsWith("a=candidate:") || line.startsWith("a=end-of-candidates") ||
                line.startsWith("a=remote-candidates:") || line.startsWith("a=ssrc:") || line.startsWith("a=ssrc-group:") ||
                line.startsWith("a=msid:") || line.startsWith("a=msid-semantic:") || line.startsWith("a=rtcp:") || line.startsWith(PROOF))continue;
            if(line.startsWith("o=")) {
                String[] f=line.split("\\s+");
                if(f.length==6)line="o=- "+f[1]+" "+f[2]+" IN IP4 0.0.0.0";
            } else if(line.startsWith("c="))line="c=IN IP4 0.0.0.0";
            else if(line.startsWith("m=")) {
                String[] f=line.split("\\s+");
                if(f.length>=4 && !"0".equals(f[1])) {f[1]="9";line=String.join(" ",f);}
            }
            out.append(line).append("\r\n");
        }
        return out.toString();
    }
    JSONObject send(String step,JSONObject message) throws Exception {
        byte[] iv=new byte[12]; RANDOM.nextBytes(iv);
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,outgoing,new GCMParameterSpec(128,iv)); cipher.updateAAD(context(step));
        byte[] encrypted=cipher.doFinal(message.toString().getBytes(StandardCharsets.UTF_8));
        byte[] wire=ByteBuffer.allocate(iv.length+encrypted.length).put(iv).put(encrypted).array();
        String box=Base64.getEncoder().encodeToString(wire);
        if(box.length()>=LIMIT)throw new IOException("连接信息超出限制");
        if(!"offer".equals(step))throw new IOException("信令只接受媒体协商");
        String sdp=publicSdp(message.getString("sdp"));
        int index=sdp.indexOf("\r\nm=");
        if(index<0)throw new IOException("无媒体描述");
        String signed=sdp.substring(0,index+2)+PROOF+box+"\r\n"+sdp.substring(index+2);
        if(signed.length()>=LIMIT-1024)throw new IOException("连接信息超出限制");
        return new JSONObject().put("type","OFFER").put("dst",host).put("payload",
                new JSONObject().put("type","media").put("connectionId",call)
                    .put("sdp",new JSONObject().put("type","offer").put("sdp",signed)));
    }
    JSONObject receive(JSONObject packet,String expected) throws Exception {
        if(!"ANSWER".equals(packet.optString("type")) || !host.equals(packet.optString("src"))) return null;
        JSONObject p=packet.optJSONObject("payload");
        if(p==null || !call.equals(p.optString("connectionId")) || !"media".equals(p.optString("type")))return null;
        JSONObject description=p.optJSONObject("sdp");
        if(!"answer".equals(expected) || description==null || !"answer".equals(description.optString("type")))return null;
        String outer=description.getString("sdp");
        if(outer.length()>=LIMIT)return null;
        String box="";
        for(String line:outer.split("\\r?\\n"))if(line.startsWith(PROOF)){
            if(!box.isEmpty())throw new IOException("回应身份不明确");
            box=line.substring(PROOF.length());
        }
        if(box.length()<40 || box.length()>=LIMIT)throw new IOException("加密响应长度无效");
        byte[] wire=Base64.getDecoder().decode(box);
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,incoming,new GCMParameterSpec(128,wire,0,12)); cipher.updateAAD(context(expected));
        JSONObject clear=new JSONObject(new String(cipher.doFinal(wire,12,wire.length-12),StandardCharsets.UTF_8));
        if(!publicSdp(clear.getString("sdp")).equals(publicSdp(outer)))throw new IOException("电脑的媒体协商没有通过身份校验");
        return clear;
    }
}
