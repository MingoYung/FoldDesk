package cn.folddesk.live;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import org.json.JSONObject;

/** Addresses can change. One paired computer always has one fixed TLS identity. */
final class ComputerProfile {
    interface Attempt<T> { T run(String endpoint) throws Exception; }

    static LinkedHashSet<String> addresses(JSONObject profile, boolean cellular) {
        LinkedHashSet<String> order = new LinkedHashSet<>();
        order.add(profile.optString("manual"));
        order.add(profile.optString(cellular ? "wan" : "lan"));
        order.add(profile.optString("endpoint"));
        order.add(profile.optString(cellular ? "lan" : "wan"));
        order.remove("");
        return order;
    }

    static <T> T reachable(JSONObject profile, boolean cellular, Attempt<T> attempt) throws Exception {
        return reachable(profile,cellular,null,attempt);
    }

    static ArrayList<String> ordered(JSONObject profile,boolean cellular,String preferred){
        ArrayList<String> list=new ArrayList<>(addresses(profile,cellular));
        if(preferred!=null && list.remove(preferred))list.add(0,preferred);
        return list;
    }

    static <T> T reachable(JSONObject profile, boolean cellular, String preferred, Attempt<T> attempt) throws Exception {
        IOException failure = new IOException("没有可用的电脑地址");
        for (String candidate : ordered(profile,cellular,preferred)) {
            try { return attempt.run(candidate); }
            catch (PinnedHttps.Unreachable e) { failure = e; }
        }
        throw failure;
    }

    static void updateRoutes(JSONObject profile, JSONObject source) throws Exception {
        for (String field : new String[]{"lan","wan"}) {
            if (!source.has(field) || !(source.opt(field) instanceof String)) continue;
            String value=source.getString(field);
            if (value.isEmpty()) {
                if (field.equals("wan")) profile.remove(field);
                continue;
            }
            try { profile.put(field,PinnedHttps.endpoint(value)); }
            catch (Exception ignored) { /* A bad optional address never replaces a usable saved one. */ }
        }
        if (source.opt("name") instanceof String) {
            String name=displayName(source.getString("name"));
            if (!name.isEmpty()) profile.put("name",name);
        }
    }

    static void rememberDiscovery(JSONObject profile,JSONObject authenticated) throws Exception {
        if(authenticated.opt("discovery") instanceof Boolean)
            profile.put("discovery",authenticated.getBoolean("discovery"));
    }

    static boolean useDiscovery(JSONObject profile) {
        return profile.optBoolean("discovery") && profile.optBoolean("localDiscovery",true);
    }

    static String displayName(String input) {
        if (input == null) return "";
        String name=input.trim();
        if (name.isEmpty() || name.codePointCount(0,name.length()) > 96) return "";
        return name.codePoints().anyMatch(c -> Character.isISOControl(c) || Character.getType(c)==Character.FORMAT
                || c==0xfffd || c==0x2028 || c==0x2029) ? "" : name;
    }

    static JSONObject publicFields(JSONObject profile,boolean auto) throws Exception {
        return new JSONObject().put("paired",profile.has("token")).put("endpoint",profile.optString("endpoint"))
            .put("lan",profile.optString("lan")).put("wan",profile.optString("wan")).put("name",profile.optString("name"))
            .put("fingerprint",profile.optString("fingerprint")).put("autoConnect",auto)
            .put("discoveryAvailable",profile.optBoolean("discovery"))
            .put("discoveryAllowed",profile.has("token") && profile.optBoolean("localDiscovery",true));
    }
}
