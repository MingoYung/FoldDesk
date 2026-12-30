using System;
using System.Windows.Automation;
using System.Threading;
using System.Windows.Forms;
using System.Drawing;

namespace FoldDesk {
  sealed class TestForm : Form {
    protected override bool ShowWithoutActivation {get{return true;}}
    protected override CreateParams CreateParams {get{var cp=base.CreateParams;cp.ExStyle|=0x08000000;return cp;}}
  }
  static class TestInput {
    static int clicks,rc=1;
    static void Check(bool ok,string step){if(!ok)throw new Exception(step);}
    [STAThread] static int Main() {
      using(var form=new TestForm()){
        form.Text="会话甲 - Codex";
        form.FormBorderStyle=FormBorderStyle.FixedToolWindow;
        form.StartPosition=FormStartPosition.Manual;form.Location=new Point(0,0);
        form.Opacity=0.01;form.ShowInTaskbar=false;form.ClientSize=new Size(295,120);
        var box=new GroupBox{Text="Composer",Dock=DockStyle.Fill};
        var editor=new TextBox{AccessibleName="Message",Width=205,Top=22,Left=4};
        var rival=new TextBox{AccessibleName="输入消息",Width=205,Top=54,Left=4,Visible=false};
        var send=new Button{AccessibleName="Send",Text="Send",Left=216,Top=21};
        send.Click+=(o,e)=>{Interlocked.Increment(ref clicks);};
        box.Controls.AddRange(new Control[]{editor,rival,send});form.Controls.Add(box);
        form.Shown+=(s,e)=>{
          var handle=form.Handle;
          var t=new Thread(new ThreadStart(()=>{
            try{
              Thread.Sleep(150);
              var root=AutomationElement.FromHandle(handle);
              Func<string,int> enter=title=>ChatInput.Submit(root,"Codex",title,"模拟消息",()=>true);
              Check(enter("会话乙")==4,"different title");
              Check(ChatInput.Submit(root,"Codex","会话甲","模拟消息",()=>false)==4,"lost focus");
              form.Invoke((Action)(()=>editor.Text="original"));
              Check(enter("会话甲")==3,"occupied");
              form.Invoke((Action)(()=>{Check(editor.Text=="original","preserved");editor.Clear();rival.Visible=true;}));
              Check(enter("会话甲")==4,"ambiguous");
              form.Invoke((Action)(()=>rival.Visible=false));
              Check(clicks==0,"unexpected click");
              var result=enter("会话甲");Thread.Sleep(250);
              Check(result==0,"send result "+result);
              Check(clicks==1,"send count "+clicks);
              form.Invoke((Action)(()=>Check(editor.Text=="模拟消息","exact text")));
              Console.WriteLine("PASS UI Automation isolated window: wrong title, focus loss, occupied input, competing editors, exact text and one click");
              rc=0;
            }catch(Exception x){Console.Error.WriteLine(x.Message);}
            finally{form.BeginInvoke((Action)form.Close);}
          }));
          t.SetApartmentState(ApartmentState.MTA);t.IsBackground=true;t.Start();
        };
        Application.Run(form);
      }
      return rc;
    }
  }
}
