using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using QRCoder;

[assembly:System.Reflection.AssemblyTitle("Fold Desk")]
[assembly:System.Reflection.AssemblyProduct("Fold Desk")]
[assembly:System.Reflection.AssemblyDescription("Fold Desk 个人远程桌面")]
[assembly:System.Reflection.AssemblyVersion("0.6.34.0")]
[assembly:System.Reflection.AssemblyFileVersion("0.6.34.0")]

namespace FoldDesk {
    internal static class Program {
        [STAThread] static void Main(string[] args) {
            if(args.Length==1 && args[0]=="--chat-input"){
                Environment.ExitCode=ChatInput.Run();
                return;
            }
            if(args.Length==1 && args[0]=="--send-to-phone"){
                try { SendWindow.Pick(); } catch { Environment.ExitCode=1; }
                return;
            }
            string mode=args.Length==1 && (args[0]=="--tray" || args[0]=="--exit") ? args[0] : "";
            try {
                string id;
                using(var who=WindowsIdentity.GetCurrent()) id=@"Local\FoldDesk.Desktop."+who.User.Value;
                if(mode=="--exit"){
                    // A quiet MSI shutdown only signals this Windows user's existing instance.
                    // It does not start the UI or require a new interactive logon token.
                    try {
                        using(var signal=EventWaitHandle.OpenExisting(id+".exit")) signal.Set();
                        using(var active=Mutex.OpenExisting(id)){
                            try { if(active.WaitOne(12000)) active.ReleaseMutex(); }
                            catch(AbandonedMutexException){active.ReleaseMutex();}
                        }
                    }
                    catch(WaitHandleCannotBeOpenedException) {}
                    return;
                }
                if(SessionSecurity.HandOffIfElevated(mode)) return;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                bool owner;
                using(var single=new Mutex(true,id,out owner)) {
                    if(!owner) {
                        if(mode!="--tray") {
                            for(int i=0;i<12;i++) {
                                try {using(var signal=EventWaitHandle.OpenExisting(id+".show")) signal.Set(); break;}
                                catch(WaitHandleCannotBeOpenedException){Thread.Sleep(60);}
                            }
                        }
                        return;
                    }
                    using(var show=new EventWaitHandle(false,EventResetMode.AutoReset,id+".show"))
                    using(var exit=new EventWaitHandle(false,EventResetMode.AutoReset,id+".exit"))
                    using(var app=new DesktopWindow()) {
                        app.Attach(show,exit);
                        RemoveOldShortcut();
                        if(mode!="--tray") app.OpenWindow();
                        Application.Run();
                    }
                    single.ReleaseMutex();
                }
            } catch(Exception exc) {
                Environment.ExitCode=1;
                if(mode=="") MessageBox.Show("无法打开 Fold Desk。\r\n"+exc.Message,"Fold Desk",MessageBoxButtons.OK,MessageBoxIcon.Error);
            }
        }
        static void RemoveOldShortcut() {
            string file=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"FoldDesk Host.lnk");
            if(!File.Exists(file)) return;
            try {
                dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
                dynamic link=shell.CreateShortcut(file);
                var old=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"FoldDeskHost.exe");
                if(String.Equals((string)link.TargetPath,old,StringComparison.OrdinalIgnoreCase) && String.IsNullOrEmpty((string)link.Arguments))
                    File.Delete(file);
            } catch(UnauthorizedAccessException) {} catch(System.Runtime.InteropServices.COMException) {} catch(IOException) {}
        }
    }

    internal sealed class DesktopWindow : ChromeWindow {
        const string Page="https://desk.fold.invalid/index.html";
        readonly Icon appIcon, trayIcon;
        readonly NotifyIcon tray;
        readonly ToolStripMenuItem pauseMenu;
        readonly System.Windows.Forms.Timer timer;
        Preferences prefs;
        List<InterfaceChoice> interfaces=new List<InterfaceChoice>();
        MediaHost media;
        readonly NoticeBuffer notices=new NoticeBuffer();
        string fileStage="";
        string address="", status="starting", error="", deviceName="", lan="", companionLan="", advertisedWan="", discoveryStatus="off";
        long standbyUntil;
        bool microphone, paired, standby, reading, readerAllowed, busy, exiting, initializing, loaded, wantsQr, wantsRouteQr;
        string qrImage="", invitePin="", inviteCode="", inviteMode="";
        long expiresAt;
        DateTime nextRetry, nextNetwork;
        WebView2 view;
        RegisteredWaitHandle onShow, onExit;

        static Icon ReadIcon(Size size) {
            using(var resource=typeof(DesktopWindow).Assembly.GetManifestResourceStream("FoldDesk.AppIcon"))
            using(var chosen=new Icon(resource,size))
                return (Icon)chosen.Clone();
        }
        internal DesktopWindow() {
            Text="Fold Desk"; ClientSize=new Size(940,635); MinimumSize=new Size(590,440);
            StartPosition=FormStartPosition.CenterScreen; AutoScaleMode=AutoScaleMode.Dpi;
            appIcon=ReadIcon(SystemInformation.IconSize);
            trayIcon=ReadIcon(SystemInformation.SmallIconSize);
            Icon=appIcon;
            try {prefs=Preferences.Load();} catch {prefs=new Preferences{Paused=true};error="本机设置无法读取。请核对连接设置，再恢复服务。";}
            var menu=new ContextMenuStrip();
            menu.Items.Add("打开 Fold Desk",null,(s,e)=>OpenWindow());
            var sendFile=menu.Items.Add("发送文件到手机…",null,(s,e)=>SendToPhone());
            menu.Opening+=(s,e)=>{sendFile.Enabled=CanSendFile();};
            pauseMenu=new ToolStripMenuItem("暂停连接",null,(s,e)=>TogglePause(!prefs.Paused));
            menu.Items.Add(pauseMenu); menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("接入任务提问提醒…",null,(s,e)=>Questions.Enable());
            menu.Items.Add("应用音量设置…",null,(s,e)=>{
                try{System.Diagnostics.Process.Start("ms-settings:apps-volume");}
                catch{MessageBox.Show("请从 Windows 声音设置打开音量合成器，选择应用的输入设备。","Fold Desk");}
            });
            menu.Items.Add("无屏显示…",null,(s,e)=>{
                try{
                    var display=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"FoldDeskDisplay.exe");
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(display,"--configure"){
                        UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=AppDomain.CurrentDomain.BaseDirectory});
                }catch{MessageBox.Show("未找到无屏组件，请重新安装 Fold Desk。","Fold Desk");}
            });
            menu.Items.Add("退出 Fold Desk",null,(s,e)=>Quit());
            tray=new NotifyIcon{Icon=trayIcon,Text="Fold Desk",ContextMenuStrip=menu,Visible=true};
            tray.DoubleClick+=(s,e)=>OpenWindow();
            // Native events continue to work when the window is hidden at sign-in.
            var unused=Handle;
            FormClosing+=(s,e)=>{
                if(e.CloseReason==CloseReason.UserClosing && !exiting) {
                    e.Cancel=true; ClearInvite(true); Hide();
                }
            };
            timer=new System.Windows.Forms.Timer{Interval=750};
            timer.Tick+=(s,e)=>Tick();
            timer.Start();
        }
        internal void Attach(WaitHandle show,WaitHandle exit) {
            onShow=ThreadPool.RegisterWaitForSingleObject(show,(s,x)=>Post(OpenWindow),null,-1,false);
            onExit=ThreadPool.RegisterWaitForSingleObject(exit,(s,x)=>Post(Quit),null,-1,false);
        }
        void Post(Action action) {
            if(!exiting && !IsDisposed && IsHandleCreated) {
                try {BeginInvoke((Action)(()=>{if(!exiting)action();}));} catch(InvalidOperationException){}
            }
        }
        internal void OpenWindow() {
            Show();
            if(WindowState==FormWindowState.Minimized) WindowState=FormWindowState.Normal;
            Activate(); InitView(); Push();
        }
        async void InitView() {
            if(initializing || view!=null) return;
            initializing=true;
            try {
                var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Preferences.Folder,"WebView"));
                if(exiting) return;
                view=new WebView2{Dock=DockStyle.Fill}; Controls.Add(view);
                await view.EnsureCoreWebView2Async(env);
                if(exiting) return;
                var core=view.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled=false; core.Settings.AreDevToolsEnabled=false;
                core.Settings.AreHostObjectsAllowed=false; core.Settings.AreBrowserAcceleratorKeysEnabled=false;
                core.Settings.AreDefaultScriptDialogsEnabled=false; core.Settings.IsStatusBarEnabled=false;
                core.Settings.IsWebMessageEnabled=true;
                core.SetVirtualHostNameToFolderMapping("desk.fold.invalid",Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"ui"),CoreWebView2HostResourceAccessKind.Deny);
                core.NavigationStarting+=(s,e)=>{ if(e.Uri!=Page)e.Cancel=true; };
                core.FrameNavigationStarting+=(s,e)=>{e.Cancel=true;};
                core.NewWindowRequested+=(s,e)=>{e.Handled=true;};
                core.DownloadStarting+=(s,e)=>{e.Cancel=true;};
                core.PermissionRequested+=(s,e)=>{e.State=CoreWebView2PermissionState.Deny;};
                core.WebMessageReceived+=(s,e)=>{
                    if(e.Source!=Page || !Visible || exiting) return;
                    try {
                        var data=e.WebMessageAsJson;
                        if(data.Length<=2048) HandleAction(Preferences.Json.Deserialize<Dictionary<string,object>>(data));
                    } catch(Exception err) {error=err is ArgumentException ? err.Message : "操作未能完成，请重新尝试。"; Push();}
                };
                core.NavigationCompleted+=(s,e)=>{loaded=e.IsSuccess;if(loaded) Push();};
                ConfigureChrome(core);
                core.Navigate(Page);
            } catch(Exception) {
                if(view!=null){view.Dispose();view=null;}
                if(!exiting) MessageBox.Show(this,"无法加载桌面界面。请通过 Fold Desk 安装程序修复 Microsoft Edge WebView2 运行时。","Fold Desk");
            } finally {initializing=false;}
        }
        static string Str(Dictionary<string,object> data,string key) {
            object v; return data!=null && data.TryGetValue(key,out v) && v is string ? (string)v:"";
        }
        static bool Flag(Dictionary<string,object> data,string key) {
            object v; return data!=null && data.TryGetValue(key,out v) && v is bool && (bool)v;
        }
        bool CanSendFile() {
            return !exiting && status=="connected" && !standby && paired && media!=null &&
                fileStage!="choosing" && fileStage!="confirming" && fileStage!="sending";
        }
        void SendToPhone(){
            if(!CanSendFile())return;
            fileStage=media.Send("send-file")?"choosing":"error";
            Push();
        }
        void HandleAction(Dictionary<string,object> data) {
            var op=Str(data,"action");
            if(HandleChromeAction(op)) return;
            switch(op) {
                case "ready": Push(); break;
                case "sendFile": SendToPhone(); break;
                case "showQr": case "refreshQr":
                    if(media!=null && status=="ready" && !paired) {wantsQr=true;wantsRouteQr=false;media.Send("qr");}
                    break;
                case "showRouteQr":
                    if(media!=null && status=="ready" && paired && lan!="") {wantsRouteQr=true;wantsQr=false;media.Send("route-qr");}
                    break;
                case "hideQr": ClearInvite(true); Push(); break;
                case "copyText": CopyPublicEndpoint(Str(data,"text")); break;
                case "revoke":
                    if(paired && media!=null) {media.Send("revoke");ClearInvite(true);}
                    break;
                case "pause": TogglePause(true); break;
                case "resume": TogglePause(false); break;
                case "reader":
                    object enabled;
                    if(paired && media!=null && data.TryGetValue("enabled",out enabled) && enabled is bool)
                        media.Send((bool)enabled?"reader-on":"reader-off");
                    break;
                case "setAutoStart":
                    if(data.ContainsKey("enabled") && data["enabled"] is bool) Preferences.AutoStart=(bool)data["enabled"];
                    Push(); break;
                case "discovery":
                    object choice;
                    if(data.TryGetValue("value",out choice) && choice is bool) {
                        bool prior=prefs.Discovery;
                        prefs.Discovery=(bool)choice;
                        try {prefs.Save();} catch {prefs.Discovery=prior;throw;}
                        discoveryStatus=prefs.Discovery?(paired?"connecting":"unpaired"):"off";
                        if(media!=null) media.Send(prefs.Discovery?"discovery-on":"discovery-off");
                    }
                    Push(); break;
                case "saveNetwork": SaveNetwork(Str(data,"address"),Str(data,"wan")); break;
                case "copyHarnessGuide": HarnessGuideClipboard.CopyCurrentGuide(); break;
                case "quit": Quit(); break;
                case "microphoneHelp": System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("https://vb-audio.com/Cable/"){UseShellExecute=true});break;
            }
        }
        void TogglePause(bool value) {
            if(exiting) return;
            var old=prefs.Paused; prefs.Paused=value;
            try {prefs.Save();} catch {prefs.Paused=old;error="无法保存连接偏好。"; Push();return;}
            if(value) ClearInvite(true);
            if(media!=null) media.Send(value?"pause":"resume");
            nextRetry=DateTime.MinValue;
            if(media==null && value) status="paused";
            Push();
        }
        async void SaveNetwork(string selected,string wan) {
            if(busy || exiting) {error="正在准备网络，请稍后再保存。"; Push();return;}
            if(selected!="" && !interfaces.Any(i=>i.address==selected)) {error="请选择列表中当前可用的物理网卡。";Push();return;}
            var effectiveAddr=selected==""?address:selected;
            var activeRow=interfaces.FirstOrDefault(i=>i.address==effectiveAddr);
            var sameAdapterV6=activeRow==null ? Enumerable.Empty<string>() :
                interfaces.Where(i=>i.index==activeRow.index && i.address.Contains(":")).Select(i=>i.address);
            try {wan=InterfaceChoice.ValidateWan(wan,effectiveAddr,sameAdapterV6);}
            catch(ArgumentException e){error=e.Message;Push();return;}
            if(selected==(prefs.Address??"") && wan==(prefs.Wan??"")) {error="";Push();return;}
            var updated=new Preferences{Address=selected,Wan=wan,Paused=prefs.Paused,Discovery=prefs.Discovery};
            try {updated.Save();} catch(IOException){error="无法保存网络设置。";Push();return;}
            busy=true;
            try {
                prefs=updated; ClearInvite(true); notices.Next("settings_changed"); await StopMedia();
                address=""; error=""; status="starting"; nextNetwork=nextRetry=DateTime.MinValue;
            } finally {busy=false;Push();}
            Tick();
        }
        async void Tick() {
            if(exiting || busy) return;
            busy=true;
            try {
                if(expiresAt!=0 && Now()>=expiresAt){ClearInvite(true);Push();}
                if(DateTime.UtcNow>=nextNetwork) {
                    nextNetwork=DateTime.UtcNow.AddSeconds(12);
                    if(status!="connected" && status!="connecting" && status!="releasing") {
                        try{
                            if(File.Exists(Path.Combine(Preferences.Folder,"codex-input.restore"))) {
                                string audio=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"FoldDeskAudio.exe");
                                using(var cleanup=System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(audio,"--return-input"){
                                    UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=AppDomain.CurrentDomain.BaseDirectory})){}
                            }
                        }catch{}
                    }
                    var found=await Task.Run(()=>InterfaceChoice.Physical());
                    if(exiting) return;
                    interfaces=found;
                    string next;
                    var preferred=found.Select(i=>i.address).FirstOrDefault()??"";
                    if(!String.IsNullOrEmpty(prefs.Address)) next=found.Any(i=>i.address==prefs.Address)?prefs.Address:"";
                    else if(found.Any(i=>i.address==address) && (!address.Contains(":") || preferred.Contains(":"))) next=address;
                    else next=preferred;
                    if(next!=address) {
                        if(media!=null)notices.Next(next==""?"address_lost":"address_changed");
                        await StopMedia();address=next;nextRetry=DateTime.MinValue;
                    }
                    if(address==""){status=prefs.Paused?"paused":"error";error="等待可用的物理网卡。网络恢复后会自动重试。"; }
                    Push();
                }
                if(!exiting && media==null && address!="" && DateTime.UtcNow>=nextRetry) StartMedia();
            } catch(Exception) {
                status="error";error="暂时无法准备媒体主机或网卡，稍后将自动重试。";
                nextRetry=DateTime.UtcNow.AddSeconds(12);Push();
            } finally {busy=false;}
        }
        void StartMedia() {
            ClearInvite(false);
            var instance=new MediaHost(address,prefs,notices);media=instance;status="starting";error="";Push();
            instance.Message+=data=>Post(()=>{if(media==instance) FromHost(data);});
            instance.Exited+=()=>Post(()=> {
                if(media!=instance) return;
                notices.Next("worker_exit",instance.ExitCode);
                media=null;instance.Dispose();ClearInvite(false);
                status="error";error="媒体主机已停止，请检查网卡、地址和端口。将自动重试。";
                nextRetry=DateTime.UtcNow.AddSeconds(12);Push();
            });
            try {instance.Start();} catch {notices.Next("start_failed");media=null;throw;}
        }
        async Task StopMedia() {
            var old=media;media=null; ClearInvite(false);lan="";companionLan="";advertisedWan="";
            if(old!=null) await old.Stop();
        }
        void CopyPublicEndpoint(string text) {
            if(String.IsNullOrEmpty(text)) return;
            bool allowed = String.Equals(text, lan, StringComparison.Ordinal)
                || String.Equals(text, companionLan, StringComparison.Ordinal)
                || String.Equals(text, advertisedWan, StringComparison.Ordinal)
                || String.Equals(text, prefs.Wan ?? "", StringComparison.Ordinal);
            if(!allowed) return;
            try { Clipboard.SetText(text, TextDataFormat.UnicodeText); } catch {}
        }
        void FromHost(Dictionary<string,object> data) {
            var kind=Str(data,"kind");
            if(kind=="state") {
                fileStage=Str(data,"fileStage");
                status=Str(data,"status");standby=Flag(data,"standby");
                readerAllowed=Flag(data,"readerAllowed"); reading=Flag(data,"reading");
                object deadline;
                standbyUntil=standby && data.TryGetValue("standbyUntil",out deadline) && deadline is long ? (long)deadline : 0;
                paired=Flag(data,"paired");deviceName=Str(data,"deviceName");
                microphone=Flag(data,"microphone");lan=Str(data,"lan");companionLan=Str(data,"companionLan");
                advertisedWan=Str(data,"wan");error=Str(data,"error");
                discoveryStatus=Str(data,"discoveryStatus");
                if(status!="ready" || (paired && (wantsQr || inviteMode=="pair")) || (!paired && (wantsRouteQr || inviteMode=="route")))
                    ClearInvite(false);
            } else if(kind=="invite" && Visible && wantsQr && !paired) {
                var pin=Str(data,"fingerprint");var code=Str(data,"code");
                if(pin.Length!=64 || code.Length!=19) return;
                inviteMode="pair";invitePin=pin;inviteCode=code;
                string uri="folddesk://pair?v=1&lan="+Uri.EscapeDataString(Str(data,"lan"))+
                    "&fp="+Uri.EscapeDataString(pin)+"&code="+Uri.EscapeDataString(code)+
                    "&name="+Uri.EscapeDataString(Str(data,"name"));
                if(Str(data,"wan")!="") uri+="&wan="+Uri.EscapeDataString(Str(data,"wan"));
                using(var qr=QRCodeGenerator.GenerateQrCode(uri,QRCodeGenerator.ECCLevel.M))
                using(var png=new PngByteQRCode(qr)) qrImage="data:image/png;base64,"+Convert.ToBase64String(png.GetGraphic(8));
                expiresAt=Convert.ToInt64(data["expiresAt"]);
            } else if(kind=="route" && Visible && wantsRouteQr && paired && status=="ready") {
                var pin=Str(data,"fingerprint");var qrLan=Str(data,"lan");
                if(pin.Length!=64 || qrLan=="") return;
                inviteMode="route";invitePin=pin;inviteCode="";
                string uri="folddesk://pair?v=1&lan="+Uri.EscapeDataString(qrLan)+
                    "&fp="+Uri.EscapeDataString(pin)+"&code=0000000000000000"+
                    "&name="+Uri.EscapeDataString(Str(data,"name"));
                if(Str(data,"wan")!="") uri+="&wan="+Uri.EscapeDataString(Str(data,"wan"));
                using(var qr=QRCodeGenerator.GenerateQrCode(uri,QRCodeGenerator.ECCLevel.M))
                using(var png=new PngByteQRCode(qr)) qrImage="data:image/png;base64,"+Convert.ToBase64String(png.GetGraphic(8));
                expiresAt=0;
            }
            Push();
        }
        static long Now(){return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}
        void ClearInvite(bool invalidate) {
            if(invalidate && wantsQr && media!=null) media.Send("clear");
            wantsQr=false;wantsRouteQr=false;inviteMode="";qrImage="";invitePin="";inviteCode="";expiresAt=0;
        }
        void Push() {
            if(exiting) return;
            string display=status=="connected"?(reading?"会话模式":standby?"后台保持":"已连接"):status=="ready"?"已就绪":status=="paused"?"已暂停":
                status=="connecting"?"正在连接":status=="releasing"?"正在释放连接":status=="starting"?"正在准备":"等待网络";
            tray.Text="Fold Desk · "+display; pauseMenu.Text=prefs.Paused?"恢复连接":"暂停连接";
            if(!loaded || !Visible || view==null || view.CoreWebView2==null) return;
            var state=new {type="state",name=Environment.MachineName,status=status,standby=standby,standbyUntil=standbyUntil,readerAllowed=readerAllowed,reading=reading,paired=paired,deviceName=deviceName,
                 fileStage=fileStage,maximized=WindowState==FormWindowState.Maximized,nativeDrag=NativeDrag,
                 autoStart=Preferences.EnabledAtLogin(),lan=lan,companionLan=companionLan,wan=prefs.Wan??"",publicEndpoint=advertisedWan,
                 discoveryEnabled=prefs.Discovery,discoveryStatus=discoveryStatus,
                 address=prefs.Address??"",interfaces=interfaces,microphone=microphone,qr=qrImage,qrMode=inviteMode,expiresAt=expiresAt,
                 fingerprint=invitePin,code=inviteCode,error=error,
                 harnessCliPath=HarnessGuideText.ResolveInstalledCliPath(),
                 harnessGuide=HarnessGuideClipboard.CurrentGuide()};
            view.CoreWebView2.PostWebMessageAsJson(Preferences.Json.Serialize(state));
        }
        protected override void OnResize(EventArgs e) {
            base.OnResize(e);
            if(loaded && !exiting) Push();
        }
        async void Quit() {
            if(exiting)return;
            exiting=true;timer.Stop(); Hide();tray.Visible=false;
            try {await StopMedia();} finally {Application.ExitThread();}
        }
        protected override void Dispose(bool disposing) {
            if(disposing) {
                exiting=true;
                if(onShow!=null)onShow.Unregister(null);if(onExit!=null)onExit.Unregister(null);
                timer.Dispose(); if(media!=null){media.Send("quit");media.Dispose();media=null;}
                notices.Dispose();
                tray.Visible=false; tray.ContextMenuStrip.Dispose();tray.Dispose();
                if(view!=null)view.Dispose();trayIcon.Dispose();appIcon.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
