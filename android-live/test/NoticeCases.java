package cn.folddesk.live;

import com.sun.net.httpserver.HttpsConfigurator;
import com.sun.net.httpserver.HttpsServer;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure-JVM verification for NoticeTransport:
 * - Pinned SHA-256 certificate matching and mismatch rejection
 * - Strict path allowlist (/notice/pull and /notice/ack only)
 * - Bearer auth, 401 AuthRevoked, 429 RateLimited
 * - Plain-text sanitization (strips control/bidi chars, enforces length/line caps)
 */
public final class NoticeCases {
    private static void expect(boolean cond, String msg) {
        if (!cond) throw new AssertionError(msg);
    }

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    public static void main(String[] args) throws Exception {
        // 1. Plain-text sanitization tests
        String dirty = "构建\u202E完成\u0000\t\n第二行";
        String cleanSingle = NoticeTransport.sanitizeSingleLine(dirty, 120);
        expect("构建完成 第二行".equals(cleanSingle), "Unexpected sanitizeSingleLine: " + cleanSingle);

        String multi = "第1行\r\n第2行\n第3行\n第4行\n第5行";
        String cleanMulti = NoticeTransport.sanitizeBody(multi, 200, 3);
        expect("第1行\n第2行\n第3行".equals(cleanMulti), "Unexpected sanitizeBody: " + cleanMulti);

        String pullJson = NoticeTransport.pullJsonPayload(99, 100, true, "0.6.10", NoticeTransport.COMPLETION_ONLY);
        expect(pullJson.contains("\"events\":[\"done\"]"), "default must be completion only");
        for (int mask=1; mask<32; mask++) {
            expect(NoticeTransport.selection(NoticeTransport.names(mask))==mask, "filter changed");
            expect(!NoticeTransport.selected(mask,"unknown"), "unknown event allowed");
        }
        for (String[] bad : new String[][]{{}, {"done","done"}, {"other"}}) {
            try {
                NoticeTransport.selection(java.util.Arrays.asList(bad));
                throw new AssertionError("invalid choice accepted");
            } catch (IllegalArgumentException expected) {}
        }
        expect(pullJson.contains("\"waitSeconds\":20") && pullJson.contains("\"limit\":32"),
                "Pull payload clamp failed: " + pullJson);

        String ackJson = NoticeTransport.ackJsonPayload(
                Collections.singletonList("ntc_0123456789abcdef01234567"),
                Collections.singletonList(new NoticeTransport.BlockedItem("ntc_fedcba9876543210fedcba98", "permission_denied")),
                false);
        expect(ackJson.contains("\"permission_denied\"") && ackJson.contains("\"notificationsEnabled\":false"),
                "Ack payload malformed: " + ackJson);

        // 2. Real pinned TLS server test using a freshly generated ephemeral test keystore
        if (args.length < 2) {
            throw new IllegalArgumentException("Expected keystore path and password");
        }
        String ksPath = args[0];
        char[] ksPass = args[1].toCharArray();
        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (java.io.FileInputStream fis = new java.io.FileInputStream(ksPath)) {
            ks.load(fis, ksPass);
        }
        String alias = ks.aliases().nextElement();
        X509Certificate cert = (X509Certificate) ks.getCertificate(alias);
        String goodPin = sha256Hex(cert.getEncoded());
        String badPin = "0000000000000000000000000000000000000000000000000000000000000000";

        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(ks, ksPass);
        SSLContext serverCtx = SSLContext.getInstance("TLS");
        serverCtx.init(kmf.getKeyManagers(), null, null);

        AtomicInteger mode = new AtomicInteger(200);
        HttpsServer server = HttpsServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setHttpsConfigurator(new HttpsConfigurator(serverCtx));
        server.createContext("/notice/pull", ex -> {
            String auth = ex.getRequestHeaders().getFirst("Authorization");
            int status = "Bearer synth-token-ok".equals(auth) ? mode.get() : 401;
            byte[] resp;
            if (status == 429) {
                ex.getResponseHeaders().add("Retry-After", "3");
                resp = "rate limited".getBytes(StandardCharsets.UTF_8);
            } else if (status == 200) {
                resp = "{\"epoch\":\"ep1\",\"notices\":[]}".getBytes(StandardCharsets.UTF_8);
            } else {
                resp = "unauthorized".getBytes(StandardCharsets.UTF_8);
            }
            ex.sendResponseHeaders(status, resp.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
        });
        server.createContext("/notice/ack", ex -> {
            String auth = ex.getRequestHeaders().getFirst("Authorization");
            int status = "Bearer synth-token-ok".equals(auth) ? 200 : 401;
            byte[] resp = "{\"confirmed\":[\"ntc_0123456789abcdef01234567\"],\"pendingCount\":0}".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(status, resp.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
        });
        server.start();
        try {
            String base = "https://127.0.0.1:" + server.getAddress().getPort();
            PinnedHttps.Open open = url -> url.openConnection(Proxy.NO_PROXY);

            // Path allowlist rejects /offer
            boolean rejectedPath = false;
            try {
                NoticeTransport.post(open, base, goodPin, "/offer", "{}", "synth-token-ok", 5000, null);
            } catch (IOException expected) {
                rejectedPath = true;
            }
            expect(rejectedPath, "Non-notice path /offer should have been rejected");

            // Bad certificate pin rejected
            boolean rejectedPin = false;
            try {
                NoticeTransport.post(open, base, badPin, NoticeTransport.PATH_PULL, pullJson, "synth-token-ok", 5000, null);
            } catch (PinnedHttps.Unreachable expected) {
                rejectedPin = true;
            }
            expect(rejectedPin, "Mismatched certificate fingerprint should have been rejected");

            // Good pin + good token -> 200
            String okPull = NoticeTransport.post(open, base, goodPin, NoticeTransport.PATH_PULL, pullJson, "synth-token-ok", 5000, null);
            expect(okPull.contains("\"ep1\""), "Expected ep1 in pull response: " + okPull);

            String okAck = NoticeTransport.post(open, base, goodPin, NoticeTransport.PATH_ACK, ackJson, "synth-token-ok", 5000, null);
            expect(okAck.contains("ntc_0123456789abcdef01234567"), "Expected confirmed id in ack response: " + okAck);

            // Revoked / wrong token -> AuthRevoked
            boolean revoked = false;
            try {
                NoticeTransport.post(open, base, goodPin, NoticeTransport.PATH_PULL, pullJson, "revoked-token", 5000, null);
            } catch (NoticeTransport.AuthRevoked expected) {
                revoked = true;
            }
            expect(revoked, "Revoked token must raise AuthRevoked");

            // 429 -> RateLimited
            mode.set(429);
            boolean rateLimited = false;
            try {
                NoticeTransport.post(open, base, goodPin, NoticeTransport.PATH_PULL, pullJson, "synth-token-ok", 5000, null);
            } catch (NoticeTransport.RateLimited expected) {
                rateLimited = (expected.retryAfterSeconds == 3);
            }
            expect(rateLimited, "429 must raise RateLimited with Retry-After=3");
        } finally {
            server.stop(0);
        }

        // 3. Real IPv6 loopback [::1] HTTPS server test (verifies bracketed vs unbracketed HostnameVerifier)
        HttpsServer v6Server = HttpsServer.create(new InetSocketAddress("::1", 0), 0);
        v6Server.setHttpsConfigurator(new HttpsConfigurator(serverCtx));
        v6Server.createContext("/notice/pull", ex -> {
            byte[] resp = "{\"epoch\":\"ep-v6\",\"notices\":[]}".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, resp.length);
            try (OutputStream os = ex.getResponseBody()) { os.write(resp); }
        });
        v6Server.createContext("/", ex -> {
            ex.sendResponseHeaders(200, -1);
            ex.close();
        });
        v6Server.start();
        try {
            String v6Base = "https://[::1]:" + v6Server.getAddress().getPort();
            PinnedHttps.Open open = url -> url.openConnection(Proxy.NO_PROXY);
            PinnedHttps.checkIdentity(open, v6Base, goodPin);
            String v6Pull = NoticeTransport.post(open, v6Base, goodPin, NoticeTransport.PATH_PULL, pullJson, "synth-token-ok", 5000, null);
            expect(v6Pull.contains("\"ep-v6\""), "Expected ep-v6 in IPv6 pull response: " + v6Pull);
        } finally {
            v6Server.stop(0);
        }

        System.out.println("PASS Android NoticeTransport & sanitization JVM cases");
    }
}
