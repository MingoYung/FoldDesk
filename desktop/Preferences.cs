using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace FoldDesk {
    internal sealed class Preferences {
        public string Address {get;set;}
        public string Wan {get;set;}
        public bool Paused {get;set;}
        public bool Discovery {get;set;}
        internal static readonly string Folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"FoldDesk","Desktop");
        static readonly string FilePath = Path.Combine(Folder,"settings.json");
        internal static readonly JavaScriptSerializer Json = new JavaScriptSerializer {MaxJsonLength=32768,RecursionLimit=10};

        internal static Preferences Load() {
            if (!File.Exists(FilePath)) return new Preferences();
            return Json.Deserialize<Preferences>(File.ReadAllText(FilePath)) ?? new Preferences();
        }
        internal void Save() {
            Directory.CreateDirectory(Folder);
            var tmp = Path.Combine(Folder,Guid.NewGuid().ToString("N") + ".new");
            try {
                File.WriteAllText(tmp, Json.Serialize(this));
                if (File.Exists(FilePath)) File.Replace(tmp,FilePath,null);
                else File.Move(tmp,FilePath);
            } finally { if (File.Exists(tmp)) File.Delete(tmp); }
        }
        internal static string StartupCommand {
            get { return "\"" + System.Reflection.Assembly.GetEntryAssembly().Location + "\" --tray"; }
        }
        const string Run = @"Software\Microsoft\Windows\CurrentVersion\Run";
        internal static bool AutoStart {
            get {
                using(var k=Registry.CurrentUser.OpenSubKey(Run))
                    return k!=null && String.Equals(k.GetValue("Fold Desk") as string, StartupCommand, StringComparison.OrdinalIgnoreCase);
            }
            set {
                using(var k=Registry.CurrentUser.CreateSubKey(Run)) {
                    if (value) k.SetValue("Fold Desk",StartupCommand,RegistryValueKind.String);
                    else k.DeleteValue("Fold Desk",false);
                }
                // Windows Task Manager may have disabled this same Run entry.
                if (value) {
                    using(var k=Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",true)) {
                        if (k!=null) k.DeleteValue("Fold Desk", false);
                    }
                }
            }
        }
        internal static bool EnabledAtLogin() {
            if (!AutoStart) return false;
            using(var k=Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run")) {
                var raw = k==null ? null : k.GetValue("Fold Desk") as byte[];
                return raw==null || raw.Length==0 || (raw[0]&1)==0;
            }
        }
    }

    internal class InterfaceChoice {
        public string name {get;set;}
        public string address {get;set;}
        public int index {get;set;}
        internal static List<InterfaceChoice> Physical() {
            var indices = new HashSet<int>();
            using(var search = new ManagementObjectSearcher(@"root\StandardCimv2","SELECT InterfaceIndex FROM MSFT_NetAdapter WHERE HardwareInterface=TRUE"))
            using(var adapters=search.Get())
                foreach(ManagementObject adapter in adapters) {
                    using(adapter) indices.Add(Convert.ToInt32(adapter["InterfaceIndex"]));
                }
            var choices = new List<InterfaceChoice>();
            foreach(var ni in NetworkInterface.GetAllNetworkInterfaces()) {
                if (ni.OperationalStatus!=OperationalStatus.Up) continue;
                var properties=ni.GetIPProperties();
                foreach(var row in properties.UnicastAddresses) {
                    if (row.DuplicateAddressDetectionState!=DuplicateAddressDetectionState.Preferred) continue;
                    var a=row.Address;
                    if (a.AddressFamily==AddressFamily.InterNetworkV6 && row.SuffixOrigin==SuffixOrigin.Random) continue;
                    if (!Useful(a)) continue;
                    int index;
                    try { index=a.AddressFamily==AddressFamily.InterNetwork ?
                            properties.GetIPv4Properties().Index : properties.GetIPv6Properties().Index; }
                    catch (NetworkInformationException) {continue;}
                    if(indices.Contains(index)) choices.Add(new InterfaceChoice{name=ni.Name,address=a.ToString(),index=index});
                }
            }
            return choices.OrderBy(c=>c.address.Contains(":")).ThenBy(c=>IsPrivateLanV4(c.address)?0:1).ThenBy(c=>c.index).ToList();
        }
        static bool IsPrivateLanV4(string addr) {
            IPAddress ip;
            if(!IPAddress.TryParse(addr,out ip) || ip.AddressFamily!=AddressFamily.InterNetwork) return false;
            var b=ip.GetAddressBytes();
            return b[0]==10 || (b[0]==172 && b[1]>=16 && b[1]<=31) || (b[0]==192 && b[1]==168);
        }
        static bool Useful(IPAddress ip) {
            if(IPAddress.IsLoopback(ip)) return false;
            var b=ip.GetAddressBytes();
            if(b.Length==16) return (b[0]&0xe0)==0x20;
            return b[0]!=0 && b[0]<224 && !(b[0]==169 && b[1]==254);
        }
        static bool ReservedV4(byte[] address) {
            int second=address[1], third=address[2];
            switch(address[0]) {
                case 10: return true;
                case 100: return second>=64 && second<=127;
                case 172: return second>=16 && second<=31;
                case 192:
                    if(second==168 || second==0 && third==2) return true;
                    return second==0 && third==0 && address[3]!=9 && address[3]!=10;
                case 198: return second==18 || second==19 || second==51 && third==100;
                case 203: return second==0 && third==113;
                default: return false;
            }
        }
        internal static string ValidateWan(string raw, string selected, IEnumerable<string> allowedSameAdapterV6 = null) {
            if(String.IsNullOrWhiteSpace(raw)) return "";
            raw=raw.Trim();
            Uri uri;
            if(raw.Length>320 || raw.Contains("\\") || raw.Any(c=>c<33 || c>126) ||
                !Uri.TryCreate(raw,UriKind.Absolute,out uri) || uri.Scheme!="https" || uri.Port<1 ||
                uri.AbsolutePath!="/" || uri.UserInfo.Length>0 || uri.Query.Length>0 || uri.Fragment.Length>0)
                throw new ArgumentException("请输入公网 HTTPS 地址，可以带端口，不含路径。");
            var host=uri.DnsSafeHost.Trim('[',']');
            IPAddress ip;
            if(IPAddress.TryParse(host,out ip)) {
                var b=ip.GetAddressBytes();
                bool matchesV6 = String.Equals(ip.ToString(),selected,StringComparison.OrdinalIgnoreCase)
                    || (allowedSameAdapterV6!=null && allowedSameAdapterV6.Any(a=>String.Equals(ip.ToString(),a,StringComparison.OrdinalIgnoreCase)));
                if(!Useful(ip) || (b.Length==16 && !matchesV6) ||
                    (b.Length==4 && ReservedV4(b)))
                    throw new ArgumentException("请选择网卡的公网 IPv6，或填已有映射的公网 IPv4。");
            } else if(uri.HostNameType!=UriHostNameType.Dns || !host.Contains(".") || host.EndsWith(".local",StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("请填写可从外网解析的域名。");
            return uri.GetLeftPart(UriPartial.Authority);
        }
    }
}
