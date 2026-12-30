using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Diagnostics;

// An opt-in single-user setting. Capture only, one Windows package, no audio recording here.
internal sealed class RemoteInput : IDisposable {
    internal const string OptIn="codex-input.enabled";
    internal const string Undo="codex-input.restore";
    readonly string folder;
    readonly string cable;
    readonly string journal;
    readonly Mutex mutex;
    readonly bool owns;
    readonly Func<Process[]> targets;
    InputPolicy policy;
    bool touched;
    bool attempted;
    bool restored;
    int lastTry;
    internal static string DefaultFolder {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"FoldDesk","Desktop");}}
    static Process[] Clients(){
        var path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"WindowsApps")+@"\OpenAI.Codex_";
        int sid=Process.GetCurrentProcess().SessionId;
        return Process.GetProcessesByName("ChatGPT").Where(p=>{
            try{
                if(p.SessionId!=sid)return false;
                string name=p.MainModule.FileName;
                return name.StartsWith(path,StringComparison.OrdinalIgnoreCase)
                    && name.EndsWith(@"__2p2nqsd0c76g0\app\ChatGPT.exe",StringComparison.OrdinalIgnoreCase)
                    && name.Substring(path.Length).Split('\\').Length==3;
            }catch{return false;}
        }).ToArray();
    }
    internal RemoteInput(string endpoint):this(endpoint,DefaultFolder,Clients,"Local\\FoldDesk.CodexMic.19"){}
    internal RemoteInput(string endpoint,string path,Func<Process[]> procs,string key){
        folder=path;
        cable=InputPolicy.FullId(endpoint);
        targets=procs;
        journal=Path.Combine(folder,Undo);
        mutex=new Mutex(false,key);
        try{owns=mutex.WaitOne(0);}catch(AbandonedMutexException){owns=true;}
        if(!owns)return;
        try{
            if(!Directory.Exists(folder)||(File.GetAttributes(folder)&FileAttributes.ReparsePoint)!=0)return;
            policy=new InputPolicy();
            restored=Restore();
        }catch{}
    }
    internal static bool Enabled(string path){
        try{
            var fi=new FileInfo(Path.Combine(path,OptIn));
            return fi.Exists && fi.Length<64 && (fi.Attributes&FileAttributes.ReparsePoint)==0 && File.ReadAllText(fi.FullName)=="Fold Desk / Codex / voice-only / 1";
        }catch{return false;}
    }
    bool IsCable(string value){return String.Equals(cable,value,StringComparison.OrdinalIgnoreCase);}
    bool Restore(){
        if(!File.Exists(journal))return true;
        var fi=new FileInfo(journal);
        if(fi.Length!=1 || (fi.Attributes&FileAttributes.ReparsePoint)!=0 || File.ReadAllText(journal)!="1")return false;
        foreach(var p in targets()){
            try{
                int pid=p.Id;
                var start=p.StartTime;
                for(int r=0;r<3;r++){
                    // A user's in-session manual route wins.
                    if(IsCable(policy.Read(pid,r))){
                        if(p.HasExited || p.StartTime!=start)return false;
                        policy.Set(pid,r,"");
                        if(IsCable(policy.Read(pid,r)))return false;
                    }
                }
                if(p.HasExited)continue;
                File.Delete(journal);return true;
            }catch{}finally{p.Dispose();}
        }
        return false;
    }
    internal void Tick(Func<bool> busy){
        if(!owns || policy==null || attempted)return;
        if(lastTry!=0 && unchecked(Environment.TickCount-lastTry)<1800)return;
        lastTry=Environment.TickCount;
        try{
            if(!restored && !(restored=Restore()))return;
            if(!Enabled(folder)){attempted=true;return;}
            var processes=targets();
            try{
                Process candidate=null;
                foreach(var p in processes){
                    try{
                        if(Enumerable.Range(0,3).Any(role=>policy.Read(p.Id,role)!="")){attempted=true;return;}
                        if(candidate==null)candidate=p;
                    }catch{}
                }
                if(candidate==null)return;
                if(busy())return; // A transient capture during startup does not consume this attempt.
                int pid=candidate.Id;
                if(candidate.HasExited)return;
                attempted=true;
                using(var file=new FileStream(journal,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    file.WriteByte(49);file.Flush(true);
                }
                touched=true;
                for(int r=0;r<3;r++){
                    if(candidate.HasExited || policy.Read(pid,r)!="")throw new IOException();
                    policy.Set(pid,r,cable);
                    if(!IsCable(policy.Read(pid,r)))throw new IOException();
                }
            }finally{foreach(var p in processes)p.Dispose();}
        }catch{if(touched)try{if(Restore())touched=false;}catch{}}
    }
    public void Dispose(){
        try{if(owns && touched && policy!=null)Restore();}catch{}
        finally{
            if(policy!=null)policy.Dispose();
            if(owns)mutex.ReleaseMutex();
            mutex.Dispose();
        }
    }
}
