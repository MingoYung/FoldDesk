using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;
using System.Web.Script.Serialization;

namespace FoldDesk {
    // Bound to a particular edit and a particular conversation. Do not fall
    // back to a global keystroke, the clipboard, or activating a different app.
    internal static class ChatInput {
        [DllImport("user32")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
        static readonly string[] EditorNames={"Ask","Ask anything","Message","Message Codex","Send a message","Prompt","Chat input",
          "Ask a follow-up","Ask a follow-up question","Send follow-up message","跟进","输入消息","消息","发送消息","输入提示","询问","聊天输入","提出后续问题","询问后续问题"};
        static readonly string[] SendNames={"Send","Send message","Submit","发送","发送消息","提交"};
        static bool IsName(string s,string[] names) {
            s=(s??"").Trim().TrimEnd('.','…',' ');
            foreach(var name in names)
                if(String.Equals(s,name,StringComparison.OrdinalIgnoreCase))return true;
            return false;
        }
        static bool Active(AutomationElement root,string app,string title) {
            var label=root.Current.Name??"";
            if(label==title || label==title+" - "+app || label==app+" - "+title || label==title+" — "+app)return true;
            var nodes=root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.NameProperty,title));
            foreach(AutomationElement e in nodes) {
                if(e.Current.IsOffscreen)continue;
                object pattern;
                if(e.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern) &&
                   ((SelectionItemPattern)pattern).Current.IsSelected)return true;
                if(e.Current.ItemStatus=="selected" || e.Current.ItemStatus=="current")return true;
            }
            return false;
        }
        static bool Visible(AutomationElement el) {
            return el.Current.IsEnabled && !el.Current.IsOffscreen && !el.Current.IsPassword;
        }
        internal static int Run() {
            try {
                var buf=new byte[45001];int n=0,r;
                using(var stream=Console.OpenStandardInput())
                    while(n<buf.Length && (r=stream.Read(buf,n,buf.Length-n))>0)n+=r;
                if(n<1 || n>=buf.Length)return 4;
                var msg=new JavaScriptSerializer().Deserialize<Dictionary<string,string>>(Encoding.ASCII.GetString(buf,0,n));
                string app=msg["app"],title=msg["title"],text=msg["text"];
                if((app!="Codex" && app!="Antigravity") || String.IsNullOrWhiteSpace(title) || title.Length>96 ||
                    String.IsNullOrWhiteSpace(text) || text.Length>6000 || text.IndexOf('\0')>=0)return 4;
                var hwnd=GetForegroundWindow();
                int pid;
                if(hwnd==IntPtr.Zero || GetWindowThreadProcessId(hwnd,out pid)==0)return 4;
                using(var process=Process.GetProcessById(pid)){
                    string name=process.ProcessName;
                    if(!String.Equals(name,app,StringComparison.OrdinalIgnoreCase))return 4;
                }
                return Submit(AutomationElement.FromHandle(hwnd),app,title,text,()=>GetForegroundWindow()==hwnd);
            }catch{return 5;}
        }
        internal static int Submit(AutomationElement root,string app,string title,string text,Func<bool> same) {
            if(!same() || !Active(root,app,title))return 4;
            AutomationElement target=null;
            var inputs=root.FindAll(TreeScope.Descendants,new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit));
            foreach(AutomationElement e in inputs) {
                if(!Visible(e) || !IsName(e.Current.Name,EditorNames))continue;
                if(target!=null)return 4;
                target=e;
            }
            object pattern;
            if(target==null || !target.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))return 4;
            var editor=(ValuePattern)pattern;
            if(editor.Current.IsReadOnly || !String.IsNullOrEmpty(editor.Current.Value))return 3;
            if(!Active(root,app,title) || !same() || !Visible(target) || !String.IsNullOrEmpty(editor.Current.Value))return 4;
            editor.SetValue(text);
            System.Threading.Thread.Sleep(90);
            if(!same() || !Active(root,app,title) || !Visible(target) || editor.Current.Value!=text)return 5;
            // Only the unique send control in this editor's nearest composer.
            var parent=TreeWalker.ControlViewWalker.GetParent(target);
            for(int level=0;level<3 && parent!=null && !Automation.Compare(parent,root);level++){
                AutomationElement button=null;
                foreach(AutomationElement b in parent.FindAll(TreeScope.Descendants,
                            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button))){
                    if(!Visible(b) || !IsName(b.Current.Name,SendNames))continue;
                    if(button!=null)return 2;
                    button=b;
                }
                if(button!=null) {
                    if(!button.TryGetCurrentPattern(InvokePattern.Pattern,out pattern))return 2;
                    if(!Active(root,app,title) || !same() || editor.Current.Value!=text || !Visible(button))return 2;
                    ((InvokePattern)pattern).Invoke();
                    return 0;
                }
                parent=TreeWalker.ControlViewWalker.GetParent(parent);
            }
            return 2;
        }
    }
}
