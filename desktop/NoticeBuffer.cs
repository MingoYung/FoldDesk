using System;
using System.Diagnostics;
using System.Globalization;
using System.IO.MemoryMappedFiles;
using System.Security.AccessControl;
using System.Security.Principal;

namespace FoldDesk {
    // Volatile for one tray lifetime. The tray owns the handle but never reads
    // notices. No stream, command line or webview contains a queue snapshot.
    internal sealed class NoticeBuffer : IDisposable {
        const int Bytes=1048576;
        MemoryMappedFile memory;
        readonly string scope=Guid.NewGuid().ToString("N");
        string reason="tray_start";
        int? exitCode;

        internal NoticeBuffer() {
            try {
                var acl=new MemoryMappedFileSecurity();
                using(var me=WindowsIdentity.GetCurrent()) {
                    acl.SetAccessRuleProtection(true,false);
                    acl.AddAccessRule(new AccessRule<MemoryMappedFileRights>(me.User,MemoryMappedFileRights.FullControl,
                                                                   AccessControlType.Allow));
                }
                memory=MemoryMappedFile.CreateNew(@"Local\FoldDesk.Pending."+scope,Bytes,
                    MemoryMappedFileAccess.ReadWrite,MemoryMappedFileOptions.None,acl,System.IO.HandleInheritability.None);
            } catch(System.IO.IOException) {}
              catch(UnauthorizedAccessException) {}
              catch(System.Security.SecurityException) {}
        }
        internal void Next(string why, int? code=null) {
            reason=why;exitCode=code;
        }
        internal void Configure(ProcessStartInfo start) {
            start.EnvironmentVariables["FOLDDESK_TRAY_BUFFER"]=memory==null ? "disabled":scope;
            start.EnvironmentVariables["FOLDDESK_TRAY_REASON"]=reason;
            start.EnvironmentVariables["FOLDDESK_TRAY_EXIT"]=exitCode.HasValue ?
                exitCode.Value.ToString(CultureInfo.InvariantCulture) : "";
        }
        public void Dispose() {
            if(memory!=null){memory.Dispose();memory=null;}
        }
    }
}
