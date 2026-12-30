using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

[assembly: AssemblyTitle("Fold Desk Harness Notify CLI")]
[assembly: AssemblyProduct("Fold Desk")]
[assembly: AssemblyDescription("Fold Desk 本机 Harness 任务进度通知命令行工具")]
[assembly: AssemblyVersion("0.6.33.0")]
[assembly: AssemblyFileVersion("0.6.33.0")]

namespace FoldDesk {
    internal static class HarnessNotifyCli {
        const int MaxPayloadBytes = 8192;
        const int ExitDelivered = 0;
        const int ExitInvalid = 2;
        const int ExitHostUnavailable = 3;
        const int ExitUnpaired = 4;
        const int ExitQueueFull = 5;
        const int ExitRateLimited = 6;
        const int ExitIpcError = 7;
        const int ExitQueued = 10;
        const int ExitExpired = 11;
        const int ExitFiltered = 12;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool WaitNamedPipe(string lpNamedPipeName, int nTimeOut);

        const int ErrorFileNotFound = 2;
        const int ErrorAccessDenied = 5;
        const int ErrorSemTimeout = 121;
        const int ErrorPipeBusy = 231;

        static readonly JavaScriptSerializer Json = new JavaScriptSerializer {
            MaxJsonLength = 65536,
            RecursionLimit = 8
        };

        static int Main(string[] args) {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false);

            if (args.Length == 0 || IsHelpFlag(args[0])) {
                PrintUsage();
                return ExitDelivered;
            }

            string cmd = args[0].ToLowerInvariant();
            string[] rest = Slice(args, 1);
            if (cmd == "hook") return AutoEvents.Run(rest, RunSend);

            try {
                if (cmd == "version" || cmd == "--version" || cmd == "-v") {
                    Console.WriteLine(HarnessGuideText.Version);
                    return ExitDelivered;
                }
                if (cmd == "guide" || cmd == "instructions") {
                    return RunGuide(rest);
                }
                if (cmd == "health" || cmd == "doctor") {
                    return RunHealth(rest);
                }
                if (cmd == "status") {
                    return RunStatus(rest);
                }
                if (cmd == "send" || cmd == "notify") {
                    return RunSend(rest);
                }
                return EmitLocalError("invalid_argument", "未知子命令：" + args[0] + "。支持 send、status、health、guide、version。", false);
            } catch (CliArgException exc) {
                return EmitLocalError("invalid_argument", exc.Message, exc.TextMode);
            } catch (Exception exc) {
                return EmitLocalError("ipc_error", "执行失败：" + exc.Message, false);
            }
        }

        sealed class CliArgException : Exception {
            internal readonly bool TextMode;
            internal CliArgException(string message, bool textMode) : base(message) {
                TextMode = textMode;
            }
        }

        static bool IsHelpFlag(string arg) {
            return arg == "-h" || arg == "--help" || arg == "help" || arg == "/?";
        }

        static string[] Slice(string[] source, int start) {
            int len = Math.Max(0, source.Length - start);
            var outArr = new string[len];
            Array.Copy(source, start, outArr, 0, len);
            return outArr;
        }

        static void PrintUsage() {
            string exe = ResolveSelfPath();
            Console.WriteLine("Fold Desk Harness Notify CLI " + HarnessGuideText.Version);
            Console.WriteLine("仅通过当前 Windows 登录用户的私有命名管道向本机 Fold Desk 提交纯文本任务进度通知。");
            Console.WriteLine();
            Console.WriteLine("用法:");
            Console.WriteLine("  folddesk-notify send --event <start|progress|ask|done|fail> --title <标题> [选项]");
            Console.WriteLine("  folddesk-notify status (--id <noticeId> | --idempotency-key <key>) [--wait <秒>]");
            Console.WriteLine("  folddesk-notify health [--text]");
            Console.WriteLine("  folddesk-notify guide [--exe-path <路径>]");
            Console.WriteLine("  folddesk-notify version");
            Console.WriteLine();
            Console.WriteLine("当前程序路径: " + exe);
            Console.WriteLine("运行 `folddesk-notify guide` 可输出给新 Harness 直接复制的完整中文接入指令。");
        }

