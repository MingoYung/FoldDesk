package cn.folddesk.live;
import java.io.*;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
final class VideoWire {
    public static void main(String[] argv)throws Exception{
        if(argv[0].equals("avc")){
            try(DataInputStream in=new DataInputStream(new FileInputStream(argv[1]));
                OutputStream out=new FileOutputStream(argv[2])){
                DesktopAvc a=new DesktopAvc(new DesktopAvc.Track(){
                    public void open(int w,int h,byte[] s,byte[] p)throws Exception{out.write(s);out.write(p);}
                    public void write(byte[] data,boolean key,long pts)throws Exception{out.write(data);}
                });
                int frames=in.readInt();
                byte[] last=null;
                for(int i=0;i<frames;i++){
                    last=new byte[in.readInt()];in.readFully(last);
                    a.submit(last,640,360,i,i*33333L);
                }
                if(a.frames!=frames || a.lastUs!=(frames-1)*33333L)throw new AssertionError();
                try{a.submit(last,640,360,frames+1,frames*33333L);throw new AssertionError();}
                catch(DesktopAvc.Changed expected){}
                try{a.submit(last,800,360,frames,frames*33333L);throw new AssertionError();}
                catch(DesktopAvc.Changed expected){}
            }
            return;
        }
        BufferedReader r=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
        String addr=r.readLine(),pin=r.readLine(),token=r.readLine();
        if(!addr.matches("https://127\\.0\\.0\\.1:[0-9]{1,5}"))throw new IOException();
        PinnedHttps.Open net=url->url.openConnection(Proxy.NO_PROXY);
        int[] last={-1};
        Path path=Paths.get(argv[1]);
        boolean ok=argv[0].equals("ok")||argv[0].equals("copy")||argv[0].equals("paste")||argv[0].equals("busy");
        String action=argv[0].equals("paste")?"paste":argv[0].equals("ok")?"save":"copy";
        try(InputStream src=Files.newInputStream(path)){
            String result=PinnedHttps.uploadVideo(net,addr,pin,token,src,Files.size(path),action,()->{
                if("cancel".equals(argv[0])&&last[0]>=25)throw new IOException();
            },pct->{if(last[0]>=pct)throw new AssertionError();last[0]=pct;});
            if(last[0]!=100||!ok)throw new AssertionError();
            System.out.print(result);
        }catch(IOException ex){if(ok)throw ex;}
    }
}
