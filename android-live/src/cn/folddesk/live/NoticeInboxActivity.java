package cn.folddesk.live;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Typeface;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Local, read-only task history. This task has no WebView, media owner or connection path. */
public final class NoticeInboxActivity extends Activity {
    private static final int BG=0xff0b1019, TEXT=0xfff3f6fc, SUB=0xffafbed3,
            BLUE=0xff83c2ff, OK=0xff57d9aa, ISSUE=0xffff9ea8;
    private static final int MATCH=ViewGroup.LayoutParams.MATCH_PARENT, WRAP=ViewGroup.LayoutParams.WRAP_CONTENT;
    private final SimpleDateFormat date = new SimpleDateFormat("MM/dd  HH:mm", Locale.getDefault());
    private final SharedPreferences.OnSharedPreferenceChangeListener updates=(prefs,key)->{
        if (key==null || "recent".equals(key)) render();
    };
    private LinearLayout list;
    private ScrollView scroll;

    private int dp(int units) { return Math.round(units * getResources().getDisplayMetrics().density); }
    private TextView text(String value,int size,int color,boolean strong) {
        TextView label=new TextView(this);
        label.setText(value);
        label.setTextSize(size);
        label.setTextColor(color);
        label.setLineSpacing(dp(2),1f);
        if (strong) label.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        return label;
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        LinearLayout root=new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setFitsSystemWindows(true);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        LinearLayout top=new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setPadding(dp(20),dp(6),dp(10),0);
        top.addView(text("Fold Desk",16,BLUE,true),new LinearLayout.LayoutParams(0,WRAP,1));
        Button close=new Button(this,null,android.R.attr.borderlessButtonStyle);
        close.setText("关闭");
        close.setTextColor(BLUE);
        close.setMinHeight(dp(48));
        close.setOnClickListener(v->finishAndRemoveTask());
        top.addView(close);
        root.addView(top,MATCH,WRAP);
        scroll=new ScrollView(this);
        list=new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(20),dp(8),dp(20),dp(36));
        scroll.addView(list,MATCH,WRAP);
        root.addView(scroll,new LinearLayout.LayoutParams(MATCH,0,1));
        root.addOnLayoutChangeListener((v,l,t,r,b,ol,ot,or,ob)->{
            int extra=Math.max(0,(r-l-v.getPaddingLeft()-v.getPaddingRight()-dp(580))/2);
            if (scroll.getPaddingLeft()!=extra) scroll.setPadding(extra,0,extra,0);
        });
        setContentView(root);
    }

    @Override protected void onStart() {
        super.onStart();
        NoticeStore.observePreferences(this,updates,true);
        render();
    }
    @Override protected void onStop() {
        NoticeStore.observePreferences(this,updates,false);
        super.onStop();
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        render();
        scroll.scrollTo(0,0);
    }
    private void render() {
        if (isFinishing() || list==null) return;
        list.removeAllViews();
        list.addView(text("任务通知",22,TEXT,true));
        list.addView(text("仅查看手机记录，不连接远程桌面。",14,SUB,false));
        boolean systemAlert=getIntent().getBooleanExtra("systemAlert",false);
        if(systemAlert)list.addView(text("华为推送仅显示任务状态。手机与电脑同步后，这里会显示会话信息。",14,SUB,false));
        JSONArray rows=NoticeStore.history(this);
        String focus=getIntent().getStringExtra("noticeId");
        if ("local-test".equals(focus)) {
            TextView test=text("手机通知测试成功",16,OK,true);
            test.setPadding(0,dp(22),0,0);
            list.addView(test);
        } else if (rows.length()==0) {
            TextView empty=text(systemAlert?"尚未同步到手机，可打开 Fold Desk 查看通知连接状态。":"暂无记录。可在 Fold Desk 的「联网 → 任务通知」里选择提醒时机。",16,SUB,false);
            empty.setPadding(0,dp(28),0,0);
            list.addView(empty);
        }
        for (int pass=0; pass<2; pass++) {
            for (int i=0; i<rows.length(); i++) {
                JSONObject row=rows.optJSONObject(i);
                if (row==null) continue;
                boolean selected=focus!=null && focus.equals(row.optString("id"));
                if (selected==(pass==0)) addNotice(row,selected);
            }
        }
    }
    private void addNotice(JSONObject row,boolean selected) {
        View divider=new View(this);
        divider.setBackgroundColor(selected?BLUE:0xff293348);
        LinearLayout.LayoutParams line=new LinearLayout.LayoutParams(MATCH,dp(1));
        line.setMargins(0,dp(20),0,dp(14));
        list.addView(divider,line);
        String event=row.optString("event","");
        String label="ask".equals(event)?"需要回复":"done".equals(event)?"完成":"fail".equals(event)?"异常或取消":"start".equals(event)?"开始":"进度";
        String task=row.optString("taskId","");
        String code=row.optString("sessionCode","");
        boolean named=NoticeLabel.valid(row.optString("source",""),code);
        if (named) label+="  ·  #"+code;
        else if (task.matches("fd-[a-f0-9]{32}")) label+="  ·  "+task.substring(3,9);
        int color="done".equals(event)?OK:"fail".equals(event)?ISSUE:BLUE;
        LinearLayout header=new LinearLayout(this);
        header.addView(text(label,13,color,true),new LinearLayout.LayoutParams(0,WRAP,1));
        header.addView(text(date.format(new Date(row.optLong("receivedAtMs"))),13,SUB,false));
        list.addView(header,MATCH,WRAP);
        TextView title=text(row.optString("title","任务通知"),16,TEXT,true);
        title.setPadding(0,dp(5),0,dp(3));
        list.addView(title);
        String body=row.optString("body","");
        if (!body.isEmpty() && !(named && body.equals(NoticeLabel.body(code,event)))) list.addView(text(body,14,SUB,false));
    }
}
