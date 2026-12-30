using System;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;

// Capture endpoints for one local process identity. No render or system-default setter.
internal sealed class InputPolicy : IDisposable {
    [DllImport("combase.dll",CharSet=CharSet.Unicode)] static extern int WindowsCreateString(string text,uint count,out IntPtr handle);
    [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr handle);
    [DllImport("combase.dll")] static extern IntPtr WindowsGetStringRawBuffer(IntPtr handle,out uint length);
    [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr name,ref Guid id,out IntPtr factory);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int AppInput(IntPtr self,uint pid,int flow,int role,IntPtr endpoint);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int ReadInput(IntPtr self,uint pid,int flow,int role,out IntPtr endpoint);
    IntPtr api;
    AppInput set;
    ReadInput get;
    internal static string FullId(string endpoint){
        return @"\\?\SWD#MMDEVAPI#"+endpoint+"#{2eef81be-33fa-4800-9670-1cd474972c3f}";
    }
    static IntPtr StringHandle(string value) {
        if(String.IsNullOrEmpty(value))return IntPtr.Zero;
        IntPtr h;Marshal.ThrowExceptionForHR(WindowsCreateString(value,(uint)value.Length,out h));return h;
    }
    internal InputPolicy(){
        if(Environment.OSVersion.Platform!=PlatformID.Win32NT || IntPtr.Size!=8)throw new NotSupportedException();
        var cls=StringHandle("Windows.Media.Internal.AudioPolicyConfig");
        try {
            var id=new Guid("ab3d4648-e242-459f-b02f-541c70306324");
            Marshal.ThrowExceptionForHR(RoGetActivationFactory(cls,ref id,out api));
            IntPtr v=Marshal.ReadIntPtr(api);
            set=(AppInput)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(v,25*IntPtr.Size),typeof(AppInput));
            get=(ReadInput)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(v,26*IntPtr.Size),typeof(ReadInput));
        } finally { WindowsDeleteString(cls); }
    }
    public void Dispose(){if(api!=IntPtr.Zero){Marshal.Release(api);api=IntPtr.Zero;}}
    internal string Read(int pid,int role){
        IntPtr h=IntPtr.Zero;
        try{
            int hr=get(api,(uint)pid,1,role,out h);
            if(hr<0) Marshal.ThrowExceptionForHR(hr);
            if(h==IntPtr.Zero)return "";
            uint n;IntPtr s=WindowsGetStringRawBuffer(h,out n);
            return (s==IntPtr.Zero || n==0)?"":Marshal.PtrToStringUni(s,(int)n);
        }finally{if(h!=IntPtr.Zero)WindowsDeleteString(h);}
    }
    internal void Set(int pid,int role,string value){
        if(pid<=4 || role<0 || role>2)throw new ArgumentException();
        var h=StringHandle(value);
        try{Marshal.ThrowExceptionForHR(set(api,(uint)pid,1,role,h));}
        finally{if(h!=IntPtr.Zero)WindowsDeleteString(h);}
    }
}
