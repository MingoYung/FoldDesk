// Run ONLY with tray_process33.py. One temporary tray holds the real memory
// section while multiple disposable loopback workers use the same test pairing.
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using FoldDesk;

static class FixtureTray {
    static int Main(string[] args) {
        if(args.Length!=4 || !Directory.Exists(args[1]) ||
           !Path.GetFileName(args[1]).StartsWith("fd-tray-test-") ||
           !Path.GetFullPath(args[1]).StartsWith(Path.GetTempPath(),StringComparison.OrdinalIgnoreCase))return 2;
        var port=int.Parse(args[2],CultureInfo.InvariantCulture);
        if(port<1024||port>65535)return 3;
        var path=Path.GetFullPath(args[0]);
        var prefix="";
        if(Path.GetFileName(path)=="python.exe")prefix="-B \""+Path.GetFullPath(args[3])+"\" ";
        else if(Path.GetFileName(path)!="FoldDeskHost.exe")return 4;
        string command;
        using(var mem=new NoticeBuffer()){
            while((command=Console.ReadLine())=="start"){
                var start=new ProcessStartInfo(path,prefix+"--desktop --listen 127.0.0.1 --port "+port+
                    " --state-dir \""+args[1]+"\"") {
                    CreateNoWindow=true,UseShellExecute=false,WorkingDirectory=args[1],
                    RedirectStandardOutput=true,RedirectStandardInput=true,RedirectStandardError=true
                };
                mem.Configure(start);
                bool abrupt=false;
                using(var child=new Process {StartInfo=start}) {
                    child.OutputDataReceived+=(s,e)=>{if(e.Data!=null&&e.Data.StartsWith("{"))Console.WriteLine(e.Data);};
                    child.ErrorDataReceived+=(s,e)=>{};
                    using(var group=new HostJob()){
                        child.Start();group.Add(child);
                        child.BeginOutputReadLine();child.BeginErrorReadLine();
                        while(true){
                            var line=Console.ReadLine();
                            if(line==null||line=="drop-fixture"){abrupt=true;break;}
                            if(line=="stop"){
                                child.StandardInput.WriteLine("quit");
                                child.StandardInput.Close();
                                if(!child.WaitForExit(13000))return 5;
                                break;
                            }
                            if(line!="qr"&&line!="revoke"&&line!="pause"&&line!="resume")return 6;
                            child.StandardInput.WriteLine(line);
                        }
                    } // Closing this fixture-owned job simulates an abrupt exit.
                    if(!child.WaitForExit(9000))return 7;
                    child.WaitForExit();
                    mem.Next(abrupt?"worker_exit":"address_changed",abrupt?(int?)child.ExitCode:null);
                    Console.WriteLine("{\"kind\":\"closed\"}");
                }
            }
        }
        return 0;
    }
}
