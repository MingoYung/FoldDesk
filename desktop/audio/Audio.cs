// Unprivileged Windows Core Audio helper. No network, credential or persistent audio storage.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
[assembly:System.Reflection.AssemblyTitle("Fold Desk Audio")]
[assembly:System.Reflection.AssemblyFileVersion("0.6.33.0")]
[assembly:System.Reflection.AssemblyVersion("0.6.33.0")]
public static class Audio {
    [ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices {}
    [ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Enumerator{
        void List(int flow,uint flags,out Collection endpoints);
        void Default(int flow,int role,out Device device);
    }
    [ComImport,Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Collection{
        void Count(out uint count);void Item(uint i,out Device device);
    }
    [ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Device{
        void Activate(ref Guid iid,uint ctx,IntPtr prop,[MarshalAs(UnmanagedType.IUnknown)]out object result);
        void Store(int access,out Properties props);
        void Id([MarshalAs(UnmanagedType.LPWStr)]out string s);
        void State(out int state);
    }
    [ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Properties{
        void Count(out uint count);void At(uint i,out Key key);
        void Value(ref Key key,out Prop value);
    }
    [StructLayout(LayoutKind.Sequential)]struct Key{public Guid fmt;public int pid;}
    [StructLayout(LayoutKind.Explicit,Size=24)]struct Prop{
        [FieldOffset(0)]public ushort type;[FieldOffset(8)]public IntPtr value;
    }
    [DllImport("ole32.dll")]static extern int PropVariantClear(ref Prop v);
    [ComImport,Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Sessions{
        void Control();void Volume();void Enumerate(out SessionList list);
        void Register(SessionCreated callback);
        void Unregister(SessionCreated callback);
    }
    [ComImport,Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface SessionList{
        void Count(out int count);void Get(int i,out Control control);
    }
    [ComImport,Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface Control{void State(out int state);}
    [ComImport,Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Volume{
        void Reg();void Unreg();void Count();void SetLevel();void SetScalar();void Level();void Scalar();
        void SetChannel();void SetChannelScalar();void Channel();void ChannelScalar();
        void SetMute([MarshalAs(UnmanagedType.Bool)]bool mute,IntPtr context);
        void GetMute([MarshalAs(UnmanagedType.Bool)]out bool mute);
    }
    [ComImport,Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Client{
        void Initialize(int mode,uint flags,long length,long periodicity,IntPtr format,IntPtr session);
        void Size();void Latency();void Padding();void Supported();void GetMix(out IntPtr format);
        void Period();void Start();void Stop();void Reset();void Event();
        void Service(ref Guid g,[MarshalAs(UnmanagedType.IUnknown)]out object result);
    }
    [ComImport,Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Reader{
        void Get(out IntPtr buf,out uint frames,out uint flags,IntPtr clock,IntPtr counter);
        void Release(uint frames);void Next(out uint frames);
    }
    [DllImport("user32.dll",SetLastError=true)]static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern bool GetUserObjectInformation(IntPtr handle,int which,System.Text.StringBuilder name,int max,out int needed);
    [DllImport("user32.dll")]static extern bool CloseDesktop(IntPtr handle);
    static bool Unlocked(){
        IntPtr handle=OpenInputDesktop(0,false,1);
        if(handle==IntPtr.Zero)return false;
        try{int needed;var name=new System.Text.StringBuilder(64);return GetUserObjectInformation(handle,2,name,128,out needed)&&name.ToString()=="Default";}
        finally{CloseDesktop(handle);}
    }
    static T Interface<T>(Device dev)where T:class{
        Guid g=typeof(T).GUID;object obj;dev.Activate(ref g,23,IntPtr.Zero,out obj);return (T)obj;
    }
    static void Free(object obj){if(obj!=null)Marshal.ReleaseComObject(obj);}
    static string Label(Device dev){
        Properties bag;dev.Store(0,out bag);
        try{
            Key k=new Key{fmt=new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"),pid=14};
            Prop v;bag.Value(ref k,out v);
            try{return v.type==31?Marshal.PtrToStringUni(v.value):"";}
            finally{PropVariantClear(ref v);}
        }finally{Free(bag);}
    }
    static Device Cable(Enumerator e){
        Collection set;e.List(1,1,out set);
        uint count;set.Count(out count);
        Device chosen=null;
        for(uint i=0;i<count;i++){
            Device dev;set.Item(i,out dev);
            if(Label(dev)=="CABLE Output (VB-Audio Virtual Cable)"){
                if(chosen!=null)throw new InvalidOperationException();
                chosen=dev;
            }else Free(dev);
        }
        Free(set);return chosen;
    }
    static bool Used(Sessions sessions){
        SessionList list;sessions.Enumerate(out list);
        try{
            int n;list.Count(out n);
            for(int i=0;i<n;i++){
                Control c;list.Get(i,out c);
                try{int state;c.State(out state);if(state==1)return true;}
                finally{Free(c);}
            }
            return false;
        }finally{Free(list);}
    }
    static volatile bool quit;
    static long heartbeat;
    static bool Live(){
        return !quit && Stopwatch.GetTimestamp()-Interlocked.Read(ref heartbeat)<Stopwatch.Frequency*5;
    }
    static void Pulse(){
        try{
            var input=Console.OpenStandardInput();
            while(input.ReadByte()==1){Interlocked.Exchange(ref heartbeat,Stopwatch.GetTimestamp());pairedWatch=true;}
        }finally{quit=true;}
    }
    // Only when Fold Desk has been asked to watch the paired phone microphone.
    // Skip the override while any recording device is busy. Never open a capture stream.
    static bool Busy(Enumerator e, string target) {
        Collection devices;e.List(1,1,out devices);
        try{
            uint n;devices.Count(out n);
            for(uint i=0;i<n;i++){
                Device dev;devices.Item(i,out dev);
                try{
                    var sessions=Interface<Sessions>(dev);
                    try{if(Used(sessions))return true;}finally{Free(sessions);}
                }finally{Free(dev);}
            }
            for(int role=0;role<3;role++){
                Device current;e.Default(1,role,out current);
                try{string id;current.Id(out id);if(target==id)return true;}finally{Free(current);}
            }
            return false;
        }finally{Free(devices);}
    }
    static volatile bool pairedWatch;
    static void Watch(Enumerator e,Stream output){
        Device dev=Cable(e);if(dev==null)throw new InvalidOperationException();
        var sessions=Interface<Sessions>(dev);
        RemoteInput lease=null;
        string target;dev.Id(out target);
        int published=-1, missed=0; long last=0;var pulse=Stopwatch.StartNew();
        var created=new CaptureSessions();
        bool registered=false;
        try{
            // Register on the MTA, then call GetCount through Used() to start delivery.
            try{sessions.Register(created);registered=true;}catch(COMException){}

            while(Live() && Unlocked()){
                int state;dev.State(out state);if(state!=1)break;
                if(pairedWatch){
                    try{
                        if(lease==null && RemoteInput.Enabled(RemoteInput.DefaultFolder))lease=new RemoteInput(target);
                        if(lease!=null)lease.Tick(()=>Busy(e,target));
                    }catch{}
                }
                // Detect an opening promptly. Ignore one empty poll while an app moves its stream.
                bool used=Used(sessions);
                if(registered)used |= created.AnyActive();
                if(used)missed=0;else if(missed<2)missed++;
                int value=used || (published==1 && missed<2)?1:0;
                if(value!=published || pulse.ElapsedMilliseconds-last>=240){
                    output.WriteByte((byte)value);output.Flush();
                    published=value;last=pulse.ElapsedMilliseconds;
                }
                Thread.Sleep(24);
            }
        }finally{
            if(registered)try{sessions.Unregister(created);}catch(COMException){}
            created.Dispose();
            if(lease!=null)lease.Dispose();
            Free(sessions);Free(dev);
        }
    }
    // Shared-mode, default multimedia render endpoint only. Never capture the cable or a real mic.
    static Device Default(Enumerator e){
        Device dev;e.Default(0,1,out dev);
        string label=Label(dev);
        if(String.IsNullOrEmpty(label))
            throw new InvalidOperationException();
        return dev;
    }
    static bool SameDevice(Enumerator e,string initial){
        Device now;e.Default(0,1,out now);
        try{string id;now.Id(out id);return id==initial;}
        finally{Free(now);}
    }
    // If Windows sends app playback into the same cable as voice, exclude the host process tree.
    [ComImport,Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface Operation{void Result(out int hr,[MarshalAs(UnmanagedType.IUnknown)]out object client);}
    [ComVisible(true),Guid("41D949AB-9862-444A-80F6-C261334DA5EB"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface Completion{void Complete(Operation operation);}
    [ComVisible(true),Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface Agile{}
    [ComVisible(true),ClassInterface(ClassInterfaceType.None)]
    public sealed class Activated:Completion,Agile{
        public readonly ManualResetEvent ready=new ManualResetEvent(false);
        public object result;public int status=-1;
        public void Complete(Operation op){
            try{op.Result(out status,out result);}catch(Exception ex){status=ex.HResult;}
            finally{ready.Set();}
        }
    }
    [StructLayout(LayoutKind.Explicit,Size=24)]struct Blob{
        [FieldOffset(0)]public ushort type;[FieldOffset(8)]public int length;[FieldOffset(16)]public IntPtr data;
    }
    [DllImport("Mmdevapi.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
    static extern int ActivateAudioInterfaceAsync(string name,ref Guid id,ref Blob args,Completion callback,out Operation op);
    static Client WithoutVoice(int parent){
        if(parent<=0)throw new InvalidOperationException();
        var cb=new Activated();
        var args=new Blob{type=65,length=12,data=Marshal.AllocCoTaskMem(12)};
        try{
            Marshal.Copy(new int[]{1,parent,1},0,args.data,3);
            var iid=typeof(Client).GUID;Operation op;
            Marshal.ThrowExceptionForHR(ActivateAudioInterfaceAsync(@"VAD\Process_Loopback",ref iid,ref args,cb,out op));
            if(!cb.ready.WaitOne(2500))throw new TimeoutException();
            GC.KeepAlive(op);
            Marshal.ThrowExceptionForHR(cb.status);
            return (Client)cb.result;
        }finally{Marshal.FreeCoTaskMem(args.data);}
    }
    static void Capture(Enumerator e,Stream output,bool phone,int pid,bool probe){
        var dev=Default(e);string initial;dev.Id(out initial);
        bool cable=Label(dev).IndexOf("VB-Audio Virtual Cable",StringComparison.OrdinalIgnoreCase)>=0;
        // Process loopback precedes the output volume control. Endpoint mute must not silence the phone.
        bool isolated=cable||phone;
        Client client;
        if(isolated)client=WithoutVoice(pid);
        else client=Interface<Client>(dev);
        IntPtr fmt;
        int rate,channels;
        if(isolated){
            // Shared, mono, 24kHz float PCM. Never touch the volume of a microphone line.
            rate=24000;channels=1;fmt=Marshal.AllocCoTaskMem(18);
            try{
                Marshal.WriteInt16(fmt,0,3);Marshal.WriteInt16(fmt,2,1);Marshal.WriteInt32(fmt,4,rate);
                Marshal.WriteInt32(fmt,8,rate*4);Marshal.WriteInt16(fmt,12,4);Marshal.WriteInt16(fmt,14,32);
                Marshal.WriteInt16(fmt,16,0);client.Initialize(0,0x80020000,0,0,fmt,IntPtr.Zero);
            }finally{Marshal.FreeCoTaskMem(fmt);}
        }else{
        client.GetMix(out fmt);
        try{
            rate=Marshal.ReadInt32(fmt,4);channels=Marshal.ReadInt16(fmt,2);
            int type=(ushort)Marshal.ReadInt16(fmt,0);
            if(type==65534 && Marshal.ReadInt16(fmt,16)>=22)type=Marshal.ReadInt32(fmt,24);
            if(type!=3 || Marshal.ReadInt16(fmt,14)!=32 || channels<1 || channels>16 ||
                rate<24000 || rate>384000 || Marshal.ReadInt16(fmt,12)!=channels*4)throw new InvalidOperationException();
            client.Initialize(0,0x20000,1000000,0,fmt,IntPtr.Zero);
        }finally{Marshal.FreeCoTaskMem(fmt);}
        }
        object result;Guid iid=typeof(Reader).GUID;client.Service(ref iid,out result);
        var input=(Reader)result;
        if(probe)return;
        Volume volume=null;
        bool changed=false;
        var clock=Stopwatch.StartNew();
        client.Start();
        try{
            if(!Live()||!Unlocked()||!SameDevice(e,initial))return;
            if(phone&&!cable){
                volume=Interface<Volume>(dev);bool muted;volume.GetMute(out muted);
                if(!muted){volume.SetMute(true,IntPtr.Zero);changed=true;}
            }
            output.WriteByte(1);output.Flush();
            float[] floats=new float[rate*channels];
            byte[] packet=new byte[960];
            int used=0,phase=0,samples=0;double sum=0;
            while(Live()){
                if(clock.ElapsedMilliseconds>=240){
                    if(!Unlocked()||!SameDevice(e,initial))break;
                    if(phone&&!cable){bool muted;volume.GetMute(out muted);if(!muted){changed=false;break;}}
                    clock.Restart();
                }
                uint n;input.Next(out n);
                if(n==0){Thread.Sleep(5);continue;}
                IntPtr data;uint flags;input.Get(out data,out n,out flags,IntPtr.Zero,IntPtr.Zero);
                try{
                    if(n>rate)throw new InvalidOperationException();
                    if((flags&2)==0)Marshal.Copy(data,floats,0,(int)n*channels);
                }finally{input.Release(n);}
                for(int i=0;i<(int)n*channels;i+=channels){
                    if((flags&2)==0)sum+=channels>1?(floats[i]+floats[i+1])*0.5:floats[i];
                    samples++;phase+=24000;
                    if(phase<rate)continue;
                    phase-=rate;
                    short v=(short)Math.Max(-32768,Math.Min(32767,sum*32767/samples));
                    sum=0;samples=0;
                    packet[used++]=(byte)v;packet[used++]=(byte)(v>>8);
                    if(used==packet.Length){output.Write(packet,0,used);output.Flush();used=0;}
                }
            }
        }finally{
            if(changed)try{volume.SetMute(false,IntPtr.Zero);}catch(COMException){}
            client.Stop();
        }
    }
    [MTAThread]static int Main(string[] args){
        if(args.Length<1||args.Length>2)return 2;
        try{
            var e=(Enumerator)new Devices();
            if(args[0]=="--return-input"){
                if(!File.Exists(Path.Combine(RemoteInput.DefaultFolder,RemoteInput.Undo)))return 0;
                var dev=Cable(e);if(dev==null)return 2;
                string cable;dev.Id(out cable);Free(dev);
                using(var cleanup=new RemoteInput(cable)){}
                return 0;
            }
            if(args[0]=="--input-status"){
                var dev=Cable(e);
                Console.Write("cable="+(dev!=null));
                if(dev==null)return 0;
                string target;dev.Id(out target);
                for(int role=0;role<3;role++){
                    try{
                        Device current;e.Default(1,role,out current);
                        string id;current.Id(out id);
                        Console.Write(" default"+role+"="+(target==id));Free(current);
                    }catch{Console.Write(" default"+role+"=unknown");}
                }
                Console.WriteLine(" consumer="+Used(Interface<Sessions>(dev)));
                return 0;
            }
            if(args[0]=="--probe"){
                var dev=Cable(e);bool active=dev!=null&&Used(Interface<Sessions>(dev));
                Console.WriteLine("cable={0}, consumer={1}, unblocked={2}",dev!=null,active,Unlocked());
                var output=Default(e);var client=Interface<Client>(output);IntPtr fmt;client.GetMix(out fmt);
                Console.WriteLine("render={0} Hz, {1} bit",Marshal.ReadInt32(fmt,4),Marshal.ReadInt16(fmt,14));
                Marshal.FreeCoTaskMem(fmt);
                Capture(e,null,false,Process.GetCurrentProcess().Id,true);
                Console.WriteLine("loopback initialized, no recording");
                return 0;
            }
            if(!Console.IsInputRedirected||!Console.IsOutputRedirected||!Unlocked())return 3;
            heartbeat=Stopwatch.GetTimestamp();
            new Thread(Pulse){IsBackground=true}.Start();
            using(var output=Console.OpenStandardOutput()){
                if(args[0]=="--watch")Watch(e,output);
                else if(args[0]=="--both"||args[0]=="--phone")Capture(e,output,args[0]=="--phone",Int32.Parse(args[1]),false);
                else return 2;
            }
            return 0;
        }catch(Exception e){Console.Error.WriteLine(e.GetType().Name+" "+e.HResult);return 1;}
    }
}
