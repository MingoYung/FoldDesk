package cn.folddesk.live;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Pinned-TLS HTTPS transport strictly for /notice/pull and /notice/ack.
 * Reuses the exact paired host certificate SHA-256 fingerprint and Bearer token,
 * without touching remote-desktop, input, or media sessions.
 */
final class NoticeTransport {
    static final String PATH_PULL = "/notice/pull";
    static final String PATH_ACK = "/notice/ack";
    private static final int MAX_BODY_BYTES = 131072;

    static final class AuthRevoked extends IOException {
        AuthRevoked(String message) { super(message); }
    }

    static final class RateLimited extends IOException {
        final int retryAfterSeconds;
        RateLimited(int seconds) {
            super("电脑端通知接口暂时限流，稍后自动重试");
            this.retryAfterSeconds = Math.max(1, Math.min(seconds, 60));
        }
    }

    static final class BlockedItem {
        final String id;
        final String reason;
        BlockedItem(String id, String reason) {
            this.id = id;
            this.reason = reason;
        }
    }

    static final class LegacyFilter extends IOException { }
    static final class CancelHandle {
        private final AtomicBoolean cancelled = new AtomicBoolean(false);
        private volatile HttpsURLConnection active;

        void attach(HttpsURLConnection conn) {
            active = conn;
            if (cancelled.get() && conn != null) {
                try { conn.disconnect(); } catch (RuntimeException ignored) {}
            }
        }

        void detach(HttpsURLConnection conn) {
            if (active == conn) active = null;
        }

        void cancel() {
            if (!cancelled.compareAndSet(false,true)) return;
            // disconnect() may block on an in-flight read. Do not run it on the
            // Android UI / ConnectivityManager thread. Capture this request only.
            HttpsURLConnection conn = active;
            if (conn != null) new Thread(()->{
                try { conn.disconnect(); } catch (RuntimeException ignored) {}
            },"FoldDesk-notice-cancel").start();
        }

        boolean isCancelled() {
            return cancelled.get();
        }
    }

    private NoticeTransport() {}

