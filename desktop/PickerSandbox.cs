using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

namespace FoldDesk {
    internal static partial class SessionSecurity {
        // This process is a one-shot child, launched only for the file picker.
        // The high-integrity tray and input path do not open or receive file paths.
        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        struct ExtendedStartup { public Startup Info; public IntPtr Attributes; }
        [DllImport("advapi32", CharSet=CharSet.Unicode, EntryPoint="CreateProcessAsUserW", ExactSpelling=true, SetLastError=true)]
        static extern bool RunRestricted(IntPtr token, string app, StringBuilder command, IntPtr securityP,
            IntPtr securityT, bool inherit, int flags, IntPtr environment, string directory, ref ExtendedStartup startup, out Proc process);
        [DllImport("kernel32")] static extern IntPtr GetStdHandle(int which);
        [DllImport("kernel32")] static extern uint GetFileType(IntPtr handle);
        [DllImport("kernel32", SetLastError=true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
        [DllImport("kernel32", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
        [DllImport("kernel32", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list, int flags,
            IntPtr attribute, IntPtr value, IntPtr size, IntPtr old, IntPtr returned);
        [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
        [DllImport("kernel32", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
        [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr handle, uint code);

        internal static bool PreparePicker() {
            var input=GetStdHandle(-10);
            var output=GetStdHandle(-11);
            if (GetFileType(input)!=3 || GetFileType(output)!=3) throw new IOException();
            using (var user=WindowsIdentity.GetCurrent()) {
                int rid=TokenIntegrityRid(user.Token);
                if (TokenHasUiAccess(user.Token)) throw new IOException();
                if (rid==IntegrityMedium && !new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator))
                    return true;
                if (rid!=IntegrityHigh || Environment.GetEnvironmentVariable("FOLD_DESK_PICKER_CHILD")=="1")
                    throw new IOException();
            }
            Environment.SetEnvironmentVariable("FOLD_DESK_PICKER_CHILD","1");
            WithRestrictedToken(token => RunPicker(token,input,output));
            return false;
        }

        static void RunPicker(IntPtr token, IntPtr input, IntPtr output) {
            string exe=System.Reflection.Assembly.GetEntryAssembly().Location;
            var command=new StringBuilder("\""+exe+"\" --send-to-phone");
            var handles=new IntPtr[]{input,output,GetStdHandle(-12)};
            var start=new ExtendedStartup();
            start.Info=new Startup { Size=Marshal.SizeOf(typeof(ExtendedStartup)), Desktop=@"winsta0\default",
                Flags=0x100, Input=input, Output=output, Error=handles[2] };
            IntPtr size=IntPtr.Zero, values=IntPtr.Zero;
            bool initialized=false;
            try {
                // Inherit only the two anonymous transport endpoints and the host's NUL stderr.
                InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
                if(size==IntPtr.Zero)throw new IOException();
                start.Attributes=Marshal.AllocHGlobal(size);
                Check(InitializeProcThreadAttributeList(start.Attributes,1,0,ref size));
                initialized=true;
                values=Marshal.AllocHGlobal(handles.Length*IntPtr.Size);
                for(int i=0;i<handles.Length;i++){
                    Check(SetHandleInformation(handles[i],1,1));
                    Marshal.WriteIntPtr(values,i*IntPtr.Size,handles[i]);
                }
                Check(UpdateProcThreadAttribute(start.Attributes,0,new IntPtr(0x20002),values,
                    new IntPtr(handles.Length*IntPtr.Size),IntPtr.Zero,IntPtr.Zero));
                using(var job=new HostJob()){
                    Proc child;
                    // Do not run any code until the child belongs to the kill-on-close job.
                    const int CreateSuspended=4, ExtendedInfo=0x80000, NoConsole=0x8000000;
                    Check(RunRestricted(token,exe,command,IntPtr.Zero,IntPtr.Zero,true,
                        CreateSuspended|ExtendedInfo|NoConsole,IntPtr.Zero,Path.GetDirectoryName(exe),ref start,out child));
                    try {
                        try { job.Add(child.Process); }
                        catch { TerminateProcess(child.Process,1); throw; }
                        Check(ResumeThread(child.Thread)!=0xffffffff);
                        Check(WaitForSingleObject(child.Process,0xffffffff)==0);
                        uint code;
                        Check(GetExitCodeProcess(child.Process,out code));
                        if(code!=0)throw new IOException();
                    } finally {
                        CloseHandle(child.Thread); CloseHandle(child.Process);
                    }
                }
            } finally {
                if(initialized)DeleteProcThreadAttributeList(start.Attributes);
                if(start.Attributes!=IntPtr.Zero)Marshal.FreeHGlobal(start.Attributes);
                if(values!=IntPtr.Zero)Marshal.FreeHGlobal(values);
            }
        }
    }
}
