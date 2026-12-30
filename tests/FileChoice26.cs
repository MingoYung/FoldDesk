using System;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using FoldDesk;

static class LocalChoice {
    [STAThread] static void Main(string[] args) {
        // This isolated test assembly can choose only the fixture beside itself.
        if(args.Length!=1 || args[0]!="--send-to-phone")throw new InvalidOperationException();
        try{
            if(!SessionSecurity.PreparePicker())return;
            var picker=typeof(SendWindow);
            var folder=AppDomain.CurrentDomain.BaseDirectory;
            if(File.Exists(Path.Combine(folder,"cancel.fixture")))return;
            var path=Path.Combine(folder,"全角，标点 · test.bin");
            if(File.Exists(Path.Combine(folder,"fake.lnk")))path=Path.Combine(folder,"fake.lnk");
            if(Directory.Exists(Path.Combine(folder,"subfolder")))path=Path.Combine(folder,"subfolder");
            using(var form=(SendWindow)Activator.CreateInstance(picker,true)){
                picker.GetMethod("SelectFile",BindingFlags.Instance|BindingFlags.NonPublic)
                      .Invoke(form,new object[]{path});
                form.SendChoice();
            }
        }catch(Exception e) {
            Console.Error.WriteLine(e.ToString());
            Environment.ExitCode=1;
        }
    }
}