        static string ResolveSelfPath() {
            try {
                string loc = Assembly.GetExecutingAssembly().Location;
                if (!string.IsNullOrEmpty(loc)) return Path.GetFullPath(loc);
            } catch (Exception) { }
            return HarnessGuideText.DefaultInstallPath;
        }

        static int RunGuide(string[] args) {
            string customPath = null;
            for (int i = 0; i < args.Length; i++) {
                if (args[i] == "--exe-path" && i + 1 < args.Length) {
                    customPath = args[++i];
                } else if (IsHelpFlag(args[i])) {
                    PrintUsage();
                    return ExitDelivered;
                } else {
                    throw new CliArgException("guide 子命令不识别的参数：" + args[i], false);
                }
            }
            string displayPath = string.IsNullOrWhiteSpace(customPath) ? ResolveSelfPath() : customPath.Trim();
            Console.Write(HarnessGuideText.BuildGuide(displayPath));
            return ExitDelivered;
        }

        static int RunHealth(string[] args) {
            bool textMode = false;
            string stateDir = null;
            for (int i = 0; i < args.Length; i++) {
                string a = args[i];
                if (a == "--text") {
                    textMode = true;
                } else if (a == "--state-dir" && i + 1 < args.Length) {
                    stateDir = args[++i];
                } else if (IsHelpFlag(a)) {
                    PrintUsage();
                    return ExitDelivered;
                } else {
                    throw new CliArgException("health 子命令不识别的参数：" + a, textMode);
                }
            }
            var req = new Dictionary<string, object> { { "op", "health" } };
            return InvokePipe(stateDir, req, textMode, 5000);
        }

        static int RunStatus(string[] args) {
            bool textMode = false;
            string stateDir = null;
            string noticeId = null;
            string idem = null;
            double? waitSeconds = null;
            for (int i = 0; i < args.Length; i++) {
                string a = args[i];
                if (a == "--text") {
                    textMode = true;
                } else if (a == "--state-dir" && i + 1 < args.Length) {
                    stateDir = args[++i];
                } else if (a == "--id" && i + 1 < args.Length) {
                    noticeId = args[++i];
                } else if ((a == "--idempotency-key" || a == "--idem") && i + 1 < args.Length) {
                    idem = args[++i];
                } else if (a == "--wait" && i + 1 < args.Length) {
                    waitSeconds = ParseDouble(args[++i], "--wait", 0, 30, textMode);
                } else if (IsHelpFlag(a)) {
                    PrintUsage();
                    return ExitDelivered;
                } else {
                    throw new CliArgException("status 子命令不识别的参数：" + a, textMode);
                }
            }
            if (string.IsNullOrWhiteSpace(noticeId) && string.IsNullOrWhiteSpace(idem)) {
                throw new CliArgException("status 需要提供 --id 或 --idempotency-key。", textMode);
            }
            var req = new Dictionary<string, object> { { "op", "status" } };
            if (!string.IsNullOrWhiteSpace(noticeId)) req["noticeId"] = noticeId.Trim();
            if (!string.IsNullOrWhiteSpace(idem)) req["idempotencyKey"] = idem.Trim();
            if (waitSeconds.HasValue) req["waitSeconds"] = waitSeconds.Value;
            int readTimeoutMs = (int)((waitSeconds ?? 0) * 1000) + 6000;
            return InvokePipe(stateDir, req, textMode, readTimeoutMs);
        }

