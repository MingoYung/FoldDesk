package cn.folddesk.live;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.graphics.SurfaceTexture;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;
import org.json.JSONException;

/** Explicit, non-exported, offline QR capture. Returns a pairing invitation only after confirmation. */
public final class ScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private static final String IMAGE = "pickImage";
    private static final String INVITATION = "confirmedInvitation";
    private static final String FAILURE = "failure";
    private static final int CAMERA_PERMISSION = 51, PICK_IMAGE = 52;
    private boolean resumed, imageOnly, picking, asked, cameraFailed;
    private TextureView preview;
    private TextView status;
    private Button cameraButton;
    private ScanCamera camera;
    private ScanImage image;
    private Uri selection;
    private AlertDialog confirmation;

    static Intent intent(Context context, boolean imageOnly) {
        return new Intent(context, ScanActivity.class).putExtra(IMAGE, imageOnly);
    }

    static JSONObject payload(Intent result) {
        ScanCode code = result == null ? null : ScanCode.parse(result.getStringExtra(INVITATION));
        if (code == null) return null;
        try {
            return new JSONObject().put("lan", code.lan).put("wan", code.wan)
                    .put("fingerprint", code.fingerprint).put("code", code.code)
                    .put("name", code.name).put("routeOnly", code.routeOnly);
        } catch (JSONException invalid) { return null; }
    }

    static String error(Intent result) {
        return result == null || !result.hasExtra(FAILURE) ? "" : "无法打开系统图片选择器";
    }

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        // Exclude camera frames and the temporary invitation from system task snapshots.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        imageOnly = getIntent().getBooleanExtra(IMAGE, false);
        picking = saved != null && saved.getBoolean("picking");
        asked = saved != null && saved.getBoolean("asked");
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((v, in) -> {
                Insets x = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                v.setPadding(x.left, x.top, x.right, x.bottom);
                return WindowInsets.CONSUMED;
            });
        } else root.setFitsSystemWindows(true);
        status = new TextView(this);
        status.setTextSize(17);
        status.setGravity(Gravity.CENTER);
        int margin = (int)(12 * getResources().getDisplayMetrics().density);
        status.setPadding(margin, margin, margin, margin);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setText("对准电脑上显示的 Fold Desk 配对二维码");
        root.addView(status);
        preview = new TextureView(this);
        preview.setContentDescription("相机取景");
        preview.setSurfaceTextureListener(this);
        root.addView(preview, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout actions = new LinearLayout(this);
        cameraButton = button(actions, "相机", () -> {
            imageOnly = false;
            asked = false;
            cameraFailed = false;
            startCamera();
        });
        button(actions, "从图片识别", this::pick);
        button(actions, "取消", this::finish);
        root.addView(actions);
        setContentView(root);
        if (imageOnly && saved == null) pick();
    }

    private Button button(LinearLayout parent, String label, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setOnClickListener(v -> action.run());
        parent.addView(b, new LinearLayout.LayoutParams(0, -2, 1));
        return b;
    }

    @Override public void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putBoolean("picking", picking);
        out.putBoolean("asked", asked);
    }
    @Override public void onResume() {
        super.onResume();
        resumed = true;
        if (selection != null) {
            Uri uri = selection;
            selection = null;
            decodeImage(uri);
        } else startCamera();
    }
    @Override public void onPause() {
        resumed = false;
        closeCamera();
        if (image != null) { image.cancel(); image = null; }
        super.onPause();
    }

    private void pick() {
        if (picking || isFinishing()) return;
        closeCamera();
        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("image/*").putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        picking = true;
        try { startActivityForResult(pick, PICK_IMAGE); }
        catch (ActivityNotFoundException unavailable) {
            picking = false;
            if (imageOnly) { setResult(RESULT_CANCELED, new Intent().putExtra(FAILURE, true)); finish(); }
            else { status.setText("系统图片选择器不可用，请用相机识别"); startCamera(); }
        }
    }

    @Override public void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_IMAGE) return;
        picking = false;
        if (result != RESULT_OK || data == null || data.getData() == null) {
            if (imageOnly) finish(); else startCamera();
            return;
        }
        selection = data.getData();
        if (resumed) {
            Uri uri = selection; selection = null; decodeImage(uri);
        }
    }

    private void decodeImage(Uri uri) {
        status.setText("正在手机上识别图片…");
        ScanImage job = new ScanImage();
        image = job;
        new Thread(() -> {
            String raw = null;
            try { raw = job.read(getContentResolver(), uri); }
            catch (OutOfMemoryError oversizedImage) { /* Offer a cropped image on devices with smaller heaps. */ }
            catch (Exception unavailable) { /* Show a stable message, without logging the image or QR. */ }
            final String captured = raw;
            runOnUiThread(() -> {
                if (image != job || !resumed || isFinishing()) return;
                image = null;
                if (captured != null && handle(captured)) return;
                status.setText("无法识别配对码。请裁出完整的二维码，再选择清晰的图片");
                imageOnly = true;
                cameraButton.setEnabled(true);
            });
        }, "fold-desk-image").start();
    }

    private void startCamera() {
        if (!resumed || imageOnly || picking || image != null || confirmation != null || camera != null ||
                cameraFailed || isFinishing() || !preview.isAvailable()) return;
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            if (!asked) {
                asked = true;
                requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION);
            } else {
                status.setText("相机权限未开启。可以选择图片，也可以在系统设置中允许相机后重试");
            }
            return;
        }
        status.setText("对准电脑上显示的 Fold Desk 配对二维码");
        cameraButton.setEnabled(false);
        camera = new ScanCamera(this, preview, new ScanCamera.Listener() {
            @Override public void read(String raw) {
                if (!handle(raw)) status.setText("这个码不能用于配对，请对准电脑端生成的 Fold Desk 二维码");
            }
            @Override public void unavailable() {
                camera = null;
                cameraFailed = true;
                cameraButton.setEnabled(true);
                status.setText("相机暂时不可用，可以重试或从图片识别");
            }
        });
        camera.open();
    }

    private boolean handle(String raw) {
        if (!resumed || isFinishing() || confirmation != null) return false;
        ScanCode code = ScanCode.parse(raw);
        if (code == null) return false;
        closeCamera();
        status.setText(code.routeOnly ? "已识别地址更新二维码" : "已识别配对二维码");
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(code.routeOnly ? "更新这台电脑的连接地址？" : "连接这台电脑？")
                .setMessage(code.name + "\n\n请核对电脑端显示的证书指纹\n" + code.displayFingerprint())
                .setPositiveButton(code.routeOnly ? "核对并更新地址" : "连接这台电脑", (d, which) -> {
                    setResult(RESULT_OK, new Intent().putExtra(INVITATION, raw)); finish();
                })
                .setNegativeButton("取消", (d, which) -> finish())
                .setOnCancelListener(d -> finish())
                .create();
        confirmation = dialog;
        dialog.show();
        return true;
    }

    private void closeCamera() {
        if (camera != null) { camera.close(); camera = null; }
        if (cameraButton != null) cameraButton.setEnabled(true);
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == CAMERA_PERMISSION) startCamera();
    }
    @Override public void onSurfaceTextureAvailable(SurfaceTexture texture, int w, int h) { startCamera(); }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int w, int h) {
        if (camera != null) camera.updateTransform();
    }
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) { closeCamera(); return true; }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture texture) { }
}
