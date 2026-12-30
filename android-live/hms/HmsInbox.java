package cn.folddesk.live;

/** An explicit notification tap only opens the read-only local inbox. */
public final class HmsInbox extends android.app.Activity {
    @Override protected void onCreate(android.os.Bundle saved) {
        super.onCreate(saved);
        if("cn.folddesk.live.PUSH_INBOX".equals(getIntent().getAction()))
            startActivity(new android.content.Intent(this, NoticeInboxActivity.class)
                .putExtra("systemAlert",true).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK |
                    android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP | android.content.Intent.FLAG_ACTIVITY_CLEAR_TOP));
        finish();
    }
}
