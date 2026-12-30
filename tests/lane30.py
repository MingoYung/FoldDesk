"""Run DiscoveryClient.exchange and Discovery.message on a private stdin/stdout pipe."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
from types import SimpleNamespace

from push29 import HarnessNoticeHub
from discovery import Discovery


STUBS = {
    'Network.java': """package android.net;
public class Network {
    public java.net.InetAddress[] getAllByName(String s){throw new AssertionError("offline");}
    public javax.net.SocketFactory getSocketFactory(){throw new AssertionError("offline");}
}""",
    'SystemClock.java': """package android.os;
public class SystemClock {
    public static long elapsedRealtime(){return System.nanoTime()/1000000;}
}""",
    'Lane30.java': """package cn.folddesk.live;
import org.json.*;
import java.util.concurrent.ArrayBlockingQueue;
import java.io.*;
import java.lang.reflect.Field;
import java.net.URI;
import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;

public class Lane30 {
    static Field field(String name)throws Exception {
        Field f=DiscoveryClient.class.getDeclaredField(name);
        f.setAccessible(true);
        return f;
    }
    @SuppressWarnings("unchecked")
    public static void main(String[] args)throws Exception{
        BufferedReader pipe=new BufferedReader(new InputStreamReader(System.in, "UTF-8"));
        DiscoveryClient client=DiscoveryClient.notices(pipe.readLine(),"ab".repeat(32));
        PairChannel channel=(PairChannel)field("channel").get(client);
        ArrayBlockingQueue<String> inbox=(ArrayBlockingQueue<String>)field("inbox").get(client);
        field("ws").set(client,new WebSocketClient(URI.create("wss://test.invalid")){
            public void onOpen(ServerHandshake response){throw new AssertionError();}
            public void onMessage(String msg){throw new AssertionError();}
            public void onClose(int code,String reason,boolean remote){}
            public void onError(Exception ex){throw new AssertionError();}
            @Override public void send(String s){
                try{
                    System.out.println(new JSONObject(s).put("src",channel.phone));
                    inbox.add(pipe.readLine());
                }catch(Exception ex){throw new AssertionError(ex);}
            }
        });
        client.exchange(null,"hello",new JSONObject(),()->{});
        for(boolean enabled:new boolean[]{false,true}){
            JSONObject pull=new JSONObject().put("events",new JSONArray().put("ask"))
                .put("notificationsEnabled",enabled).put("androidPush",new JSONObject().put("state","pending"));
            JSONObject batch=client.exchange(null,"poll",pull,()->{});
            assert batch.getBoolean("blockedAck");
            String id=batch.getJSONArray("notices").getJSONObject(0).getString("id");
            JSONArray ids=new JSONArray(),blocked=new JSONArray();
            if(enabled)ids.put(id);
            else blocked.put(new JSONObject().put("id",id).put("reason","channel_blocked"));
            client.exchange(null,"ack",new JSONObject().put("notificationsEnabled",enabled)
                .put("ackIds",ids).put("blocked",blocked),()->{});
        }
    }
}"""
}


async def run(tmp, java, jar):
    app = Path(__file__).resolve().parents[1] / "android-live"
    src = app / "src/cn/folddesk/live"
    for name, text in STUBS.items():
        (tmp/name).write_text(text, encoding="utf-8")
    cp = os.pathsep.join(map(str, (tmp, jar, app/"vendor/*")))
    compiler = await asyncio.create_subprocess_exec(java/"javac", "-J-Duser.language=en", "-encoding", "UTF-8", "-cp", cp, "-d", tmp,
            *(src/(k+".java") for k in ("PinnedHttps","PairChannel","RouteRace","SignalSockets","DiscoveryClient")),
            *tmp.glob("*.java"))
    assert await compiler.wait()==0
    token=secrets.token_hex(32)
    identity=SimpleNamespace(data={"phone":hashlib.sha256(token.encode()).hexdigest()}, fingerprint="ab"*32)
    hub=HarnessNoticeHub(identity, enable_ipc=False)
    host=Discovery(SimpleNamespace(identity=identity,notices=hub),None,
                   lambda: (_ for _ in ()).throw(AssertionError("no desktop")))
    host.status="ready"
    await hub._handle_publish(dict(event="ask",source="Codex",title="test",body="test",
                                   taskId="test",stage="test",waitSeconds=0))
    rec=next(iter(hub._pending.values()))
    proc=await asyncio.create_subprocess_exec(java/"java","-ea","-cp",cp,"cn.folddesk.live.Lane30",
            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE)
    try:
        proc.stdin.write((token+"\n").encode())
        for step in range(5):
            packet=json.loads(await asyncio.wait_for(proc.stdout.readline(),5))
            answer=await asyncio.wait_for(host.message(packet),3)
            assert answer and answer["dst"]==packet["src"] and host.owned_session is None
            if step:
                assert hub._handle_health()["phoneNotificationsEnabled"] is (step>=3)
            if step==2:
                assert rec.blocked_reason=="channel_blocked" and rec.state=="queued"
            answer["src"]=host.channel.host
            proc.stdin.write((json.dumps(answer)+"\n").encode())
            await proc.stdin.drain()
        assert await asyncio.wait_for(proc.wait(),5)==0
        assert not hub._pending and rec.state=="delivered"
        print("PASS Android exchange to Python NoticeLane, false + blocked-only then true + receipt, no desktop")
    finally:
        proc.stdin.close()
        if proc.returncode is None:
            proc.kill()
            await proc.wait()


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as work:
        asyncio.run(run(Path(work),Path(sys.argv[1]).resolve()/"bin",Path(sys.argv[2]).resolve()))
