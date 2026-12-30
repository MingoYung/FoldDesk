package cn.folddesk.live;

public class NoticeLabelTest {
    static void ok(boolean b){if(!b)throw new AssertionError();}
    public static void main(String[] args){
        ok(NoticeLabel.valid("Antigravity","A01BCDEF"));
        ok(!NoticeLabel.valid("Other","A01BCDEF") && !NoticeLabel.valid("Codex","invalid"));
        ok(NoticeLabel.title("Codex","").equals("Codex · 未命名会话"));
        ok(NoticeLabel.body("A01BCDEF","ask").equals("#A01BCDEF · 有问题需要你回复"));
        NoticeRecovery r=new NoticeRecovery();
        ok(!r.preferSignal("wifi","pc",100));
        r.usedSignal("wifi","pc",100);
        ok(r.preferSignal("wifi","pc",50000) && !r.preferSignal("other","pc",50000));
        ok(!r.preferSignal("wifi","another",50000));
        r.usedSignal("wifi","pc",50000);
        ok(!r.preferSignal("wifi","pc",90100));
        ok(NoticeRecovery.stalled(35100,100,false) && !NoticeRecovery.stalled(35100,100,true));
        ok(!NoticeRecovery.stalled(35099,100,false) && NoticeRecovery.stalled(55100,100,true));
        ok(!NoticeRecovery.stalled(88000,0,true));
        ok(!NoticeRecovery.renew(27099,100,false,true,true));
        ok(NoticeRecovery.renew(27100,100,false,true,true));
        ok(!NoticeRecovery.renew(27100,100,false,true,false));
        ok(!NoticeRecovery.renew(27100,100,false,false,true));
        ok(!NoticeRecovery.renew(27100,100,true,true,true));
        ok(!NoticeRecovery.renew(88000,0,false,true,true));
        ok(NoticeRecovery.renew(55100,100,true,true,true));
        NoticeRecovery stats=new NoticeRecovery();
        stats.begin(100);stats.poll(3000);stats.poll(70100);stats.delivered();stats.delivered();
        String old=stats.end(71500);
        ok(old.contains("67 秒") && old.contains("2 条"));
        ok(stats.end(400000).isEmpty());
        stats.begin(90000);stats.poll(110000);ok(stats.end(111000).isEmpty());
        System.out.println("PASS long network gap retained after a successful poll and reset on next pause");
        System.out.println("PASS background refresh timing, foreground, posting, backoff and negotiation");
        ok(NoticeRecovery.summary(14000,false,false,false,false,0,0).isEmpty());
        ok(NoticeRecovery.summary(160000,false,false,false,false,1000,0).contains("服务仍在运行"));
        ok(NoticeRecovery.summary(160000,true,false,false,false,0,0).contains("重启"));
        ok(NoticeRecovery.summary(160000,false,true,false,false,0,0).contains("已停止"));
        ok(NoticeRecovery.summary(160000,false,false,true,false,0,0).contains("限制"));
        ok(NoticeRecovery.summary(160000,false,false,false,true,0,0).contains("VPN"));
        ok(NoticeRecovery.summary(160000,false,false,false,false,60000,1).contains("60 秒"));
        ok(NoticeRecovery.summary(160000,false,false,false,false,1000,4).contains("4 次"));
        System.out.println("PASS diagnosis persists across foreground reconnect scenarios");
        System.out.println("PASS title + short code, missing names, backup route scope, monotonic deadlines");
    }
}
