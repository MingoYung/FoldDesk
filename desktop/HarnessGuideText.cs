using System;
using System.IO;
using System.Text;

namespace FoldDesk {
    /// <summary>
    /// Single source of truth for the Chinese Harness onboarding instructions.
    /// Compiled into both Fold Desk.exe and folddesk-notify.exe so the UI copy button
    /// and CLI `guide` command always match the shipped implementation.
    /// </summary>
    public static class HarnessGuideText {
        public const string Version = "0.6.33";
        public const string CliFileName = "folddesk-notify.exe";
        public const string DefaultInstallPath = @"C:\Program Files\FoldDesk\folddesk-notify.exe";

        public static string ResolveInstalledCliPath() {
            try {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                if (!string.IsNullOrEmpty(baseDir)) {
                    string candidate = Path.Combine(baseDir, CliFileName);
                    if (File.Exists(candidate)) {
                        return candidate;
                    }
                }
            } catch (Exception) {
                // Fall back to the canonical MSI install location.
            }
            return DefaultInstallPath;
        }

        public static string BuildGuide(string cliPath) {
            string exe = string.IsNullOrWhiteSpace(cliPath) ? ResolveInstalledCliPath() : cliPath.Trim();
            var sb = new StringBuilder(4608);
            sb.AppendLine("# Fold Desk 0.6.33 · Harness 手机任务进度通知接入指令");
            sb.AppendLine("已注册自动通知的 Codex 和 Antigravity 会报告处理状态。除非用户要求详细进度，请保留自动通知，避免重复发送。");
            sb.AppendLine("自动通知只传应用名和状态。结束表示当前轮次已结束，任务是否达成请在电脑核对。");
            sb.AppendLine();
            sb.AppendLine("你正在这台 Windows 电脑上执行任务。用户已安装 Fold Desk 0.6.33，并希望你在任务关键节点主动发送纯文本进度通知到用户已配对的手机系统通知栏。");
            sb.AppendLine("无需 MCP、无需额外账号、不访问任何远控凭据、不开放网络端口。本工具仅通过当前登录用户的受保护 Windows 本机命名管道把纯文本交给正在运行的 Fold Desk，由 Fold Desk 通过已配对手机的固定证书加密通道送达。");
            sb.AppendLine();
            sb.AppendLine("## 1. 实际命令位置");
            sb.AppendLine("- 默认安装路径：`" + exe + "`");
            sb.AppendLine("- 如在 PowerShell 中调用，请使用 `& \"" + exe + "\" ...`；在 CMD 中直接用 `\"" + exe + "\" ...`。");
            sb.AppendLine("- 手机端须由用户在 Fold Desk 连接面板手动开启「任务通知」并同意 Android 通知权限；如电脑未运行 Fold Desk 或未配对手机，命令会明确返回非 0 退出码。");
            sb.AppendLine();
            sb.AppendLine("## 2. 可直接照抄运行的示例（PowerShell）");
            sb.AppendLine("```powershell");
            sb.AppendLine("$Notify = \"" + exe + "\"");
            sb.AppendLine();
            sb.AppendLine("# (1) 任务开始前可选检查本机服务就绪状态（仅证明本机 CLI/服务可用，不确认任何单条消息）");
            sb.AppendLine("& $Notify health");
            sb.AppendLine();
            sb.AppendLine("# (2) 发布任务开始");
            sb.AppendLine("& $Notify send --event start --task-id \"task-001\" --title \"开始重构构建\" --stage \"环境检查\" --progress 5 --body \"正在检查依赖与测试基线\" --source \"harness\" --idempotency-key \"task-001:start\"");
            sb.AppendLine();
            sb.AppendLine("# (3) 发布阶段进度（复用同一 --task-id 可在手机通知栏原地更新进度）");
            sb.AppendLine("& $Notify send --event progress --task-id \"task-001\" --title \"正在运行集成测试\" --stage \"测试阶段 2/3\" --progress 65 --body \"已完成 13/20 个用例，暂无失败\" --idempotency-key \"task-001:stage-2\"");
            sb.AppendLine();
            sb.AppendLine("# (4) 发布任务完成");
            sb.AppendLine("& $Notify send --event ask --title \"有问题需要回复\" --body \"请回到电脑查看。\" --no-wait");
            sb.AppendLine("& $Notify send --event done --task-id \"task-001\" --title \"构建与测试全部通过\" --stage \"交付完成\" --progress 100 --body \"已生成产物并通过回归验证\" --idempotency-key \"task-001:done\"");
            sb.AppendLine();
            sb.AppendLine("# (5) 发布任务失败");
            sb.AppendLine("& $Notify send --event fail --task-id \"task-001\" --title \"构建失败需要人工确认\" --stage \"签名校验\" --body \"证书指纹校验未通过，已停止后续步骤\" --idempotency-key \"task-001:fail\"");
            sb.AppendLine();
            sb.AppendLine("# (6) 不等待手机回执（仅确认本机入队，返回 exitCode=10 且 waitTimedOut=false），稍后按 noticeId 或幂等键查询手机确认结果");
            sb.AppendLine("& $Notify send --event progress --task-id \"task-001\" --title \"后台编译中\" --progress 40 --no-wait --idempotency-key \"task-001:compile\"");
            sb.AppendLine("& $Notify status --idempotency-key \"task-001:compile\" --wait 10");
            sb.AppendLine();
            sb.AppendLine("# (7) 正文含复杂多行中文或引号时，可用 --stdin-json 通过 UTF-8 标准输入提交");
            sb.AppendLine("'{ \"event\":\"progress\",\"taskId\":\"task-001\",\"title\":\"阶段汇报\",\"stage\":\"汇总\",\"progress\":80,\"body\":\"第一行摘要\\n第二行结果\",\"idempotencyKey\":\"task-001:sum\" }' | & $Notify send --stdin-json");
            sb.AppendLine("```");
            sb.AppendLine();
            sb.AppendLine("## 3. 参数规格与限制");
            sb.AppendLine("- `--event`（必填）：`start` | `progress` | `ask` | `done` | `fail`");
            sb.AppendLine("- `--title`（必填）：单行纯文本，1–120 字符");
            sb.AppendLine("- `--body`（可选）：纯文本正文，最多 600 字符、最多 8 行（手机端按纯文本渲染，不执行命令、不自动打开链接）");
            sb.AppendLine("- `--task-id`（可选）：任务标识，1–64 字符，仅允许 `A-Za-z0-9._:-`");
            sb.AppendLine("- `--stage`（可选）：阶段名称，1–80 字符");
            sb.AppendLine("- `--progress`（可选）：整数 `0`–`100`");
            sb.AppendLine("- `--idempotency-key`（可选，强烈推荐）：幂等去重 ID，1–96 字符，仅允许 `A-Za-z0-9._:/-`。同键同内容重发会返回原记录当前真实状态并标记 `deduplicated: true`（若原记录已获手机确认则返回 `0 / delivered`，仍在排队则返回 `10 / queued`，按手机设置跳过返回 `12 / filtered`，已过期则返回 `11 / expired`）；同键但内容不同则拒绝并返回 `2 / idempotency_conflict`");
            sb.AppendLine("- `--ttl`（可选）：本机队列暂存有效期，30–86400 秒，默认 `1800` 秒（30 分钟）");
            sb.AppendLine("- `--wait`（可选）：等待手机回执的最长秒数，0–30 秒，默认 `12` 秒；`--no-wait` 等价于 `--wait 0`");
            sb.AppendLine("- `--source`（可选）：来源标识（如 `codex` / `claude` / `antigravity`），1–48 字符");
            sb.AppendLine("- `--text`（可选）：改为输出单行中文摘要；默认输出标准 UTF-8 JSON");
            sb.AppendLine();
            sb.AppendLine("## 4. 返回状态与退出码（严格区分「本机就绪」「电脑仅入队/等待超时」与「手机端已确认处理」）");
            sb.AppendLine("命令默认向 stdout 输出单行 UTF-8 JSON，核心字段：`exitCode`、`ok`、`status`、`queued`、`phoneConfirmed`、`waitTimedOut`、`deduplicated`、`noticeId`、`pendingCount`、`phoneOnline`、`phoneNotificationsEnabled`、`phoneBlockedReason`、`retryAfterSeconds`、`message`。");
            sb.AppendLine();
            sb.AppendLine("| 子命令 | 退出码 | JSON `status` | 关键布尔/字段 | 准确含义（切勿混用） |");
            sb.AppendLine("| --- | --- | --- | --- | --- |");
            sb.AppendLine("| `health` | `0` | `ready` | `paired=true`, `queued=false`, `phoneConfirmed=false` | **仅本机 CLI/服务可用**：证明本机 Fold Desk 正在运行且已配对手机（附带 `phoneOnline` 观察值），**不确认任何一条消息已送达**。 |");
            sb.AppendLine("| `send` / `status` | `0` | `delivered` | `noticeId` 对应 `queued=false`, `phoneConfirmed=true` | **手机端已确认处理**：已配对手机通过固定证书加密通道收到该 `noticeId`，核验 Android 系统通知权限并实际交由系统通知栏展示后返回有效 `/notice/ack`。**仅代表手机端已确认处理，不保证用户本人已看到或阅读。** |");
            sb.AppendLine("| `send` / `status` | `10` | `queued` | `queued=true`, `phoneConfirmed=false`, `waitTimedOut=false` | **仅电脑已入队（未等待或被手机权限拦截）**：使用 `--no-wait` 直接入队，或手机回报 `phoneBlockedReason`（如 `permission_denied`）；尚未获手机确认，绝不可说成“手机已收到”。 |");
            sb.AppendLine("| `send` / `status` | `10` | `queued` | `queued=true`, `phoneConfirmed=false`, `waitTimedOut=true` | **等待手机确认超时（仍在电脑队列）**：已超过 `--wait` 秒数仍未收到手机 `/notice/ack`；通知仍保留在电脑队列中待 TTL 内补发，稍后可用 `status --id <noticeId>` 复查。 |");
            sb.AppendLine("| `send` / `status` | `12` | `filtered` | `queued=false`, `phoneConfirmed=false` | 用户没有订阅该类提醒，已跳过。请勿重试或换类型补发。新版手机默认只提醒完成。 |");
            sb.AppendLine("| `send` / `status` | `11` | `expired` | `queued=false`, `phoneConfirmed=false` | **TTL 过期未送达**：该 `noticeId` 在有效期内未获手机确认，已从待发队列清除。 |");
            sb.AppendLine("| `send` / `status` | `2` | `idempotency_conflict` | `ok=false`, 附带原 `noticeId` | **幂等键冲突**：同一 `--idempotency-key` 被用于不同内容的通知；请更换新键，不要盲目覆盖。 |");
            sb.AppendLine("| `send` / `status` / `health` | `2` | `invalid_argument` / `not_found` | `ok=false` | 参数格式/长度不合法，或查询不到对应 `noticeId` / `idempotencyKey`。 |");
            sb.AppendLine("| 任意 | `3` | `host_unavailable` | `ok=false` | 本机 Fold Desk 未运行、服务已暂停，或当前用户私有 IPC 管道不可达。 |");
            sb.AppendLine("| 任意 | `4` | `unpaired` | `ok=false` | 本机 Fold Desk 尚未配对手机，或手机授权已被撤销（旧队列已清空，不会泄漏给新手机）。 |");
            sb.AppendLine("| `send` | `5` | `queue_full` | `ok=false` | 本机待发队列已达上限（64 条未确认通知），拒绝静默丢弃；请等手机恢复接收或降低频率。 |");
            sb.AppendLine("| 任意 | `6` | `rate_limited` | `ok=false`, `retryAfterSeconds` | **触发本机限流**（发信 60 条/分钟）；请等待至少 `retryAfterSeconds` 秒并按指数退避，随后**复用同一 `--idempotency-key`** 重试。 |");
            sb.AppendLine("| 任意 | `7` | `auth_error` / `ipc_error` | `ok=false` | 同 Windows 登录用户身份核验未通过或本机 IPC 读写异常。 |");
            sb.AppendLine();
            sb.AppendLine("## 5. 幂等重试、退避与汇报规范");
            sb.AppendLine("1. **绝不把 `health` 当作送达证明**：`health` 返回 `0 / ready` 只代表本机服务在线；汇报某条进度是否送达必须以该条 `noticeId` 的 `send` 或 `status` 返回 `exitCode=0` 且 `status=\"delivered\"` 且 `phoneConfirmed=true` 为准，并如实表述为“手机端已确认发出系统通知（不代表用户已阅读）”。");
            sb.AppendLine("2. **区分入队、超时、幂等与退避**：");
            sb.AppendLine("   - `exitCode=10`（`queued`）：根据 `waitTimedOut` 和 `phoneBlockedReason` 区分“主动不等待入队”“等待超时仍在排队”“手机系统通知权限受阻”；不中断用户主任务，必要时稍后调用 `status --id <noticeId>` 复查。");
            sb.AppendLine("   - `exitCode=6`（`rate_limited`）：读取 `retryAfterSeconds` 退避后，使用**完全相同的 `--idempotency-key` 与正文**重试。");
            sb.AppendLine("   - 幂等命中（`deduplicated=true`）：不会重复弹窗，而是返回原记录当前真实状态（`0 / delivered`、`10 / queued` 或 `11 / expired`）。");
            sb.AppendLine("3. **节点频率与安全红线**：仅在任务开始（`start`）、关键阶段变化（`progress`，建议间隔 >= 15 秒或阶段切换）、完成（`done`）和失败/阻塞（`fail`）发送；严禁把密钥、Token、密码、Cookie、私钥或敏感文件内容写入通知文本。");
            sb.AppendLine("4. **常见故障排查**：");
            sb.AppendLine("   - `exitCode=3`：确认右下角托盘里的 Fold Desk 正在运行且未处于「暂停连接」，并与当前 Harness 属于同一 Windows 登录用户。");
            sb.AppendLine("   - `exitCode=4`：在桌面端 Fold Desk 完成手机扫码配对；撤销或重新配对会立即清空旧队列，不会泄漏历史消息。");
            sb.AppendLine("   - `exitCode=10` 且 `phoneOnline=false`：检查手机与电脑同 Wi-Fi / 已验证直连，并在手机端 Fold Desk 手动开启「任务通知」；若手机端被系统强制停止，需重新打开手机端手动开启后才会补发。");
            sb.AppendLine("   - `exitCode=10` 且 `phoneNotificationsEnabled=false`（或 `phoneBlockedReason` 非空）：手机未授予 Android 13+ 通知权限或关闭了 Fold Desk 通知通道，需用户在手机系统设置允许通知后自动补发。");
            return sb.ToString();
        }
    }
}
