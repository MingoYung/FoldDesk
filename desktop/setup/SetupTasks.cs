using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net.NetworkInformation;
using System.Reflection;
using Microsoft.Web.WebView2.Core;

[assembly:AssemblyTitle("Fold Desk setup tasks")]
[assembly:AssemblyProduct("Fold Desk")]
[assembly:AssemblyFileVersion("0.6.4.0")]
namespace FoldDeskSetup {
    internal static class SetupTasks {
        const string Group = "Fold Desk 0.4";
        static readonly string Folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"FoldDesk");
        static readonly string Host=Path.Combine(Folder,"FoldDeskHost.exe");
        static int Main(string[] args) {
            if(args.Length!=1 || !String.Equals(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location),Folder,StringComparison.OrdinalIgnoreCase)) return 2;
            try {
                switch(args[0]) {
                    case "--runtime": EnsureRuntime(); break;
                    case "--install-rules": SetRules(true); break;
                    case "--remove-rules": SetRules(false); break;
                    case "--adopt-legacy": AdoptExistingHost(); break;
                    default: return 2;
                }
                return 0;
            } catch(Exception ex) {Console.Error.WriteLine("Fold Desk setup: "+ex.Message);return 1;}
        }
        static void AdoptExistingHost() {
            var path=Path.Combine(Folder,"install-direct.json");
            if(!File.Exists(path)) return;
            var record=new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
            object product, hash;
            if(record==null || !record.TryGetValue("Product",out product) || (string)product!="FoldDesk.Direct.v03" ||
                !record.TryGetValue("Sha256",out hash) || !String.Equals(hash as string,"F37760DBA6E66750F38EAA05594227E1F2BD0FF62C3D68024AE0FCCC2EE86AD7",StringComparison.OrdinalIgnoreCase)) return;
            dynamic rules=((dynamic)Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2",true))).Rules;
            var obsolete=new List<string>();
            foreach(dynamic rule in rules) {
                if((string)rule.Grouping=="FoldDesk.Direct.v03" && String.Equals((string)rule.ApplicationName,Host,StringComparison.OrdinalIgnoreCase) &&
                   ((int)rule.Protocol==6 && (string)rule.LocalPorts=="47989" || (int)rule.Protocol==17 && (string)rule.LocalPorts=="47990"))
                    obsolete.Add((string)rule.Name);
            }
            foreach(var name in obsolete)rules.Remove(name);
            File.Delete(path);
        }
        static bool HasRuntime() {
            try {return !String.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString());}
            catch(WebView2RuntimeNotFoundException){return false;}
        }
        static void EnsureRuntime() {
            if(HasRuntime()) return;
            // The exact, Authenticode-verified Microsoft bootstrapper is embedded in this MSI.
            using(var p=Process.Start(new ProcessStartInfo(Path.Combine(Folder,"MicrosoftEdgeWebview2Setup.exe"),"/silent /install") {UseShellExecute=false,CreateNoWindow=true})) {
                if(!p.WaitForExit(300000) || !HasRuntime()) throw new InvalidOperationException("Microsoft Edge WebView2 installation did not finish. Connect to the network and retry.");
            }
        }
        static string[] PhysicalNames() {
            var indices=new HashSet<int>();
            using(var search=new ManagementObjectSearcher(@"root\StandardCimv2","SELECT InterfaceIndex FROM MSFT_NetAdapter WHERE HardwareInterface=TRUE"))
            using(var results=search.Get()) foreach(ManagementObject row in results) {
                using(row) indices.Add(Convert.ToInt32(row["InterfaceIndex"]));
            }
            var names=new List<string>();
            foreach(var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                if(nic.NetworkInterfaceType!=NetworkInterfaceType.Ethernet &&
                    nic.NetworkInterfaceType!=NetworkInterfaceType.Wireless80211 &&
                    nic.NetworkInterfaceType!=NetworkInterfaceType.GigabitEthernet) continue;
                try {
                    var ip=nic.GetIPProperties();
                    var info=ip.GetIPv4Properties();
                    if(info!=null && indices.Contains(info.Index))names.Add(nic.Name);
                    else if(ip.GetIPv6Properties()!=null && indices.Contains(ip.GetIPv6Properties().Index))names.Add(nic.Name);
                } catch(NetworkInformationException){}
            }
            return names.Distinct().ToArray();
        }
        static void SetRules(bool install) {
            var policy=Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2",true));
            dynamic rules=((dynamic)policy).Rules;
            var adapters=install?PhysicalNames():new string[0];
            // On a disconnected new computer, repair the installation once its physical adapter appears.
            if(install && adapters.Length==0) return;
            string[] names={"Fold Desk · HTTPS 47989","Fold Desk · WebRTC 47990"};
            for(int i=0;i<names.Length;i++) {
                dynamic rule=null;
                try {rule=rules.Item(names[i]);} catch(FileNotFoundException){} catch(System.Runtime.InteropServices.COMException e){if(e.HResult!=unchecked((int)0x80070002))throw;}
                if(rule!=null && (!String.Equals((string)rule.ApplicationName,Host,StringComparison.OrdinalIgnoreCase) || (string)rule.Grouping!=Group))
                    throw new InvalidOperationException("A different firewall rule already uses "+names[i]);
                if(!install) { if(rule!=null)rules.Remove(names[i]);continue; }
                bool create=rule==null;
                if(create) rule=Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FWRule",true));
                rule.Name=names[i];rule.Grouping=Group;rule.ApplicationName=Host;
                rule.Protocol=i==0?6:17;rule.LocalPorts=i==0?"47989":"47990";
                rule.Direction=1;rule.Action=1;rule.Profiles=7;
                // Preserve a deliberate source allowlist. The default only admits unsolicited packets from local subnets.
                if(create || String.IsNullOrWhiteSpace((string)rule.RemoteAddresses) || (string)rule.RemoteAddresses=="*")
                    rule.RemoteAddresses="LocalSubnet";
                // INetFwRule.Interfaces expects a SAFEARRAY of VARIANT (not BSTR).
                rule.Interfaces=Array.ConvertAll(adapters,name=>(object)name);rule.EdgeTraversal=false;rule.Enabled=true;
                if(create)rules.Add(rule);
            }
        }
    }
}
