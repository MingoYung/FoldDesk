using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;

namespace FoldDesk {
    internal sealed class MediaHost : IDisposable {
        readonly Process process;
        HostJob job;
        internal event Action<Dictionary<string,object>> Message;
        internal event Action Exited;
        internal bool Alive {get { try {return !process.HasExited;} catch(InvalidOperationException){return false;} }}
        internal int? ExitCode {
            get {
                try {return process.ExitCode;}
                catch(InvalidOperationException){return null;}
                catch(System.ComponentModel.Win32Exception){return null;}
            }
        }
        static string Arg(string value) {
            // All values are a canonical address, port, or validated HTTPS origin.
            if (value.IndexOfAny(new[]{'"','\\','\r','\n','\0'})>=0) throw new ArgumentException("无效的连接地址。");
            return "\"" + value + "\"";
        }
        internal MediaHost(string address, Preferences prefs, NoticeBuffer notices) {
            var folder = AppDomain.CurrentDomain.BaseDirectory;
            var start = new ProcessStartInfo {
                FileName=Path.Combine(folder,"FoldDeskHost.exe"), WorkingDirectory=folder,
                Arguments="--desktop --listen "+Arg(address)+(prefs.Paused?" --paused":"")+
                    (prefs.Discovery?" --discovery":"")+
                    (String.IsNullOrEmpty(prefs.Wan)?"":" --wan "+Arg(prefs.Wan)),
                UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true,
                RedirectStandardError=true, RedirectStandardInput=true, StandardOutputEncoding=Encoding.UTF8,
                StandardErrorEncoding=Encoding.UTF8
            };
            notices.Configure(start);
            process = new Process{StartInfo=start,EnableRaisingEvents=true};
            process.OutputDataReceived += (s,e) => {
                if(String.IsNullOrEmpty(e.Data) || e.Data.Length>8192 || e.Data[0]!='{') return;
                try {
                    var obj=new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<Dictionary<string,object>>(e.Data);
                    var listener=Message; if(listener!=null && obj!=null) listener(obj);
                } catch(ArgumentException) {} catch(InvalidOperationException) {}
            };
            // The private pipe includes short-lived invitations. Never write it into logs.
            process.ErrorDataReceived += (s,e) => {};
            process.Exited += (s,e) => {var handler=Exited; if(handler!=null) handler();};
        }
        internal void Start() {
            job=new HostJob();
            try {
                process.Start();
                job.Add(process);
                process.BeginOutputReadLine(); process.BeginErrorReadLine();
            } catch {
                if(Alive) { try {process.StandardInput.Close(); process.Kill();} catch(InvalidOperationException) {} }
                Dispose();
                throw;
            }
        }
        internal bool Send(string command) {
            if(!Alive) return false;
            try { process.StandardInput.WriteLine(command); process.StandardInput.Flush(); return true; }
            catch(IOException){return false;} catch(InvalidOperationException){return false;}
        }
        internal async Task Stop() {
            if(Alive) {
                Send("quit");
                try {process.StandardInput.Close();} catch(IOException){}
                await Task.Run(()=>process.WaitForExit(7000));
            }
            Dispose();
        }
        public void Dispose() {
            if(job!=null){job.Dispose();job=null;}
            process.Dispose();
        }
    }
}