        static int RunSend(string[] args) {
            bool textMode = false;
            bool stdinJson = false;
            string stateDir = null;
            var req = new Dictionary<string, object>();

            for (int i = 0; i < args.Length; i++) {
                string a = args[i];
                if (a == "--text") {
                    textMode = true;
                } else if (a == "--stdin-json") {
                    stdinJson = true;
                } else if (a == "--no-wait") {
                    req["waitSeconds"] = 0.0;
                } else if (IsHelpFlag(a)) {
                    PrintUsage();
                    return ExitDelivered;
                } else if (a == "--state-dir") {
                    stateDir = NextValue(args, ref i, a, textMode);
                } else if (a == "--event" || a == "-e") {
                    req["event"] = NextValue(args, ref i, a, textMode).Trim().ToLowerInvariant();
                } else if (a == "--title" || a == "-t") {
                    req["title"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--body" || a == "-b") {
                    req["body"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--session-ref") {
                    req["sessionRef"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--task-id") {
                    req["taskId"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--stage") {
                    req["stage"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--progress") {
                    req["progress"] = ParseInt(NextValue(args, ref i, a, textMode), "--progress", 0, 100, textMode);
                } else if (a == "--idempotency-key" || a == "--idem") {
                    req["idempotencyKey"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--ttl") {
                    req["ttlSeconds"] = ParseInt(NextValue(args, ref i, a, textMode), "--ttl", 30, 86400, textMode);
                } else if (a == "--source") {
                    req["source"] = NextValue(args, ref i, a, textMode);
                } else if (a == "--wait") {
                    req["waitSeconds"] = ParseDouble(NextValue(args, ref i, a, textMode), "--wait", 0, 30, textMode);
                } else {
                    throw new CliArgException("send 子命令不识别的参数：" + a, textMode);
                }
            }

            if (stdinJson) {
                var fromStdin = ReadStdinJson(textMode);
                foreach (var kv in fromStdin) {
                    if (!req.ContainsKey(kv.Key)) {
                        req[kv.Key] = kv.Value;
                    }
                }
            }

            req["op"] = "publish";
            if (!req.ContainsKey("event") || !(req["event"] is string) || string.IsNullOrWhiteSpace((string)req["event"])) {
                throw new CliArgException("缺少必填参数 --event（start | progress | ask | done | fail）。", textMode);
            }
            if (!req.ContainsKey("title") || !(req["title"] is string) || string.IsNullOrWhiteSpace((string)req["title"])) {
                throw new CliArgException("缺少必填参数 --title。", textMode);
            }

            double waitVal = 12.0;
            if (req.ContainsKey("waitSeconds")) {
                try { waitVal = Convert.ToDouble(req["waitSeconds"]); }
                catch (Exception) { throw new CliArgException("--wait 参数无效。", textMode); }
            }
            int readTimeoutMs = Math.Max(6000, (int)(waitVal * 1000) + 8000);
            return InvokePipe(stateDir, req, textMode, readTimeoutMs);
        }

        static Dictionary<string, object> ReadStdinJson(bool textMode) {
            using (var ms = new MemoryStream()) {
                var stream = Console.OpenStandardInput();
                byte[] buf = new byte[2048];
                int n;
                while ((n = stream.Read(buf, 0, buf.Length)) > 0) {
                    if (ms.Length + n > MaxPayloadBytes) {
                        throw new CliArgException("标准输入 JSON 超出最大长度（8192 字节）。", textMode);
                    }
                    ms.Write(buf, 0, n);
                }
                string raw = Encoding.UTF8.GetString(ms.ToArray()).Trim();
                if (raw.Length > 0 && raw[0] == '\uFEFF') raw = raw.Substring(1);
                if (string.IsNullOrWhiteSpace(raw)) {
                    throw new CliArgException("--stdin-json 未读取到有效 JSON 内容。", textMode);
                }
                try {
                    var parsed = Json.Deserialize<Dictionary<string, object>>(raw);
                    if (parsed == null) throw new CliArgException("标准输入必须是 JSON 对象。", textMode);
                    return parsed;
                } catch (CliArgException) {
                    throw;
                } catch (Exception) {
                    throw new CliArgException("标准输入不是合法的 UTF-8 JSON 对象。", textMode);
                }
            }
        }

        static string NextValue(string[] args, ref int index, string flag, bool textMode) {
            if (index + 1 >= args.Length) {
                throw new CliArgException("参数 " + flag + " 缺少值。", textMode);
            }
            return args[++index];
        }

        static int ParseInt(string raw, string flag, int min, int max, bool textMode) {
            int val;
            if (!int.TryParse(raw, out val) || val < min || val > max) {
                throw new CliArgException("参数 " + flag + " 必须是 " + min + "–" + max + " 之间的整数。", textMode);
            }
            return val;
        }

        static double ParseDouble(string raw, string flag, double min, double max, bool textMode) {
            double val;
            if (!double.TryParse(raw, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out val)
                || double.IsNaN(val) || val < min || val > max) {
                throw new CliArgException("参数 " + flag + " 必须是 " + min + "–" + max + " 之间的数字。", textMode);
            }
            return val;
        }

        static string DefaultStateDir() {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "FoldDesk", "Direct");
        }

        static string NormalizeDirKey(string folder) {
            string full = Path.GetFullPath(folder).Replace('/', '\\');
            return full.TrimEnd('\\').ToLowerInvariant();
        }

        static string ComputePipeName(string customStateDir) {
            string sid;
            using (var identity = WindowsIdentity.GetCurrent()) {
                if (identity == null || identity.User == null) {
                    throw new InvalidOperationException("无法获取当前 Windows 登录用户 SID。");
                }
                sid = identity.User.Value;
            }
            string baseName = "FoldDesk.HarnessNotice." + sid;
            string target = string.IsNullOrWhiteSpace(customStateDir) ? DefaultStateDir() : customStateDir;
            string targetNorm = NormalizeDirKey(target);
            string defaultNorm = NormalizeDirKey(DefaultStateDir());
            if (string.Equals(targetNorm, defaultNorm, StringComparison.Ordinal)) {
                return baseName;
            }
            using (var sha = SHA256.Create()) {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(targetNorm));
                var hex = new StringBuilder(16);
                for (int i = 0; i < 8; i++) hex.Append(hash[i].ToString("x2"));
                return baseName + "." + hex.ToString();
            }
        }

        static int InvokePipe(string stateDir, Dictionary<string, object> req, bool textMode, int readTimeoutMs) {
            string jsonLine = Json.Serialize(req) + "\n";
            byte[] payload = Encoding.UTF8.GetBytes(jsonLine);
            if (payload.Length > MaxPayloadBytes) {
                return EmitLocalError("invalid_argument", "请求序列化后超出 8192 字节限制，请缩短正文或字段长度。", textMode);
            }

            string pipeName = ComputePipeName(stateDir);
            string fullPipePath = @"\\.\pipe\" + pipeName;

            DateTime connectDeadline = DateTime.UtcNow.AddMilliseconds(3000);
            int notFoundRetries = 0;

            while (true) {
                try {
                    using (var client = new NamedPipeClientStream(
                        ".", pipeName, PipeDirection.InOut, PipeOptions.None,
                        TokenImpersonationLevel.Identification)) {

                        int remaining = Math.Max(50, (int)(connectDeadline - DateTime.UtcNow).TotalMilliseconds);
                        if (!WaitNamedPipe(fullPipePath, Math.Min(remaining, 400))) {
                            int err = Marshal.GetLastWin32Error();
                            if (err == ErrorAccessDenied) {
                                return EmitLocalError("auth_error", "无权访问本机 Fold Desk 通知管道（必须与 Fold Desk 属于同一 Windows 登录用户）。", textMode);
                            }
                            if (err == ErrorFileNotFound) {
                                if (++notFoundRetries >= 2 || DateTime.UtcNow >= connectDeadline) {
                                    return EmitLocalError("host_unavailable", "未连接到本机 Fold Desk 通知服务（Fold Desk 可能未启动、已暂停，或未运行在同一登录用户会话中）。", textMode);
                                }
                                Thread.Sleep(120);
                                continue;
                            }
                            if ((err == ErrorPipeBusy || err == ErrorSemTimeout) && DateTime.UtcNow < connectDeadline) {
                                Thread.Sleep(40);
                                continue;
                            }
                            return EmitLocalError("host_unavailable", "本机 Fold Desk 通知服务正忙或暂不可达（错误码 " + err + "）。", textMode);
                        }

                        client.Connect(Math.Min(remaining, 1500));
                        client.Write(payload, 0, payload.Length);
                        client.Flush();

                        string responseLine = ReadLineWithTimeout(client, readTimeoutMs);
                        if (string.IsNullOrWhiteSpace(responseLine)) {
                            return EmitLocalError("ipc_error", "本机 Fold Desk 通知服务未返回有效响应。", textMode);
                        }
                        var reply = Json.Deserialize<Dictionary<string, object>>(responseLine);
                        if (reply == null) {
                            return EmitLocalError("ipc_error", "本机通知响应格式无效。", textMode);
                        }
                        return EmitReply(reply, textMode);
                    }
                } catch (UnauthorizedAccessException) {
                    return EmitLocalError("auth_error", "无权访问本机 Fold Desk 通知管道（仅允许当前登录的同一 Windows 用户）。", textMode);
                } catch (TimeoutException) {
                    if (DateTime.UtcNow < connectDeadline) {
                        Thread.Sleep(50);
                        continue;
                    }
                    return EmitLocalError("host_unavailable", "连接本机 Fold Desk 通知服务超时。", textMode);
                } catch (IOException exc) {
                    if (DateTime.UtcNow < connectDeadline && notFoundRetries < 2) {
                        notFoundRetries++;
                        Thread.Sleep(60);
                        continue;
                    }
                    return EmitLocalError("ipc_error", "本机通知管道读写失败：" + exc.Message, textMode);
                }
            }
        }

        static string ReadLineWithTimeout(Stream stream, int timeoutMs) {
            var task = System.Threading.Tasks.Task.Run(() => {
                using (var ms = new MemoryStream()) {
                    byte[] one = new byte[1];
                    while (ms.Length < 32768) {
                        int r = stream.Read(one, 0, 1);
                        if (r <= 0) break;
                        if (one[0] == (byte)'\n') break;
                        ms.WriteByte(one[0]);
                    }
                    return Encoding.UTF8.GetString(ms.ToArray());
                }
            });
            if (!task.Wait(timeoutMs)) {
                return null;
            }
            return task.Result;
        }

        static string GetStr(Dictionary<string, object> dict, string key) {
            object v;
            return dict.TryGetValue(key, out v) && v is string ? (string)v : "";
        }

        static bool GetBool(Dictionary<string, object> dict, string key) {
            object v;
            return dict.TryGetValue(key, out v) && v is bool && (bool)v;
        }

        static int MapExitCode(string status) {
            switch (status) {
                case "delivered":
                case "ready":
                    return ExitDelivered;
                case "queued":
                    return ExitQueued;
                case "filtered":
                    return ExitFiltered;
                case "expired":
                    return ExitExpired;
                case "invalid_argument":
                case "idempotency_conflict":
                case "not_found":
                    return ExitInvalid;
                case "host_unavailable":
                    return ExitHostUnavailable;
                case "unpaired":
                    return ExitUnpaired;
                case "queue_full":
                    return ExitQueueFull;
                case "rate_limited":
                    return ExitRateLimited;
                case "auth_error":
                case "ipc_error":
                    return ExitIpcError;
                default:
                    return ExitIpcError;
            }
        }

        static int EmitReply(Dictionary<string, object> reply, bool textMode) {
            string status = GetStr(reply, "status");
            int code = MapExitCode(status);
            reply["exitCode"] = code;
            if (textMode) {
                string nid = GetStr(reply, "noticeId");
                string msg = GetStr(reply, "message");
                bool dedup = GetBool(reply, "deduplicated");
                string tag = "[" + status + (dedup ? ",dedup" : "") + "]";
                Console.WriteLine(string.IsNullOrEmpty(nid) ? (tag + " " + msg) : (tag + " " + nid + " · " + msg));
            } else {
                Console.WriteLine(Json.Serialize(reply));
            }
            return code;
        }

        static int EmitLocalError(string status, string message, bool textMode) {
            var reply = new Dictionary<string, object> {
                { "ok", false },
                { "status", status },
                { "queued", false },
                { "phoneConfirmed", false },
                { "deduplicated", false },
                { "message", message }
            };
            return EmitReply(reply, textMode);
        }
    }
}
