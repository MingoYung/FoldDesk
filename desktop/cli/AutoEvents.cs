using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace FoldDesk {
    // Never use conversation text, tool arguments, output, cwd or paths in notifications.
    internal static class AutoEvents {
        static string Read(Dictionary<string,object> data,string key) {
            object value;
            return data.TryGetValue(key,out value) ? (value as string ?? "") : "";
        }
        static string Hash(string input) {
            using(var sha=SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(input)),0,12).Replace("-","");
        }
        static string Input() {
            var buf=new char[4096]; int n;
            var sb=new StringBuilder();
            while((n=Console.In.Read(buf,0,buf.Length))>0) {
                if(sb.Length+n>4194304)return "";
                sb.Append(buf,0,n);
            }
            return sb.ToString();
        }
        // The caller supplies a lifecycle event on stdin. Always allow normal execution.
        internal static int Run(string[] args, Func<string[],int> publish, string testDirectory=null) {
            var stdout=Console.Out;
            try {
                Console.SetOut(TextWriter.Null);
                if(args.Length!=1 || (args[0]!="codex" && args[0]!="antigravity"))return 0;
                var parser=new JavaScriptSerializer { MaxJsonLength=4194304, RecursionLimit=64 };
                var msg=parser.Deserialize<Dictionary<string,object>>(Input());
                if(msg==null)return 0;
                bool codex=args[0]=="codex";
                string source=codex?"Codex":"Antigravity";
                string ev=Read(msg,codex?"hook_event_name":"hookEventName");
                string sid=Read(msg,codex?"session_id":"conversationId");
                string root=Read(msg,"rootConversationId");
                if(sid.Length<1||sid.Length>256||(!codex&&root!=""&&root!=sid))return 0;
                if(codex && Read(msg,"agent_id")!="" && Read(msg,"agent_id")!=sid)return 0;
                bool stop=ev=="Stop";
                bool prompt=codex&&ev=="UserPromptSubmit";
                string tool=Read(msg,codex?"tool_name":"toolName");
                if(tool=="") tool=Read(msg,"tool_name");
                bool question=ev=="PreToolUse" && (codex?
                    (tool=="request_user_input" || tool=="request_user_input_async" ||
                     tool=="functions.request_user_input_async" || tool=="mcp__message_user__request_user_input_async"):
                    tool=="ask_question");
                bool attention=question || (codex&&ev=="PermissionRequest");
                if(!stop&&!prompt&&!attention&&ev!=(codex?"PostToolUse":"PreInvocation"))return 0;
                string reason=codex?"":Read(msg,"terminationReason");
                string dir=testDirectory ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "FoldDesk","HookStatus");
                string id=Hash(source+"|"+sid);
                string turn=Read(msg,"turn_id");
                Directory.CreateDirectory(dir);
                using(var state=new FileStream(Path.Combine(dir,id+".state"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)) {
                    if(state.Length>512)return 0;
                    byte[] buf=new byte[(int)state.Length];
                    if(state.Read(buf,0,buf.Length)!=buf.Length)return 0;
                    string[] prev=Encoding.ASCII.GetString(buf).Split('|');
                    long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds(), last=0;
                    bool known=prev.Length==4 && Int64.TryParse(prev[0],out last) && now>=last && now-last<86400;
                    bool ended=known&&(prev[1]=="done"||prev[1]=="fail");
                    string mark=turn.Length>0?Hash(turn):"";
                    bool different=known && mark!="" && prev[3]!="" && prev[3]!=mark;
                    if(known&&stop&&ended&&!different)return 0;
                    if(known&&!stop&&!prompt&&!attention&&!different&&codex&&ended)return 0;
                    if(prompt&&known&&mark!=""&&prev[3]==mark)return 0;
                    bool start=!known||different||ended||prompt;
                    if(!stop&&!start&&now-last<(attention?15:90)&&(!attention||prev[1]=="wait"))return 0;
                    bool failed=stop && (reason=="ERROR" || reason=="USER_CANCELED" || reason.StartsWith("MAX_",StringComparison.Ordinal));
                    string kind=stop?(failed?"fail":"done"):attention?"wait":start?"start":"progress";
                    string task=start?"fd-"+Guid.NewGuid().ToString("N"):prev[2];
                    if(!System.Text.RegularExpressions.Regex.IsMatch(task,"^fd-[a-f0-9]{32}$"))return 0;
                    if(!start&&mark=="")mark=prev[3];
                    string status=reason=="USER_CANCELED"?"本轮已取消":failed?"本轮异常结束":
                        stop?"本轮已结束":question?"有问题需要回复":attention?"正在等待你确认":start?"开始处理":"仍在处理";
                    // Only the local pipe receives a reference. Titles come from metadata, never the hook's transcript.
                    Guid thread;
                    string reference=Guid.TryParseExact(sid,"D",out thread)?thread.ToString("D"):"short-"+id.Substring(0,8);
                    string[] cli=new string[]{"--event",attention?"ask":kind,"--no-wait","--source",source,
                        "--session-ref",reference,
                        "--task-id",task,"--title",source+" · "+status,"--stage",status,
                        "--body",attention?"请回到电脑查看请求。":stop?"请在电脑上查看本轮结果。":"任务状态有变化时会继续通知。",
                        "--ttl",stop?"1800":attention?"900":"180","--idempotency-key",task+":"+kind+":"+now};
                    int rc=publish(cli);
                    if(rc==0||rc==10||rc==12) {
                        byte[] saved=Encoding.ASCII.GetBytes(now+"|"+kind+"|"+task+"|"+mark);
                        state.Position=0;state.SetLength(0);state.Write(saved,0,saved.Length);
                    }
                }
            } catch(Exception) {
                // Host unavailable, readonly disk or malformed input must not block a harness.
            } finally {
                Console.SetOut(stdout);
                Console.WriteLine("{}");
            }
            return 0;
        }
    }
}
