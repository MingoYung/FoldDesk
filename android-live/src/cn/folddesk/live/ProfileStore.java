package cn.folddesk.live;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class ProfileStore {
    private static final String ALIAS = "folddesk.paired.v1";
    private final SharedPreferences prefs;
    private final String purpose;
    ProfileStore(Context ctx) { this(ctx,"device"); }
    ProfileStore(Context ctx,String purpose) {
        this.purpose=purpose;
        prefs=ctx.getSharedPreferences(purpose, Context.MODE_PRIVATE);
    }
    // Preserve the existing pairing format. A temporary record cannot be used as a profile.
    private void bindPurpose(Cipher cipher) {
        if(!"device".equals(purpose))cipher.updateAAD(purpose.getBytes(StandardCharsets.UTF_8));
    }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS,null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return gen.generateKey();
    }
    JSONObject get() throws Exception {
        String sealed=prefs.getString("ciphertext",null);
        if (sealed == null) return new JSONObject();
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128, Base64.decode(prefs.getString("iv",""),Base64.NO_WRAP)));
        bindPurpose(cipher);
        return new JSONObject(new String(cipher.doFinal(Base64.decode(sealed,Base64.NO_WRAP)),StandardCharsets.UTF_8));
    }
    void save(JSONObject data) throws Exception {
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        bindPurpose(cipher);
        byte[] sealed=cipher.doFinal(data.toString().getBytes(StandardCharsets.UTF_8));
        if (!prefs.edit().putString("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
                .putString("ciphertext",Base64.encodeToString(sealed,Base64.NO_WRAP)).commit()) throw new java.io.IOException("无法保存配对");
    }
    void forget() throws Exception {
        if (!prefs.edit().clear().commit()) throw new java.io.IOException("无法清除配对");
    }
}
