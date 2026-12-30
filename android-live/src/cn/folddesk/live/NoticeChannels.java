package cn.folddesk.live;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import org.json.JSONObject;

/**
 * Android notification channel management, Android 13+ permission checks,
 * plain-text notification rendering, and real OS active-notification verification.
 */
final class NoticeChannels {
    static final String CHANNEL_SERVICE = "folddesk_notice_service";
    static final String CHANNEL_TASKS = "folddesk_harness_tasks";
    static final int SERVICE_NOTIF_ID = 406201;

    static final class PermissionSnapshot {
        final boolean runtimeGranted;
        final boolean systemEnabled;
        final boolean channelEnabled;
        final boolean canPostTasks;

        PermissionSnapshot(boolean runtimeGranted, boolean systemEnabled, boolean channelEnabled) {
            this.runtimeGranted = runtimeGranted;
            this.systemEnabled = systemEnabled;
            this.channelEnabled = channelEnabled;
            this.canPostTasks = runtimeGranted && systemEnabled && channelEnabled;
        }

        String blockReason() {
            if (!runtimeGranted) return "permission_denied";
            if (!systemEnabled) return "notifications_disabled";
            if (!channelEnabled) return "channel_blocked";
            return "";
        }
    }

    static final class PostResult {
        final boolean posted;
        final String blockReason;

        private PostResult(boolean posted, String blockReason) {
            this.posted = posted;
            this.blockReason = blockReason;
        }

        static PostResult ok() { return new PostResult(true, ""); }
        static PostResult blocked(String reason) { return new PostResult(false, reason); }
    }

    private NoticeChannels() {}

    static void ensureChannels(Context ctx) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel serviceChannel = new NotificationChannel(
                CHANNEL_SERVICE,
                "任务通知后台接收状态",
                NotificationManager.IMPORTANCE_LOW);
        serviceChannel.setDescription("开启任务通知接收后显示的前台服务状态，随时可点击“停止接收”关闭。");
        serviceChannel.setShowBadge(false);
        nm.createNotificationChannel(serviceChannel);

