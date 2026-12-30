package cn.folddesk.live;

import java.net.URI;
import java.net.URLDecoder;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** A pairing QR has a fixed grammar. Never forward arbitrary scanned URLs to an intent or WebView. */
final class ScanCode {
    private static final Set<String> FIELDS = new HashSet<>(Arrays.asList("v", "lan", "wan", "fp", "code", "name"));
    final String lan, wan, fingerprint, code, name;
    final boolean routeOnly;

    private ScanCode(String lan, String wan, String fingerprint, String code, String name, boolean routeOnly) {
        this.lan = lan;
        this.wan = wan;
        this.fingerprint = fingerprint;
        this.code = code;
        this.name = name;
        this.routeOnly = routeOnly;
    }

    static ScanCode parse(String text) {
        // Fail with a generic error: java.net parsing errors can include their original input.
        try {
            if (text == null || text.length() > 4096) return null;
            boolean isPair = text.startsWith("folddesk://pair?");
            boolean isRoute = text.startsWith("folddesk://route?");
            if (!isPair && !isRoute) return null;
            URI uri = new URI(text);
            String expectedAuth = isPair ? "pair" : "route";
            if (!expectedAuth.equals(uri.getRawAuthority()) || uri.getRawFragment() != null ||
                    !"".equals(uri.getRawPath()) || uri.getRawQuery() == null) return null;
            Map<String,String> values = new HashMap<>();
            for (String field : uri.getRawQuery().split("&", -1)) {
                int sep = field.indexOf('=');
                if (sep < 1) return null;
                String key = field.substring(0, sep);
                if (!FIELDS.contains(key) || values.containsKey(key)) return null;
                String value = URLDecoder.decode(field.substring(sep + 1), "UTF-8");
                if (value.isEmpty() || value.codePoints().anyMatch(ScanCode::unsafeCharacter)) return null;
                values.put(key, value);
            }
            if (!"1".equals(values.get("v"))) return null;
            String fp = values.get("fp"), code = values.get("code"), name = values.get("name");
            if (fp == null || !fp.matches("[A-Fa-f0-9]{64}")) return null;
            if (isPair) {
                if (code == null || !code.matches("(?:[A-Fa-f0-9]{16}|[A-Fa-f0-9]{4}(?:-[A-Fa-f0-9]{4}){3})")) return null;
            } else if (code != null) {
                return null;
            }
            if (name == null || name.trim().isEmpty() || name.codePointCount(0,name.length()) > 96) return null;
            String lan = endpoint(values.get("lan"));
            String wan = values.containsKey("wan") ? endpoint(values.get("wan")) : "";
            String normalizedCode = code == null ? "" : code.replace("-", "").toUpperCase(Locale.ROOT);
            return new ScanCode(lan, wan, fp.toLowerCase(Locale.ROOT), normalizedCode, name.trim(), isRoute);
        } catch (Exception rejected) {
            return null;
        }
    }

    private static boolean unsafeCharacter(int codePoint) {
        return codePoint == 0xfffd || Character.isISOControl(codePoint) || Character.getType(codePoint) == Character.FORMAT
                || codePoint == 0x2028 || codePoint == 0x2029;
    }

    private static String endpoint(String input) throws Exception {
        if (input == null || input.length() > 1024 || !input.equals(input.trim())) throw new IllegalArgumentException();
        URI uri = new URI(input);
        String authority = uri.getRawAuthority();
        if (authority == null || authority.endsWith(":") || authority.contains("%")) throw new IllegalArgumentException();
        return PinnedHttps.endpoint(input);
    }

    String displayFingerprint() {
        StringBuilder grouped = new StringBuilder();
        for (int i = 0; i < fingerprint.length(); i += 4) {
            if (i != 0) grouped.append(i % 16 == 0 ? '\n' : ' ');
            grouped.append(fingerprint.substring(i, i + 4).toUpperCase(Locale.ROOT));
        }
        return grouped.toString();
    }
}
