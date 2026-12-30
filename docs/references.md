# Fold Desk 0.6.34 · 参考与回归依据

这些社区案例用于设计故障注入，并不证明 Fold Desk 有同一根因。独立实现，没有复制第三方项目的代码。

| 依据 | 取舍 | 隔离验收 |
|---|---|---|
| [Happy 协议](https://github.com/slopus/happy/blob/main/docs/protocol.md) 与 [会话客户端](https://github.com/slopus/happy/blob/main/packages/happy-cli/src/api/apiSession.ts) | 采用按会话区分消息、按序确认的做法。沿用已配对直连。消息按目标和版本核对，同一时刻只有一次请求。 | 切 A 到 B 后迟到的 A 数据不可覆盖 B。分片丢失和重复片不能触发发送。发送回执丢失要提示人工核实。 |
| [Codex 安卓与 Windows 恢复故障 #61165](https://github.com/openai/codex/issues/61165) 和 [长会话 #28480](https://github.com/openai/codex/issues/28480) | 恢复后必须获取当前会话最新快照。限制尾部读取量，给出可重试状态。 | 模拟后台、重连、轮询过期、换会话。旧内容不能当成已同步内容，手动断开后不恢复。 |
| [Codex 多个写入方争用 #40558](https://github.com/openai/codex/issues/40558) 与 [应用服务器接口](https://developers.openai.com/codex/app-server/) | 只读已有会话记录，不启动第二个会话写入方。桌面输入只对前台可确认的空输入框生效。 | 同名、焦点变化、非空草稿、待审批、回复已变更时停止。真实桌面软件的可访问性仍须实机核实。 |
| [RustDesk 触控讨论 #15226](https://github.com/rustdesk/rustdesk/discussions/15226) 和 [移动端交互源码](https://github.com/rustdesk/rustdesk/blob/master/flutter/lib/mobile/pages/remote_page.dart) | 阅读时本地滚动，远控按键、指针和媒体暂停。退后台使用普通保持时限，退出恢复控制。 | 触控、键入、复制、退后台和折返，确认不向电脑发送鼠标事件、麦克风帧或隐式确认。 |
| [Android 折叠状态和窗口尺寸](https://developer.android.com/develop/adaptive-apps/guides/foldables/make-your-app-fold-aware) | 屏幕形态与旋转组合决定布局，键盘导致页面高度变化只重排阅读页。当前用实际屏幕指标推断内外屏，不能把模拟器当作 目标手机 实测。 | 四种布局独立修改、迁移、复制、重置，反复切换，弹出键盘不换布局。 |
