// Local, opt-in virtual screen. No sockets, capture, input or remote commands in the elevated process.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

[assembly:System.Reflection.AssemblyTitle("Fold Desk Display")]
[assembly:System.Reflection.AssemblyFileVersion("0.6.8.0")]
[assembly:System.Reflection.AssemblyVersion("0.6.8.0")]
static class Display {
    const string TaskName="Fold Desk Virtual Display";
    const string Vendor=@"SOFTWARE\MikeTheTech\VirtualDisplayDriver";
    static readonly string Folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"FoldDesk");
    static readonly string Binary=Path.Combine(Folder,"FoldDeskDisplay.exe");
    static readonly string Files=Path.Combine(Folder,"Display");
    static readonly string PipeName="FoldDesk.Screen.1."+Process.GetCurrentProcess().SessionId;
    static readonly SecurityIdentifier Sid=WindowsIdentity.GetCurrent().User;
    static readonly string[] Names={"1080","1440","2160","inner","innerWide","wide","outer","tablet","tabletTall","portrait"};
    static readonly int[,] Modes={{1920,1080},{2560,1440},{3840,2160},{1760,1920},{1920,1760},{1920,840},{840,1920},{1600,1200},{1200,1600},{1080,1920}};
    static readonly bool Admin=new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator);
    static bool Same(string a,string b){return string.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
    static void Check(bool ok,string message){if(!ok)throw new InvalidOperationException(message);}
    static bool InstalledHere(){return Same(typeof(Display).Assembly.Location,Binary);}
    static void Verify(string path,string hash){
        using(var f=File.OpenRead(path))using(var sha=SHA256.Create())
            Check(Same(BitConverter.ToString(sha.ComputeHash(f)).Replace("-",""),hash),"驱动文件与已核验版本不同。");
    }
    static void Package(string folder){
        Verify(Path.Combine(folder,"MttVDD.inf"),"2CB2BBF71A3174BC37E5E12BE245EB8B767B6B3AAC0AB2B36DA55CCC61F943B9");
        Verify(Path.Combine(folder,"MttVDD.dll"),"B0E39E6EA01171F1DCA7B047D09100400F40883CE6A4FE1B37EB80AC095D7828");
        Verify(Path.Combine(folder,"MttVDD.cat"),"EE3501E3120210E16CF198B57CAC55B23F4AD41A58F597199D99C47D6A5F5AC8");
    }
    [DllImport("user32.dll")]static extern int QueryDisplayConfig(uint flags,ref uint paths,IntPtr pathArray,ref uint modes,IntPtr modeArray,IntPtr topology);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool EnumDisplayDevices(string name,uint index,ref Device d,uint flags);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool EnumDisplaySettings(string name,int mode,IntPtr dm);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int ChangeDisplaySettingsEx(string device,IntPtr dm,IntPtr window,uint flags,IntPtr reserved);
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct Device {
        public int size;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string name;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string description;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string id;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string key;
    }
    static int Active(){
        uint paths=128,modes=512;
        IntPtr a=Marshal.AllocHGlobal(128*128),b=Marshal.AllocHGlobal(512*128);
        try{return QueryDisplayConfig(2,ref paths,a,ref modes,b,IntPtr.Zero)==0?(int)paths:-1;}
        finally{Marshal.FreeHGlobal(a);Marshal.FreeHGlobal(b);}
    }
    static bool Own(Device d){
        return d.id!=null && d.id.StartsWith(@"SWD\FoldDeskVDD\",StringComparison.OrdinalIgnoreCase);
    }
    static string OnlyOurs(){
        if(Active()!=1)return null;
        Device d=new Device();d.size=Marshal.SizeOf(d);
        string found=null;
        for(uint i=0;EnumDisplayDevices(null,i,ref d,0);i++){
            if((d.flags&1)==0)continue;
            if(!Own(d)||found!=null||(d.flags&4)==0)return null;
            found=d.name;
        }
        return found;
    }
    static bool SetMode(string name,int id){
        IntPtr dm=Marshal.AllocHGlobal(220);
        try{
            Marshal.Copy(new byte[220],0,dm,220);
            Marshal.WriteInt16(dm,68,220);
            if(!EnumDisplaySettings(name,-1,dm))return false;
            int w=Modes[id,0],h=Modes[id,1];
            if(Marshal.ReadInt32(dm,172)==w && Marshal.ReadInt32(dm,176)==h)return true;
            Marshal.WriteInt32(dm,72,0x180000); // width and height only, never change primary or physical positions
            Marshal.WriteInt32(dm,172,w);Marshal.WriteInt32(dm,176,h);
            if(name!=OnlyOurs()||ChangeDisplaySettingsEx(name,dm,IntPtr.Zero,2,IntPtr.Zero)!=0)return false;
            return name==OnlyOurs() && ChangeDisplaySettingsEx(name,dm,IntPtr.Zero,0,IntPtr.Zero)==0;
        }finally{Marshal.FreeHGlobal(dm);}
    }

    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
    struct CreateInfo{
        public int size;
        [MarshalAs(UnmanagedType.LPWStr)] public string instance;
        public IntPtr hardware,compatible,container;
        public uint capabilities;
        [MarshalAs(UnmanagedType.LPWStr)] public string description;
        public IntPtr location,security;
    }
    delegate void Ready(IntPtr device,int hr,IntPtr context,IntPtr name);
    [DllImport("cfgmgr32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int SwDeviceCreate(string enumerator,string parent,ref CreateInfo info,int count,IntPtr properties,Ready cb,IntPtr context,out IntPtr handle);
    [DllImport("cfgmgr32.dll",ExactSpelling=true)]static extern void SwDeviceClose(IntPtr h);
    [DllImport("setupapi.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern bool SetupCopyOEMInf(string inf,string media,uint type,uint style,StringBuilder dest,uint max,IntPtr need,IntPtr component);
    [DllImport("setupapi.dll")]static extern bool SetupSetNonInteractiveMode(bool value);
    [DllImport("kernel32.dll")]static extern bool GetNamedPipeClientProcessId(SafePipeHandle h,out int pid);
    [DllImport("kernel32.dll")]static extern bool GetNamedPipeServerProcessId(SafePipeHandle h,out int pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern IntPtr GetModuleHandle(string dll);
    [DllImport("kernel32.dll",CharSet=CharSet.Ansi,ExactSpelling=true)]static extern IntPtr GetProcAddress(IntPtr dll,string method);
    static readonly ManualResetEvent Hooked=new ManualResetEvent(false);
    static int status=-1;
    // Keep the async delegate rooted even after a PnP timeout.
    static readonly Ready ReadyCallback=(device,hr,context,instance)=>{status=hr;Hooked.Set();};
    [DllImport("kernel32.dll")]static extern IntPtr OpenProcess(int access,bool inherit,int pid);
    [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool QueryFullProcessImageName(IntPtr handle,int flags,StringBuilder name,ref int length);
    static bool Peer(int pid){
        using(var peer=Process.GetProcessById(pid)){
            if(peer.SessionId!=Process.GetCurrentProcess().SessionId)return false;
            IntPtr proc=OpenProcess(0x1000,false,pid);
            if(proc==IntPtr.Zero)return false;
            try{
                int n=2048;var path=new StringBuilder(n);
                return QueryFullProcessImageName(proc,0,path,ref n)&&Same(path.ToString(),Binary);
            }finally{CloseHandle(proc);}
        }
    }
    static dynamic Scheduler(){
        dynamic service=Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
        service.Connect();return service;
    }
    static dynamic Registered(dynamic root){
        try{
            dynamic item=root.GetTask(TaskName);
            dynamic actions=item.Definition.Actions;
            Check(actions.Count==1 && Same(actions[1].Path,Binary) && actions[1].Arguments=="--serve","已有同名任务，未修改。");
            return item;
        }catch(FileNotFoundException){return null;}
        catch(COMException ex){if((uint)ex.ErrorCode==0x80070002)return null;throw;}
    }
    static bool OwnedConfig(){
        using(var k=Registry.LocalMachine.OpenSubKey(Vendor))
            return k!=null && Same(k.GetValue("VDDPATH") as string,Files) && (string)k.GetValue("FoldDeskOwner")=="1";
    }
    static void ClearConfig(){
        if(!OwnedConfig())return;
        using(var k=Registry.LocalMachine.OpenSubKey(Vendor,true)){
            k.DeleteValue("VDDPATH",false);k.DeleteValue("FoldDeskOwner",false);
        }
    }
    static void Enable(){
        Check(Admin,"需要管理员确认。");
        Package(Files);
        dynamic service=Scheduler(),root=service.GetFolder("\\");
        Check(Registered(root)==null,"无屏显示已启用。");
        using(var k=Registry.LocalMachine.OpenSubKey(Vendor)){
            Check(k==null||OwnedConfig()||(k.ValueCount==0 && k.SubKeyCount==0),"检测到其他虚拟显示配置，未覆盖。");
        }
        Check(!Directory.Exists(@"C:\VirtualDisplayDriver"),"检测到已有虚拟屏配置，未接管。");
        Device d=new Device();d.size=Marshal.SizeOf(d);
        for(uint i=0;EnumDisplayDevices(null,i,ref d,0);i++)
            Check(!Same(d.description,"Virtual Display Driver")&&!Own(d),"已有同款显示适配器，未接管。");
        bool old=SetupSetNonInteractiveMode(true);
        try{
            var dest=new StringBuilder(1024);
            if(!SetupCopyOEMInf(Path.Combine(Files,"MttVDD.inf"),null,1,0,dest,1024,IntPtr.Zero,IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }finally{SetupSetNonInteractiveMode(old);}
        dynamic def=service.NewTask(0);
        def.RegistrationInfo.Description="Fold Desk 只在配对手机连接且没有活动显示器时临时创建虚拟屏。";
        def.Principal.UserId=Sid.Value;def.Principal.LogonType=3;def.Principal.RunLevel=1;
        def.Settings.AllowDemandStart=true;def.Settings.MultipleInstances=2;
        def.Settings.ExecutionTimeLimit="PT0S";def.Settings.DisallowStartIfOnBatteries=false;
        def.Settings.StopIfGoingOnBatteries=false;
        dynamic action=def.Actions.Create(0);
        action.Path=Binary;action.Arguments="--serve";action.WorkingDirectory=Folder;
        try{
            using(var k=Registry.LocalMachine.CreateSubKey(Vendor)){
                k.SetValue("FoldDeskOwner","1");k.SetValue("VDDPATH",Files);
            }
            // Interactive user only. No password, logon trigger or network endpoint.
            root.RegisterTaskDefinition(TaskName,def,2,Sid.Value,null,3,
               "D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;"+Sid.Value+")");
        }catch{ClearConfig();throw;}
    }
    static void Disable(){
        Check(Admin,"需要管理员确认。");
        dynamic root=Scheduler().GetFolder("\\");
        dynamic task=Registered(root);
        if(task!=null){
            Check((int)task.State!=4,"请先结束无屏远控，再停用。");
            root.DeleteTask(TaskName,0);
        }
        ClearConfig();
    }
    static void Serve(){
        Check(Admin&&OwnedConfig(),"无屏组件未就绪。");
        var acl=new PipeSecurity();
        acl.SetAccessRuleProtection(true,false);
        acl.AddAccessRule(new PipeAccessRule(Sid,PipeAccessRights.FullControl,AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
        using(var pipe=new NamedPipeServerStream(PipeName,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,128,128,acl)){
            var connect=pipe.BeginWaitForConnection(null,null);
            if(!connect.AsyncWaitHandle.WaitOne(8000))return;
            pipe.EndWaitForConnection(connect);
            int pid;
            if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out pid)||!Peer(pid))return;
            byte[] val=new byte[1];
            var read=pipe.BeginRead(val,0,1,null,null);
            if(!read.AsyncWaitHandle.WaitOne(2000)||pipe.EndRead(read)!=1||val[0]>=Names.Length||Active()!=0)return;
            int mode=val[0];
            Package(Files);
            if(Active()!=0 || !OwnedConfig())return;
            var info=new CreateInfo{instance="FoldDeskScreen",capabilities=11,description="Fold Desk Virtual Display"};
            info.size=Marshal.SizeOf(info);
            info.hardware=Marshal.StringToHGlobalUni("MttVDD\0\0");
            IntPtr handle=IntPtr.Zero;
            try{
                int hr=SwDeviceCreate("FoldDeskVDD",@"HTREE\ROOT\0",ref info,0,IntPtr.Zero,ReadyCallback,IntPtr.Zero,out handle);
                if(hr<0||!Hooked.WaitOne(6000)||status<0)return;
                string name=null;
                for(int i=0;i<60 && (name=OnlyOurs())==null;i++)Thread.Sleep(100);
                if(name==null)return;
                bool exact=SetMode(name,mode);
                if(name!=OnlyOurs())return;
                pipe.WriteByte((byte)(exact?1:2));pipe.Flush();
                var end=pipe.BeginRead(val,0,1,null,null);
                while(!end.AsyncWaitHandle.WaitOne(600))if(name!=OnlyOurs())return;
                pipe.EndRead(end);
            }finally{
                if(handle!=IntPtr.Zero)SwDeviceClose(handle);
                Marshal.FreeHGlobal(info.hardware);
            }
        }
    }
    static int Request(string mode){
        int index=Array.IndexOf(Names,mode);
        if(index<0 || Active()!=0 || !OwnedConfig())return 2;
        dynamic task=Registered(Scheduler().GetFolder("\\"));
        if(task==null)return 3;
        task.Run(null);
        using(var pipe=new NamedPipeClientStream(".",PipeName,PipeDirection.InOut,PipeOptions.Asynchronous,TokenImpersonationLevel.Anonymous)){
            pipe.Connect(5500);
            int pid;
            if(!GetNamedPipeServerProcessId(pipe.SafePipeHandle,out pid)||!Peer(pid))return 4;
            pipe.WriteByte((byte)index);pipe.Flush();
            byte[] reply=new byte[1];
            var read=pipe.BeginRead(reply,0,1,null,null);
            if(!read.AsyncWaitHandle.WaitOne(14000)||pipe.EndRead(read)!=1 || (reply[0]!=1 && reply[0]!=2))return 5;
            Console.WriteLine(reply[0]==1?"READY":"FALLBACK");Console.Out.Flush();
            Console.ReadLine(); // EOF from the capture worker releases this lease, also after a crash.
        }
        return 0;
    }
    [STAThread] static int Main(string[] args){
        try{
            string op=args.Length>0?args[0]:"";
            if(op=="--probe"){
                Package(Path.Combine(Path.GetDirectoryName(typeof(Display).Assembly.Location),"Display"));
                int count=Active();
                Check(count>=0&&Marshal.SizeOf(typeof(CreateInfo))==72&&Marshal.SizeOf(typeof(Device))==840,"显示接口不可用");
                Console.WriteLine("verified package; active display paths = "+count+"; enabled = "+OwnedConfig());
                return 0;
            }
            if(!InstalledHere())return 2;
            if(op=="--lease"&&args.Length==2)return Request(args[1]);
            if(args.Length!=1)return 2;
            if(op=="--serve"){Serve();return 0;}
            if(op=="--cleanup"){if(OwnedConfig())Disable();return 0;}
            if(op=="--enable" || op=="--disable"){
                if(op=="--enable")Enable();else Disable();
                return 0;
            }
            if(op!="--configure")return 2;
            bool enabled=OwnedConfig();
            string ask=enabled?"停用无屏显示并移除按需任务？已暂存的驱动包保留在 Windows 驱动存储中。":
                "启用无屏显示？\n\n将暂存开源 Virtual Display Driver 并为当前用户注册按需任务。只在已配对手机连接且电脑没有活动屏幕时创建临时屏，断开后移除。已有显示器和 UU 虚拟屏优先。\n\n需要管理员确认，可在这里停用。";
            if(MessageBox.Show(ask,"Fold Desk · 无屏显示",MessageBoxButtons.OKCancel,MessageBoxIcon.Information)!=DialogResult.OK)return 0;
            var start=new ProcessStartInfo(Binary,enabled?"--disable":"--enable"){UseShellExecute=true,Verb="runas",WorkingDirectory=Folder};
            using(var child=Process.Start(start)){
                child.WaitForExit();
                MessageBox.Show(child.ExitCode==0?(enabled?"无屏显示已停用。":"无屏显示已启用。下次无屏连接时生效。"):
                    "设置没有完成。请检查驱动签名、管理员权限或已有的 Virtual Display Driver。","Fold Desk");
                return child.ExitCode;
            }
        }catch(Exception e){Console.Error.WriteLine(e.GetType().Name+" "+e.HResult+" "+e.Message);return 1;}
    }
}
