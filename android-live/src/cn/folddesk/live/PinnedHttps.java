package cn.folddesk.live;

import java.io.*;
import java.net.*;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.*;

/** Authenticate the particular computer certificate whose fingerprint the user took from the host. */
final class PinnedHttps {
    interface Open { URLConnection open(URL url) throws IOException; }
    static final class Unreachable extends IOException {
        Unreachable(String message, IOException cause) { super(message,cause); }
    }
    static final class Busy extends IOException {
        final int retryAfter;
        Busy(int retryAfter) {
            super(retryAfter > 0 ? "电脑正在结束或核对上一次连接，请重试"
                                : "若刚从后台返回，请稍后重试。若原会话仍在使用，请先断开。");
            this.retryAfter = retryAfter;
        }
    }

    static String endpoint(String value) throws Exception {
        if (value == null || value.length() > 1200) throw new IOException("电脑地址无效");
        URI uri = new URI(value.trim());
        String path = uri.getRawPath();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                || uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null
                || (path != null && !path.isEmpty() && !"/".equals(path)) || uri.getPort() == 0 || uri.getPort() > 65535) {
            throw new IOException("请输入电脑显示的 HTTPS 地址和端口");
        }
        return new URI("https", null, uri.getHost(), uri.getPort(), null, null, null).toASCIIString();
    }

    static String unbracket(String host) {
        if (host == null) return "";
        String h = host.trim();
        if (h.startsWith("[") && h.endsWith("]") && h.length() >= 2) {
            return h.substring(1, h.length() - 1);
        }
        return h;
    }

    static boolean isIpv6Literal(String bareHost) {
        return bareHost != null && !bareHost.isEmpty() && bareHost.indexOf(':') >= 0
                && bareHost.matches("[0-9a-fA-F:.]+");
    }

    static boolean isIpLiteral(String bareHost) {
        if (bareHost == null || bareHost.isEmpty()) return false;
        return isIpv6Literal(bareHost) || bareHost.matches("\\d{1,3}(?:\\.\\d{1,3}){3}");
    }

    static boolean sameHost(String a, String b) {
        String ua = unbracket(a);
        String ub = unbracket(b);
        if (ua.isEmpty() || ub.isEmpty()) return false;
        if (ua.equalsIgnoreCase(ub)) return true;
        if (isIpv6Literal(ua) && isIpv6Literal(ub)) {
            try {
                return java.util.Arrays.equals(
                        InetAddress.getByName(ua).getAddress(),
                        InetAddress.getByName(ub).getAddress());
            } catch (UnknownHostException ignored) { return false; }
        }
        return false;
    }

    static boolean isPrivateLanEndpoint(String value) {
        try {
            String bare = unbracket(new URI(endpoint(value)).getHost());
            if (!isIpLiteral(bare)) return false;
            InetAddress addr = InetAddress.getByName(bare);
            return addr.isSiteLocalAddress() || addr.isLinkLocalAddress();
        } catch (Exception ignored) {
            return false;
        }
    }

    static String fingerprint(String value) throws IOException {
        String result = value.replace(":", "").replaceAll("\\s", "").toLowerCase(java.util.Locale.ROOT);
        if (!result.matches("[0-9a-f]{64}")) throw new IOException("证书指纹须为 64 位十六进制字符");
        return result;
    }

    static void verifyCertificate(X509Certificate cert, String pin) throws CertificateException {
        verify(cert, fingerprintOrThrow(pin));
    }

    private static String fingerprintOrThrow(String pin) throws CertificateException {
        try { return fingerprint(pin); }
        catch (IOException e) { throw new CertificateException(e.getMessage(), e); }
    }

    static SSLContext createPinnedContext(String pin) throws Exception {
        final String expected = fingerprint(pin);
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException { throw new CertificateException(); }
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException();
                verify(chain[0], expected);
            }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{trust}, null);
        return tls;
    }

    private static void verify(X509Certificate cert, String pin) throws CertificateException {
        cert.checkValidity();
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
            byte[] expected = new byte[32];
            for (int i = 0; i < 32; i++) expected[i] = (byte)Integer.parseInt(pin.substring(i*2,i*2+2),16);
            if (!MessageDigest.isEqual(expected, digest)) throw new CertificateException("证书指纹不符");
        } catch (java.security.NoSuchAlgorithmException e) { throw new CertificateException(e); }
    }

    static String post(Open transport, String address, String pin, String path, String payload, String token) throws Exception {
        if (!("/pair".equals(path) || "/offer".equals(path) || "/close".equals(path))) throw new IOException("无效请求");
        return request(transport,address,pin,path,payload,token);
    }

    static void checkIdentity(Open transport,String address,String pin) throws Exception {
        request(transport,address,pin,"/",null,null);
    }

    private static String request(Open transport, String address, String pin, String path, String payload, String token) throws Exception {
        return exchange(transport,address,pin,path,payload == null ? null : payload.getBytes(StandardCharsets.UTF_8),token,null,null);
    }

    interface Progress { void update(int percent); }
    static String uploadVideo(Open transport,String address,String pin,String token,InputStream in,
                              long bytes,String action,ImageGuard guard,Progress progress) throws Exception {
        if(!"save".equals(action)&&!"copy".equals(action)&&!"paste".equals(action))
            throw new IOException("请选择视频操作");
        if(bytes<128 || bytes>2000000000L || token==null || token.isEmpty())
            throw new IOException("请选择不超过 2 GB 的视频");
        guard.check();
        URL url = new URL(endpoint(address)+"/video/upload");
        String expected=fingerprint(pin);
        HttpsURLConnection conn=(HttpsURLConnection)transport.open(url);
        try {
            conn.setSSLSocketFactory(createPinnedContext(expected).getSocketFactory());
            conn.setHostnameVerifier((host,session)->{
                if(!sameHost(url.getHost(),host))return false;
                try { verifyCertificate((X509Certificate)session.getPeerCertificates()[0],expected);return true; }
                catch(Exception e){return false;}
            });
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(35000);
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type","application/octet-stream");
            conn.setRequestProperty("Authorization","Bearer "+token);
            conn.setRequestProperty("X-FoldDesk-Video","sha256-v1");
            conn.setRequestProperty("X-FoldDesk-Video-Action",action);
            conn.setFixedLengthStreamingMode((int)bytes+32);
            conn.connect();
            verifyCertificate((X509Certificate)conn.getServerCertificates()[0],expected);
            MessageDigest sha=MessageDigest.getInstance("SHA-256");
            byte[] buf=new byte[65536];
            guard.check();
            try(OutputStream out=conn.getOutputStream()){
                int pct=-1;
                for(long sent=0;sent<bytes;){
                    int n=in.read(buf,0,(int)Math.min(buf.length,bytes-sent));
                    if(n<=0)throw new IOException("视频读取中断，请重新选择");
                    guard.check();
                    sha.update(buf,0,n);
                    out.write(buf,0,n);
                    sent+=n;
                    int now=(int)(sent*100/bytes);
                    if(now!=pct)progress.update(pct=now);
                }
                if(in.read()!=-1)throw new IOException("视频长度有变化，请重新选择");
                guard.check();
                out.write(sha.digest());
            }
            int code=conn.getResponseCode();
            if(code==507)throw new IOException("电脑视频目录可用空间不足");
            if(code==401 || code==403)throw new IOException("电脑已撤销授权");
            if(code==409)throw new IOException("连接已变化，请重新发送");
            if(code==429)throw new IOException("请等上一段视频结束后重试");
            if(code==404)throw new IOException("请将电脑端更新到 0.6.8");
            if(code!=200)throw new IOException("电脑未接受这段视频，请检查格式和可用空间");
            try(InputStream reply=conn.getInputStream(); ByteArrayOutputStream result=new ByteArrayOutputStream()){
                int n;
                while((n=reply.read(buf))!=-1){
                    if(result.size()+n>1024)throw new IOException();
                    result.write(buf,0,n);
                }
                return result.toString("UTF-8");
            }
        }finally{conn.disconnect();}
    }
    interface ImageGuard { void check() throws IOException; }
    static String layout(Open transport, String address, String pin, String token,
                         String payload, ImageGuard guard) throws Exception {
        byte[] data=payload.getBytes(StandardCharsets.UTF_8);
        if (data.length>65536 || token==null || token.isEmpty()) throw new IOException("布局数据或配对信息无效");
        guard.check();
        return exchange(transport,address,pin,"/layouts",data,token,null,guard);
    }
    static String postImage(Open transport, String address, String pin, String token,
                            byte[] body, String ticket, ImageGuard guard) throws Exception {
        guard.check();
        if (ticket!=null && !ticket.matches("[a-zA-Z0-9_-]{32}")) throw new IOException("电脑未确认本次发送");
        return exchange(transport,address,pin,ticket==null?"/image/prepare":"/image/upload",body,token,ticket,guard);
    }

    private static String exchange(Open transport, String address, String pin, String path, byte[] body,
                                   String token, String ticket, ImageGuard guard) throws Exception {
        URL url = new URL(endpoint(address) + path);
        final String expected = fingerprint(pin);
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException { throw new CertificateException(); }
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException();
                verify(chain[0], expected);
            }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{trust}, null);
        HttpsURLConnection conn = (HttpsURLConnection) transport.open(url);
        try {
            conn.setSSLSocketFactory(tls.getSocketFactory());
            // A self-signed host may be reached under a changing address. Its paired identity is the exact leaf.
            conn.setHostnameVerifier((host, session) -> {
                if (!sameHost(url.getHost(), host)) return false;
                try {
                    verify((X509Certificate)session.getPeerCertificates()[0], expected);
                    return true;
                } catch (Exception mismatch) { return false; }
            });
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(body==null ? 4000 : "/close".equals(url.getPath()) ? 6000 : 25000);
            if (body == null) {
                conn.setRequestMethod("HEAD");
            } else {
                if (body.length > (ticket==null?131072:25*1024*1024)) throw new IOException("图片或请求过大");
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", ticket==null?"application/json":"application/octet-stream");
                if (ticket!=null) conn.setRequestProperty("X-FoldDesk-Image", ticket);
                conn.setRequestProperty("Accept", "application/json");
                if (token != null) conn.setRequestProperty("Authorization","Bearer " + token);
                conn.setFixedLengthStreamingMode(body.length);
            }
            // Only a failure before the application request can be retried at another address.
            // Once a one-time pairing code or SDP offer is sent its outcome might be committed.
            try {
                conn.connect();
                verify((X509Certificate)conn.getServerCertificates()[0],expected);
            } catch (SSLException e) {
                throw new Unreachable("TLS 验证失败，请在电脑重新核对证书指纹及有效期",e);
            } catch (IOException e) {
                throw new Unreachable("无法直连电脑，请核对地址、端口与网络",e);
            }
            if (body == null) return "";
            if (guard!=null) guard.check();
            try (OutputStream os=conn.getOutputStream()) {
                if (guard==null) os.write(body);
                else for (int pos=0;pos<body.length;pos+=65536) {
                    guard.check();
                    os.write(body,pos,Math.min(65536,body.length-pos));
                }
            }
            int status=conn.getResponseCode();
            if ("/layouts".equals(path)) {
                if(status==404 || status==405) throw new IOException("电脑端需升级到 0.6.7 才能备份布局");
                if(status==409) throw new IOException("会话或方案已变化，请重新打开电脑备份");
                if(status==410) throw new IOException("这份电脑备份已被删除");
                if(status==507) throw new IOException("电脑备份已满，请先删除不用的方案");
                if(status==503) throw new IOException("暂时无法读写电脑备份，原文件已保留");
                if(status==400 || status==413) throw new IOException("电脑未接受这份布局");
            } else if (guard!=null) {
                if(status==404 || status==405) throw new IOException("电脑端暂不支持传图，请更新到 0.6.4");
                if(status==409) throw new IOException("会话已变化，请重新连接后再发送");
                if(status==503) throw new IOException("电脑剪贴板或图片文件夹忙，请稍后重试");
                if(status==400 || status==413) throw new IOException("电脑未接收图片，请重新选择或缩小图片");
            }
            if (status == 401 || status == 403) throw new IOException("配对码错误、已过期或电脑已撤销授权");
            if (status == 409 || status == 423) {
                String retry = conn.getHeaderField("Retry-After");
                throw new Busy(retry != null && retry.matches("[1-3]") ? Integer.parseInt(retry) : 0);
            }
            if (status == 429) throw new IOException("电脑暂时限制重试，请稍后再试");
            if (status < 200 || status >= 300) throw new IOException("电脑返回 HTTP " + status);
            try (InputStream in=conn.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()) {
                byte[] chunk=new byte[4096]; int n;
                while ((n=in.read(chunk))!=-1) {
                    if (out.size()+n > 131072) throw new IOException("电脑响应过长");
                    out.write(chunk,0,n);
                }
                return out.toString("UTF-8");
            }
        } catch (SSLException error) { throw new IOException("TLS 验证失败，请在电脑重新核对证书指纹及有效期"); }
        catch (SocketTimeoutException error) { throw new IOException("电脑连接超时，请核对地址、端口与网络"); }
        catch (ConnectException | UnknownHostException error) { throw new IOException("无法直连电脑，请核对地址、端口与网络"); }
        finally { conn.disconnect(); }
    }

}
