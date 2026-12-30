using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;
using FoldDesk;

class EventChecks {
    static List<string[]> sent=new List<string[]>();
    static string dir;
    static void Check(bool ok) {if(!ok)throw new Exception("Hook event mismatch at "+sent.Count);}
    static string Val(int i,string name) {return sent[i][Array.IndexOf(sent[i],name)+1];}
    static void Hook(string ev,bool ag=false,string reason="",string tool=""){
        var map=new Dictionary<string,object>();
        map[ag?"conversationId":"session_id"]="private-name";
        map[ag?"hookEventName":"hook_event_name"]=ev;
        map["terminationReason"]=reason;
        map[ag?"toolName":"tool_name"]=tool;
        map["lastUserInput"]="private-question";
        map["tool_input"]=new Dictionary<string,string>{{"name","private-command"}};
        map["transcript_path"]="private-path";
        Console.SetIn(new StringReader(new JavaScriptSerializer().Serialize(map)));
        var orig=Console.Out;
        var output=new StringWriter();
        Console.SetOut(output);
        int code=AutoEvents.Run(new []{ag?"antigravity":"codex"},items=>{sent.Add(items);return 10;},dir);
        Console.SetOut(orig);
        Check(code==0 && output.ToString().Trim()=="{}");
    }
    static void Main(string[] args) {
        dir=args[0];
        Hook("UserPromptSubmit"); Hook("PostToolUse");Check(sent.Count==1);
        foreach(string path in Directory.GetFiles(dir,"*.state")){
            var parts=File.ReadAllText(path).Split('|');parts[0]=(long.Parse(parts[0])-95).ToString();
            File.WriteAllText(path,String.Join("|",parts));
        }
        Hook("PostToolUse");Hook("PostToolUse");Check(sent.Count==2 && Val(1,"--event")=="progress");
        Hook("PermissionRequest");Hook("PermissionRequest");Check(sent.Count==3);
        Hook("Stop");Hook("Stop");Check(sent.Count==4 && Val(3,"--event")=="done" && Val(3,"--task-id")==Val(0,"--task-id"));
        Hook("UserPromptSubmit");Check(sent.Count==5 && Val(4,"--task-id")!=Val(0,"--task-id"));
        Hook("PreInvocation",true);Hook("PreInvocation",true);Hook("Stop",true,"ERROR");
        Check(sent.Count==7 && Val(6,"--source")=="Antigravity" && Val(6,"--event")=="fail");
        Check(Val(6,"--task-id")==Val(5,"--task-id") && Val(6,"--task-id")!=Val(4,"--task-id"));
        Hook("PreInvocation",true);Hook("Stop",true,"NO_TOOL_CALL");
        Check(sent.Count==9 && Val(8,"--event")=="done");
        Hook("Unknown",true);Check(sent.Count==9);
        Hook("PreInvocation",true);Hook("Stop",true,"USER_CANCELED");
        Check(sent.Count==11 && Val(10,"--event")=="fail" && Val(10,"--stage")=="本轮已取消");
        Check(Val(2,"--event")=="ask");
        Hook("PreToolUse",false,"","other_tool");Check(sent.Count==11);
        Hook("PreToolUse",true,"","ask_question");Check(sent.Count==12 && Val(11,"--event")=="ask");
        Hook("PreToolUse",false,"","request_user_input_async");
        Check(sent.Count==13 && Val(12,"--event")=="ask");
        Check(Val(0,"--session-ref").StartsWith("short-") && Val(0,"--session-ref")==Val(4,"--session-ref"));
        Check(Val(5,"--session-ref")==Val(10,"--session-ref") && Val(5,"--session-ref")!=Val(0,"--session-ref"));
        Check(!sent.SelectMany(x=>x).Any(x=>x.Contains("private-")));
        Check(!Directory.GetFiles(dir).Any(f=>File.ReadAllText(f).Contains("private-")));
        Console.WriteLine("PASS Codex & Antigravity, two turns, same task, throttling, wait, fail, no sensitive text, no hook control output");
    }
}
