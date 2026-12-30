using System;
using System.IO;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

namespace FoldDesk {
    // Only through the active host session's anonymous output pipe. No address or path arguments.
    internal sealed class SendWindow : Form {
        readonly Label note = new Label();
        FileStream chosen;
        internal static void Pick() {
            if(!SessionSecurity.PreparePicker())return;
            Application.EnableVisualStyles();
            using(var form=new SendWindow()){
                Application.Run(form);
                form.SendChoice();
            }
        }

        [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)]
        static extern uint GetFinalPathNameByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle handle,
            StringBuilder name, uint size, uint flags);

        // Keep the exact same open handle throughout confirmation and reading.
        // Do not forward a path for the host to re-open with its desktop permissions.
        internal void SendChoice(){
            using(var file=chosen) {
                if(file==null)return;
                using(var input=Console.OpenStandardInput())
                using(var output=Console.OpenStandardOutput())
                using(var writer=new BinaryWriter(output)){
                    byte[] name=new UTF8Encoding(false,true).GetBytes(Path.GetFileName(file.Name));
                    writer.Write(new byte[]{70,68,80,49}); // FDP1, local pipe only
                    writer.Write((ushort)name.Length);
                    writer.Write(file.Length);
                    writer.Write(name);
                    writer.Flush();
                    if(input.ReadByte()!=89)return;
                    file.CopyTo(output,65536);
                    output.Flush();
                }
            }
        }
        SendWindow() {
            Text="Fold Desk  ·  发送到手机";
            StartPosition=FormStartPosition.CenterScreen;
            FormBorderStyle=FormBorderStyle.FixedDialog;
            MaximizeBox=false; MinimizeBox=false; TopMost=true;
            Font=new Font("Microsoft YaHei UI",10); AutoScaleMode=AutoScaleMode.Dpi;
            BackColor=Color.FromArgb(18,24,36); ForeColor=Color.White;
            ClientSize=new Size(360,176);
            var box=new Panel{Bounds=new Rectangle(14,14,332,148),BackColor=Color.FromArgb(29,40,59)};
            var title=new Label{Text="把文件拖到这里",Font=new Font(Font.FontFamily,14,FontStyle.Bold),
                TextAlign=ContentAlignment.MiddleCenter,Bounds=new Rectangle(0,12,332,34)};
            note.SetBounds(5,48,322,26);note.ForeColor=Color.FromArgb(181,199,224);
            note.TextAlign=ContentAlignment.MiddleCenter;note.Text="单个文件，最大 512 MB · 手机确认后接收";
            var choose=new Button{Text="选择电脑文件",Bounds=new Rectangle(85,88,162,42),
                BackColor=Color.FromArgb(43,112,208),FlatStyle=FlatStyle.Flat};
            choose.FlatAppearance.BorderSize=0;
            choose.Click+=(s,e)=>{
                using(var dialog=new OpenFileDialog{CheckFileExists=true,Multiselect=false,RestoreDirectory=true,
                    DereferenceLinks=false,AddExtension=false,Title="发送到已配对的手机"})
                    if(dialog.ShowDialog(this)==DialogResult.OK) SelectFile(dialog.FileName);
            };
            box.Controls.AddRange(new Control[]{title,note,choose});Controls.Add(box);
            foreach(Control c in new Control[]{this,box,title,note,choose}){
                c.AllowDrop=true;
                c.DragEnter+=(s,e)=>{e.Effect=e.Data.GetDataPresent(DataFormats.FileDrop,false)?DragDropEffects.Copy:DragDropEffects.None;};
                c.DragDrop+=(s,e)=>{
                    var files=e.Data.GetData(DataFormats.FileDrop,false) as string[];
                    if(files!=null && files.Length==1) SelectFile(files[0]);
                    else note.Text="一次只能发送一个本地文件";
                };
            }
        }
        void SelectFile(string path){
            if(chosen!=null)return;
            FileStream file=null;
            try{
                if(path.Length<4||path.Length>2048||path.Substring(1,2)!=@":\"||path.IndexOf(':',2)>=0
                    ||new DriveInfo(path.Substring(0,1)).DriveType!=DriveType.Fixed)throw new IOException();
                var info=new FileInfo(path);
                if(!info.Exists || info.Length>536870912 || info.Extension.Equals(".lnk",StringComparison.OrdinalIgnoreCase)
                    || new UTF8Encoding(false,true).GetByteCount(info.Name)>220)throw new IOException();
                for(FileSystemInfo node=info; node!=null; node=node is FileInfo ? info.Directory : ((DirectoryInfo)node).Parent)
                    if((node.Attributes&FileAttributes.ReparsePoint)!=0)throw new IOException();
                file=new FileStream(info.FullName,FileMode.Open,FileAccess.Read,FileShare.Read,65536,FileOptions.SequentialScan);
                var final=new StringBuilder(4096);
                uint n=GetFinalPathNameByHandle(file.SafeFileHandle,final,(uint)final.Capacity,0);
                if(n==0 || n>=final.Capacity || !String.Equals(final.ToString(),@"\\?\"+info.FullName,StringComparison.OrdinalIgnoreCase)
                    || file.Length>536870912)throw new IOException();
                chosen=file;file=null;
                Close();
            }catch{note.Text="请选择可读取、未占用的本地文件（≤512 MB）";}
            finally{if(file!=null)file.Dispose();}
        }
    }
}
