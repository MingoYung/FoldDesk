package cn.folddesk.live;

import android.net.Network;
import java.io.IOException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.json.JSONObject;

/** The control worker owns the socket. Only the WebView's own thread may verify the page. */
final class WakeRequest {
    private WakeRequest() {}

    static DiscoveryClient.Guard guard(Executor ui, BooleanSupplier active,
                                       DiscoveryClient.Guard current) {
        return () -> {
            current.check();
            FutureTask<Boolean> verified=new FutureTask<>(active::getAsBoolean);
            try {
                ui.execute(verified);
                if (!verified.get(2,TimeUnit.SECONDS))
                    throw new IOException("已离开 Fold Desk，停止等待，不会重发");
            } catch(InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("唤醒已取消，未自动重发");
            } catch(ExecutionException | TimeoutException | RuntimeException e) {
                throw new IOException("无法确认手机前台页面，已停止唤醒（W1）");
            } finally {
                verified.cancel(false);
            }
            // Cancellation or a network handoff can happen while waiting for the UI.
            current.check();
        };
    }

    static JSONObject run(Network net, JSONObject profile, JSONObject args, Executor ui,
                          BooleanSupplier active, DiscoveryClient.Guard current,
                          Consumer<DiscoveryClient> pending, DiscoveryClient.WakeProgress progress)
            throws IOException {
        DiscoveryClient.Guard check=guard(ui,active,current);
        check.check();
        String sdp=args.optString("sdp","");
        if (sdp.isEmpty())throw new IOException("手机未能准备直连信息（W2）");
        DiscoveryClient client;
        try {
            client=DiscoveryClient.wakeClient(profile.getString("token"),profile.getString("fingerprint"));
        } catch(Exception failure) {
            throw new IOException("无法核对已配对的电脑，唤醒请求未发送（W3）");
        }
        pending.accept(client);
        try(DiscoveryClient owned=client) {
            owned.wake(net,sdp,check,progress);
            check.check();
            return new JSONObject().put("ready",true);
        } catch(IOException failure) {
            throw failure;
        } catch(java.security.GeneralSecurityException failure) {
            throw new IOException("手机无法加密唤醒请求，未自动重发（W4）");
        } catch(Exception failure) {
            throw new IOException("唤醒协商未完成，未自动重发（W5）");
        } finally {
            pending.accept(null);
        }
    }
}