    static String sanitizeSingleLine(String raw, int maxLen) {
        if (raw == null || raw.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(Math.min(raw.length(), maxLen));
        boolean prevSpace = false;
        int len = raw.length();
        for (int i = 0; i < len && sb.length() < maxLen; ) {
            int cp = raw.codePointAt(i);
            i += Character.charCount(cp);
            if (cp == '\r' || cp == '\n' || cp == '\t' || cp == ' ') {
                if (sb.length() > 0 && !prevSpace) {
                    sb.append(' ');
                    prevSpace = true;
                }
                continue;
            }
            if (Character.isISOControl(cp) || Character.getType(cp) == Character.FORMAT
                    || cp == 0x2028 || cp == 0x2029 || cp == 0xFFFD) {
                continue;
            }
            sb.appendCodePoint(cp);
            prevSpace = false;
        }
        int end = sb.length();
        while (end > 0 && sb.charAt(end - 1) == ' ') end--;
        return sb.substring(0, end);
    }

    static String sanitizeBody(String raw, int maxLen, int maxLines) {
        if (raw == null || raw.isEmpty()) return "";
        String normalized = raw.replace("\r\n", "\n").replace('\r', '\n');
        StringBuilder sb = new StringBuilder(Math.min(normalized.length(), maxLen));
        int lines = 1;
        int len = normalized.length();
        for (int i = 0; i < len && sb.length() < maxLen; ) {
            int cp = normalized.codePointAt(i);
            i += Character.charCount(cp);
            if (cp == '\n') {
                if (lines >= maxLines) break;
                lines++;
                sb.append('\n');
                continue;
            }
            if (cp == '\t') {
                sb.append(' ');
                continue;
            }
            if (Character.isISOControl(cp) || Character.getType(cp) == Character.FORMAT
                    || cp == 0x2028 || cp == 0x2029 || cp == 0xFFFD) {
                continue;
            }
            sb.appendCodePoint(cp);
        }
        return sb.toString().trim();
    }

    static final int COMPLETION_ONLY = 1;
    private static final String[] EVENTS = {"done", "fail", "start", "progress", "ask"};

    static boolean selected(int mask, String event) {
        for (int i=0; i<EVENTS.length; i++) {
            if (EVENTS[i].equals(event)) return (mask & (1 << i)) != 0;
        }
        return false;
    }

    static int selection(List<String> events) {
        int mask = 0;
        for (String event : events) {
            int i = 0;
            while (i < EVENTS.length && !EVENTS[i].equals(event)) i++;
            if (i == EVENTS.length || (mask & (1 << i)) != 0) throw new IllegalArgumentException();
            mask |= 1 << i;
        }
        if (mask == 0) throw new IllegalArgumentException();
        return mask;
    }

    static List<String> names(int mask) {
        List<String> names = new java.util.ArrayList<>();
        for (String event : EVENTS) if (selected(mask, event)) names.add(event);
        if (names.isEmpty()) names.add("done");
        return names;
    }

    static String pullJsonPayload(int waitSeconds, int limit, boolean notificationsEnabled, String appVersion, int mask) {
        int clampedWait = Math.max(0, Math.min(waitSeconds, 20));
        int clampedLimit = Math.max(1, Math.min(limit, 32));
        String safeVer = sanitizeSingleLine(appVersion, 24);
        return "{\"waitSeconds\":" + clampedWait
                + ",\"limit\":" + clampedLimit
                + ",\"notificationsEnabled\":" + (notificationsEnabled ? "true" : "false")
                + ",\"events\":[\"" + String.join("\",\"", names(mask)) + "\"]"
                + ",\"appVersion\":" + jsonString(safeVer) + "}";
    }

    static String ackJsonPayload(List<String> ackIds, List<BlockedItem> blocked, boolean notificationsEnabled) {
        StringBuilder sb = new StringBuilder(256);
        sb.append("{\"ackIds\":[");
        if (ackIds != null) {
            for (int i = 0; i < ackIds.size(); i++) {
                if (i > 0) sb.append(',');
                sb.append(jsonString(ackIds.get(i)));
            }
        }
        sb.append("],\"blocked\":[");
        if (blocked != null) {
            for (int i = 0; i < blocked.size(); i++) {
                if (i > 0) sb.append(',');
                BlockedItem item = blocked.get(i);
                sb.append("{\"id\":").append(jsonString(item.id))
                  .append(",\"reason\":").append(jsonString(item.reason)).append('}');
            }
        }
        sb.append("],\"notificationsEnabled\":").append(notificationsEnabled ? "true" : "false").append('}');
        return sb.toString();
    }

    private static String jsonString(String value) {
        if (value == null) return "\"\"";
        StringBuilder sb = new StringBuilder(value.length() + 4);
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            switch (ch) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (ch < 0x20) {
                        sb.append(String.format("\\u%04x", (int) ch));
                    } else {
                        sb.append(ch);
                    }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static void verifyCert(X509Certificate cert, String pin) throws CertificateException {
        cert.checkValidity();
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
            byte[] expected = new byte[32];
            for (int i = 0; i < 32; i++) {
                expected[i] = (byte) Integer.parseInt(pin.substring(i * 2, i * 2 + 2), 16);
            }
            if (!MessageDigest.isEqual(expected, digest)) {
                throw new CertificateException("证书指纹不符");
            }
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new CertificateException(e);
        }
    }

    static String post(
            PinnedHttps.Open transport,
            String address,
            String pin,
            String path,
            String payload,
            String token,
            int readTimeoutMs,
            CancelHandle cancel) throws Exception {
        if (!(PATH_PULL.equals(path) || PATH_ACK.equals(path))) {
            throw new IOException("通知通道仅允许 /notice/pull 与 /notice/ack");
        }
        if (token == null || token.isEmpty()) {
            throw new AuthRevoked("未配对电脑");
        }
        if (cancel != null && cancel.isCancelled()) {
            throw new IOException("通知接收已停止");
        }
        URL url = new URL(PinnedHttps.endpoint(address) + path);
        final String expected = PinnedHttps.fingerprint(pin);
        X509TrustManager trust = new X509TrustManager() {
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                throw new CertificateException();
            }
            public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException();
                verifyCert(chain[0], expected);
            }
        };
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[]{trust}, null);
        HttpsURLConnection conn = (HttpsURLConnection) transport.open(url);
        if (cancel != null) cancel.attach(conn);
        try {
            conn.setSSLSocketFactory(tls.getSocketFactory());
            conn.setHostnameVerifier((host, session) -> {
                if (!PinnedHttps.sameHost(url.getHost(), host)) return false;
                try {
                    verifyCert((X509Certificate) session.getPeerCertificates()[0], expected);
                    return true;
                } catch (Exception mismatch) {
                    return false;
                }
            });
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(4500);
            conn.setReadTimeout(Math.max(4000, Math.min(readTimeoutMs, 30000)));
            byte[] body = payload.getBytes(StandardCharsets.UTF_8);
            if (body.length > MAX_BODY_BYTES) throw new IOException("通知请求过长");
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setFixedLengthStreamingMode(body.length);
            try {
                conn.connect();
                verifyCert((X509Certificate) conn.getServerCertificates()[0], expected);
            } catch (SSLException e) {
                throw new PinnedHttps.Unreachable("TLS 证书固定核验失败", e);
            } catch (IOException e) {
                throw new PinnedHttps.Unreachable("无法直连已配对电脑", e);
            }
            try (OutputStream os = conn.getOutputStream()) {
                os.write(body);
            }
            int status = conn.getResponseCode();
            if (status == 401 || status == 403) {
                throw new AuthRevoked("电脑已撤销本手机授权或配对凭据已失效");
            }
            if(status==400 && PATH_PULL.equals(path))throw new LegacyFilter();
            if (status == 429) {
                String retry = conn.getHeaderField("Retry-After");
                int sec = 5;
                if (retry != null && retry.matches("\\d{1,3}")) {
                    sec = Integer.parseInt(retry);
                }
                throw new RateLimited(sec);
            }
            if (status < 200 || status >= 300) {
                throw new IOException("电脑通知接口返回 HTTP " + status);
            }
            try (InputStream in = conn.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] chunk = new byte[4096];
                int n;
                while ((n = in.read(chunk)) != -1) {
                    if (out.size() + n > MAX_BODY_BYTES) throw new IOException("电脑通知响应过长");
                    out.write(chunk, 0, n);
                }
                return out.toString("UTF-8");
            }
        } catch (AuthRevoked | RateLimited | PinnedHttps.Unreachable e) {
            throw e;
        } catch (SSLException e) {
            throw new PinnedHttps.Unreachable("TLS 证书核验失败", e);
        } catch (SocketTimeoutException e) {
            throw new PinnedHttps.Unreachable("等待电脑通知响应超时", e);
        } catch (ConnectException | UnknownHostException e) {
            throw new PinnedHttps.Unreachable("无法直连已配对电脑", e);
        } finally {
            if (cancel != null) cancel.detach(conn);
            conn.disconnect();
        }
    }
}
