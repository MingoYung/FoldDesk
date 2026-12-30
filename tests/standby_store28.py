"""Run the app's actual return store with a fake Android boot ID and sandbox storage."""
from pathlib import Path
import subprocess
import tempfile
import sys

root = Path(__file__).resolve().parents[1]
jdk = Path(sys.argv[1]).resolve() / 'bin'
jar = Path(sys.argv[2]).resolve()
src = root/'android-live/src/cn/folddesk/live'
fixtures = {
"Context.java": """package android.content;
public class Context {
    public Context getApplicationContext(){return this;}
    public Object getContentResolver(){return null;}
}""",
"Settings.java": """package android.provider;
public class Settings {
    public static class Global {
        public static int count=42;
        public static final String BOOT_COUNT="boot_count";
        public static int getInt(Object ignored,String key,int fallback){return count;}
    }
}""",
"ProfileStore.java": """package cn.folddesk.live;
import org.json.JSONObject;
final class ProfileStore {
    static volatile JSONObject disk;
    static volatile boolean unavailable;
    ProfileStore(android.content.Context c,String name){assert name.equals("standby-return-v1");}
    JSONObject get() throws Exception{
        if(unavailable)throw new Exception();
        return disk==null?new JSONObject():new JSONObject(disk.toString());
    }
    void save(JSONObject obj) throws Exception{
        if(unavailable)throw new Exception();
        assert obj.length()==5;
        disk=new JSONObject(obj.toString());
    }
    void forget(){disk=null;}
}
""",
"StandbyReturnTest.java": """package cn.folddesk.live;
import android.provider.Settings;
import android.content.Context;
public final class StandbyReturnTest {
    static final String token="1c".repeat(16);
    static ResumeTicket open(){
        ResumeTicket t=new ResumeTicket();
        t.attach(new StandbyReturnStore(new Context()));
        return t;
    }
    static void waitFor(boolean exists)throws Exception{
        for(int i=0;i<200 && (ProfileStore.disk!=null)!=exists;i++)Thread.sleep(5);
        assert (ProfileStore.disk!=null)==exists;
    }
    static ResumeTicket pause()throws Exception{
        ResumeTicket t=open(); t.record("peer",token);
        t.pause("peer",1000,300);waitFor(true);return t;
    }
    static void run()throws Exception{
        pause();
        assert token.equals(open().forReturn("peer",299999));
        Settings.Global.count=43;
        assert open().forReturn("peer",2000).isEmpty();waitFor(false);
        pause();Settings.Global.count=-1;
        assert open().forReturn("peer",2000).isEmpty();waitFor(false);
        Settings.Global.count=45;
        ResumeTicket t=pause();
        ProfileStore.unavailable=true;
        assert open().forReturn("peer",5000).isEmpty();waitFor(false);
        assert t.forReturn("peer",90000).equals(token);
        ProfileStore.unavailable=false;
        t=pause();
        t.record("peer",token);waitFor(false);
        for(int i=0;i<200;i++){
            t.pause("peer",2000+i,300);
            t.record("peer",token);
        }
        t.pause("peer",6000,300);
        for(int i=0;i<400;i++){
            org.json.JSONObject data=ProfileStore.disk;
            if(data!=null && data.optLong("start")==6000)break;
            Thread.sleep(5);
        }
        assert ProfileStore.disk!=null && ProfileStore.disk.optLong("start")==6000;
        t.clear();waitFor(false);
        assert open().forReturn("peer",7000).isEmpty();
    }
    public static void main(String[] args){
        try {run();System.out.println("PASS standby store with fake boot count and app storage: process loss, reboot, unavailable, unreadable, resume, 200 rapid cycles, manual stop");}
        catch(Throwable failure){failure.printStackTrace();System.exit(1);}
        System.exit(0);
    }
}""".replace('"1c".repeat(16)','"'+('1c'*16)+'"'),
}
with tempfile.TemporaryDirectory() as d:
    temp=Path(d)
    for name,data in fixtures.items():
        (temp/name).write_text(data,encoding='utf-8')
    subprocess.run([jdk/'javac.exe','-encoding','UTF-8','--release','8','-cp',jar,'-d',temp,
                    src/'ResumeTicket.java',src/'StandbyReturnStore.java',*temp.glob('*.java')],check=True)
    subprocess.run([jdk/'java.exe','-ea','-cp',str(temp)+';'+str(jar),'cn.folddesk.live.StandbyReturnTest'],check=True,timeout=15)
