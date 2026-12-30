using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;

namespace FoldDesk {
    internal static partial class SessionSecurity {
        const int IntegrityMedium = 0x2000;
        const int IntegrityHigh = 0x3000;
        [StructLayout(LayoutKind.Sequential)] struct Label { public IntPtr Sid; public uint Attributes; }
        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        struct Startup {
            public int Size;
            public string Reserved, Desktop, Title;
            public int X, Y, Width, Height, XChars, YChars, Fill, Flags;
            public short Show, Reserved2;
            public IntPtr ReservedPtr, Input, Output, Error;
        }
        [StructLayout(LayoutKind.Sequential)] struct Proc { public IntPtr Process, Thread; public int Pid, Tid; }
        [DllImport("advapi32", SetLastError=true)] static extern bool SaferCreateLevel(uint scope, uint levelId, uint flags, out IntPtr level, IntPtr reserved);
        [DllImport("advapi32", SetLastError=true)] static extern bool SaferComputeTokenFromLevel(IntPtr level, IntPtr input, out IntPtr token, uint flags, IntPtr reserved);
        [DllImport("advapi32")] static extern bool SaferCloseLevel(IntPtr level);
        [DllImport("advapi32", SetLastError=true)] static extern bool SetTokenInformation(IntPtr token, int info, ref Label label, int size);
        [DllImport("advapi32", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int info, IntPtr buffer, int size, out int used);
        [DllImport("advapi32", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder command, IntPtr securityP, IntPtr securityT, bool inherit, int flags, IntPtr environment, string directory, ref Startup startup, out Proc process);
        [DllImport("kernel32", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32")] internal static extern bool CloseHandle(IntPtr handle);
        [DllImport("user32")] static extern IntPtr GetShellWindow();
        [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

        static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
        static int TokenIntegrityRid(IntPtr token) {
            int size;
            GetTokenInformation(token, 25, IntPtr.Zero, 0, out size);
            if (size <= 0) return 0;
            var data = Marshal.AllocHGlobal(size);
            try {
                if (!GetTokenInformation(token, 25, data, size, out size)) return 0;
                var sid = new SecurityIdentifier(Marshal.ReadIntPtr(data)).Value;
                int dash = sid.LastIndexOf('-');
                int rid;
                return dash >= 0 && int.TryParse(sid.Substring(dash + 1), out rid) ? rid : 0;
            } finally { Marshal.FreeHGlobal(data); }
        }
        static bool TokenHasUiAccess(IntPtr token) {
            int size;
            var data = Marshal.AllocHGlobal(4);
            try {
                if (!GetTokenInformation(token, 26, data, 4, out size)) return true;
                return Marshal.ReadInt32(data) != 0;
            } finally { Marshal.FreeHGlobal(data); }
        }
        static int DesktopShellIntegrity() {
            IntPtr shell = GetShellWindow();
            if (shell != IntPtr.Zero) {
                uint pid;
                GetWindowThreadProcessId(shell, out pid);
                if (pid != 0) {
                    IntPtr proc = OpenProcess(0x1000, false, pid);
                    if (proc != IntPtr.Zero) {
                        IntPtr tok = IntPtr.Zero;
                        try {
                            if (OpenProcessToken(proc, 0x0008, out tok)) {
                                int rid = TokenIntegrityRid(tok);
                                if (rid == IntegrityMedium || rid == IntegrityHigh) return rid;
                            }
                        } finally {
                            if (tok != IntPtr.Zero) CloseHandle(tok);
                            CloseHandle(proc);
                        }
                    }
                }
            }
            try {
                object lua = Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System", "EnableLUA", 1);
                if (lua is int && (int)lua == 0) return IntegrityHigh;
            } catch {}
            return IntegrityMedium;
        }
        static bool IsStandard() {
            using (var identity = WindowsIdentity.GetCurrent()) {
                if (TokenHasUiAccess(identity.Token)) return false;
                int rid = TokenIntegrityRid(identity.Token);
                bool isAdmin = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
                if (rid == IntegrityMedium && !isAdmin) return true;
                // On built-in Administrator or UAC-disabled desktops, explorer.exe itself runs at High (0x3000);
                // demoting below the desktop shell causes Windows UIPI to silently drop every SendInput call.
                if (rid == IntegrityHigh && DesktopShellIntegrity() == IntegrityHigh) return true;
                return false;
            }
        }
        // Only the signed-in user may run the UI. Never inherit an elevated Explorer token.
        internal static bool HandOffIfElevated(string mode) {
            if (IsStandard()) return false;
            if (Environment.GetEnvironmentVariable("FOLD_DESK_MEDIUM_CHILD") == "1")
                throw new InvalidOperationException("无法建立普通用户桌面会话。");
            WithRestrictedToken(token => {
                string exe = System.Reflection.Assembly.GetEntryAssembly().Location;
                var startup = new Startup {Size=Marshal.SizeOf(typeof(Startup)), Desktop=@"winsta0\default"};
                var command = new StringBuilder("\"" + exe + "\" " + mode);
                Proc child;
                Environment.SetEnvironmentVariable("FOLD_DESK_MEDIUM_CHILD", "1");
                Check(CreateProcessAsUser(token, exe, command, IntPtr.Zero, IntPtr.Zero, false, 0,
                    IntPtr.Zero, System.IO.Path.GetDirectoryName(exe), ref startup, out child));
                CloseHandle(child.Process); CloseHandle(child.Thread);
            });
            return true;
        }
        static void WithRestrictedToken(Action<IntPtr> start) {
            IntPtr level = IntPtr.Zero, token = IntPtr.Zero, sid = IntPtr.Zero;
            try {
                Check(SaferCreateLevel(1, 0x20000, 1, out level, IntPtr.Zero));
                Check(SaferComputeTokenFromLevel(level, IntPtr.Zero, out token, 0, IntPtr.Zero));
                var medium = new SecurityIdentifier("S-1-16-8192");
                byte[] bytes = new byte[medium.BinaryLength];
                medium.GetBinaryForm(bytes, 0);
                sid = Marshal.AllocHGlobal(bytes.Length);
                Marshal.Copy(bytes, 0, sid, bytes.Length);
                var label = new Label {Sid=sid, Attributes=32};
                Check(SetTokenInformation(token, 25, ref label, Marshal.SizeOf(typeof(Label)) + bytes.Length));
                if (TokenIntegrityRid(token)!=IntegrityMedium || TokenHasUiAccess(token))
                    throw new InvalidOperationException("普通权限检查失败。");
                start(token);
            } finally {
                if (sid != IntPtr.Zero) Marshal.FreeHGlobal(sid);
                if (token != IntPtr.Zero) CloseHandle(token);
                if (level != IntPtr.Zero) SaferCloseLevel(level);
            }
        }
    }

    // Closing the tray process also closes the PyInstaller bootloader and its media child.
    internal sealed class HostJob : IDisposable {
        [StructLayout(LayoutKind.Sequential)]
        struct Basic {
            public long ProcessTime, JobTime; public uint Flags;
            public UIntPtr MinWorkingSet, MaxWorkingSet;
            public uint ActiveProcessLimit; public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Extended {
            public Basic Basic;
            public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
        }
        [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
        [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr handle, int info, ref Extended limits, int size);
        [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr handle, IntPtr process);
        IntPtr handle;
        internal HostJob() {
            handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero) throw new Win32Exception();
            var limits = new Extended {Basic = new Basic {Flags = 0x2000}};
            if (!SetInformationJobObject(handle, 9, ref limits, Marshal.SizeOf(typeof(Extended)))) {
                var error = new Win32Exception(); Dispose(); throw error;
            }
        }
        internal void Add(Process process) {
            Add(process.Handle);
        }
        internal void Add(IntPtr process) {
            if (!AssignProcessToJobObject(handle, process)) throw new Win32Exception();
        }
        public void Dispose() {
            if (handle != IntPtr.Zero) { SessionSecurity.CloseHandle(handle); handle = IntPtr.Zero; }
        }
    }
}