        NotificationChannel taskChannel = new NotificationChannel(
                CHANNEL_TASKS,
                "电脑任务进度通知",
                NotificationManager.IMPORTANCE_HIGH);
        taskChannel.setDescription("接收来自已配对电脑 Harness 的纯文本任务开始、阶段进度、完成与失败通知。");
        taskChannel.enableVibration(true);
        taskChannel.setShowBadge(true);
        nm.createNotificationChannel(taskChannel);
    }

    static PermissionSnapshot checkPermissions(Context ctx) {
        ensureChannels(ctx);
        boolean runtimeGranted = Build.VERSION.SDK_INT < 33
                || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        boolean systemEnabled = nm != null && nm.areNotificationsEnabled();
        boolean channelEnabled = false;
        if (nm != null) {
            NotificationChannel ch = nm.getNotificationChannel(CHANNEL_TASKS);
            channelEnabled = ch == null || ch.getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        return new PermissionSnapshot(runtimeGranted, systemEnabled, channelEnabled);
    }

    private static int smallIconRes(Context ctx) {
        int id = ctx.getResources().getIdentifier("ic_notice_status", "drawable", ctx.getPackageName());
        return id != 0 ? id : android.R.drawable.ic_dialog_info;
    }

    static Notification buildServiceNotification(Context ctx, String statusText) {
        ensureChannels(ctx);
        Intent openIntent = new Intent(ctx, NoticeInboxActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
                ctx, 406210, openIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Intent retryIntent = new Intent(ctx,NoticeService.class).setAction(NoticeService.ACTION_RETRY);
        PendingIntent retryPi = PendingIntent.getForegroundService(
                ctx, 406212, retryIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent stopIntent = NoticeService.stopIntent(ctx);
        PendingIntent stopPi = PendingIntent.getService(
                ctx, 406211, stopIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        String safeStatus = NoticeTransport.sanitizeSingleLine(statusText, 120);
        if (safeStatus.isEmpty()) safeStatus = "正在直连监听已配对电脑的任务进度通知";

        Notification.Action stopAction = new Notification.Action.Builder(
                null, "停止接收", stopPi).build();

        return new Notification.Builder(ctx, CHANNEL_SERVICE)
                .setSmallIcon(smallIconRes(ctx))
                .setContentTitle("Fold Desk 任务通知接收中")
                .setContentText(safeStatus)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setContentIntent(openPi)
                .addAction(new Notification.Action.Builder(null, "重新接收", retryPi).build())
                .addAction(stopAction)
                .build();
    }

    static PostResult postTaskNotice(Context ctx, JSONObject notice) {
        PermissionSnapshot perm = checkPermissions(ctx);
        if (!perm.canPostTasks) {
            return PostResult.blocked(perm.blockReason());
        }
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) {
            return PostResult.blocked("notification_service_unavailable");
        }

        String noticeId = NoticeTransport.sanitizeSingleLine(notice.optString("id", ""), 64);
        String event = NoticeTransport.sanitizeSingleLine(notice.optString("event", "progress"), 16);
        String title = NoticeTransport.sanitizeSingleLine(notice.optString("title", ""), 120);
        String body = NoticeTransport.sanitizeBody(notice.optString("body", ""), 600, 8);
        String taskId = NoticeTransport.sanitizeSingleLine(notice.optString("taskId", ""), 64);
        String stage = NoticeTransport.sanitizeSingleLine(notice.optString("stage", ""), 80);
        String source = NoticeTransport.sanitizeSingleLine(notice.optString("source", ""), 48);
        int progress = (notice.has("progress") && !notice.isNull("progress")) ? notice.optInt("progress", -1) : -1;
        if (progress < 0 || progress > 100) progress = -1;

        if (title.isEmpty()) title = "电脑任务进度通知";

        String prefix;
        switch (event) {
            case "start":
                prefix = "▶ 开始 · ";
                break;
            case "done":
                prefix = "✅ 完成 · ";
                break;
            case "ask":
                prefix = "需要回复 · ";
                break;
            case "fail":
                prefix = "❌ 失败 · ";
                break;
            default:
                prefix = progress >= 0 ? ("⏳ " + progress + "% · ") : "⏳ 进展 · ";
                break;
        }
        boolean automated = taskId.matches("fd-[a-f0-9]{32}") &&
            (source.equals("Codex") || source.equals("Antigravity"));
        boolean named=NoticeLabel.valid(source,notice.optString("sessionCode",""));
        String displayTitle = (automated || named) ? title : prefix + title;

        StringBuilder meta = new StringBuilder();
        if (automated && !named) meta.append("任务 ").append(taskId.substring(3,9));
        if (!automated && !stage.isEmpty()) meta.append("阶段：").append(stage);
        if (!automated && !taskId.isEmpty()) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("任务：").append(taskId);
        }
        if (!automated && !named && !source.isEmpty()) {
            if (meta.length() > 0) meta.append(" · ");
            meta.append("来源：").append(source);
        }

        String summaryLine;
        if (!body.isEmpty()) {
            int nl = body.indexOf('\n');
            summaryLine = nl >= 0 ? body.substring(0, nl) : body;
        } else if (meta.length() > 0) {
            summaryLine = meta.toString();
        } else {
            summaryLine = "来自已配对电脑的纯文本任务通知";
        }

        StringBuilder expanded = new StringBuilder();
        if (meta.length() > 0) {
            expanded.append(meta);
            if (!body.isEmpty()) expanded.append('\n');
        }
        if (!body.isEmpty()) expanded.append(body);
        String fullText = expanded.length() > 0 ? expanded.toString() : summaryLine;

        // Pure plain-text notification: never opens links or runs commands.
        // Notification taps open the local inbox, never the remote desktop.
        Intent openIntent = new Intent(ctx, NoticeInboxActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent.putExtra("noticeId",noticeId);
        String tag = !"ask".equals(event) && !taskId.isEmpty() ? ("task:" + taskId) : ("notice:" + noticeId);
        int notifId = 410000 + (Math.abs(tag.hashCode()) % 80000);
        // When Huawei already posted this exact ID, enrich it in place without
        // ringing twice. An HTTP success alone never proves a notification exists.
        boolean replaceSystem=false;
        if(notice.optBoolean("systemNotice") && noticeId.matches("ntc_[a-f0-9]{24}")){
            int expected=0x40000000 | Integer.parseInt(noticeId.substring(noticeId.length()-7),16);
            try {
                for(StatusBarNotification posted:nm.getActiveNotifications()){
                    if(posted!=null && posted.getId()==expected && posted.getNotification()!=null
                            && CHANNEL_TASKS.equals(posted.getNotification().getChannelId())){
                        tag=posted.getTag(); notifId=expected; replaceSystem=true;
                        break;
                    }
                }
            }catch(RuntimeException ignored){ /* Fall through to ordinary posting. */ }
        }

        PendingIntent openPi = PendingIntent.getActivity(
                ctx, notifId, openIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        // A task's visible notification is updated in place. Its prior progress
        // notification must not count as Android accepting the completion.
        android.os.Bundle marker=new android.os.Bundle();
        marker.putString("cn.folddesk.live.event",noticeId);
        Notification.Builder builder = new Notification.Builder(ctx, CHANNEL_TASKS)
                .addExtras(marker)
                .setSmallIcon(smallIconRes(ctx))
                .setContentTitle(displayTitle)
                .setContentText(summaryLine)
                .setStyle(new Notification.BigTextStyle().bigText(fullText))
                .setAutoCancel(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis())
                .setCategory("ask".equals(event) ? Notification.CATEGORY_REMINDER : Notification.CATEGORY_STATUS)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(openPi);

        if (progress >= 0 && ("start".equals(event) || "progress".equals(event))) {
            builder.setProgress(100, progress, false);
        }
        if ("progress".equals(event)) {
            builder.setOnlyAlertOnce(false);
        }

        try {
            if(replaceSystem)builder.setOnlyAlertOnce(true);
            nm.notify(tag, notifId, builder.build());
        } catch (SecurityException denied) {
            return PostResult.blocked("permission_denied");
        } catch (RuntimeException error) {
            return PostResult.blocked("notify_failed");
        }

        // Verify the Android OS actually holds the active notification before ACKing delivery.
        if (verifyActiveInSystem(nm, tag, notifId, noticeId)) {
            return PostResult.ok();
        }
        PermissionSnapshot after = checkPermissions(ctx);
        if (!after.canPostTasks) {
            return PostResult.blocked(after.blockReason());
        }
        return PostResult.blocked("not_posted_by_system");
    }

    private static boolean verifyActiveInSystem(NotificationManager nm, String tag, int notifId, String event) {
        for (int attempt = 0; attempt < 6; attempt++) {
            if (!nm.areNotificationsEnabled()) return false;
            try {
                StatusBarNotification[] active = nm.getActiveNotifications();
                if (active != null) {
                    for (StatusBarNotification sbn : active) {
                        if (sbn != null && sbn.getId() == notifId && java.util.Objects.equals(tag,sbn.getTag())
                                && sbn.getNotification()!=null && sbn.getNotification().extras!=null
                                && event.equals(sbn.getNotification().extras.getString("cn.folddesk.live.event"))) {
                            return true;
                        }
                    }
                }
            } catch (RuntimeException ignored) {
                return false;
            }
            if (attempt < 5) {
                try { Thread.sleep(60L); }
                catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
        }
        return false;
    }
}
