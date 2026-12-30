package cn.folddesk.live;

/** Titles are optional, short references are stable across turns. No fallback to chat contents. */
final class NoticeLabel {
    private NoticeLabel() {}
    static String source(String s) {
        return "Codex".equals(s)||"Antigravity".equals(s)?s:"Fold Desk";
    }
    static boolean valid(String source,String code) {
        return !"Fold Desk".equals(source(source)) && code!=null && code.matches("[A-F0-9]{8}");
    }
    static String title(String source,String label) {
        return source(source)+" · "+(label.isEmpty()?"未命名会话":label);
    }
    static String summary(String event) {
        switch(event) {
            case "ask":return "有问题需要你回复";
            case "done":return "本轮已完成";
            case "fail":return "任务异常或已取消";
            case "start":return "已开始处理";
            default:return "任务有新进展";
        }
    }
    static String body(String code,String event) {
        return "#"+code+" · "+summary(event);
    }
}
