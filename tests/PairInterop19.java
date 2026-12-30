package cn.folddesk.live;
import org.json.JSONObject;
import org.json.JSONArray;
import java.io.*;
import java.nio.charset.StandardCharsets;

/** Pipe-only synthetic counterpart. No Android device, service or stored credentials. */
public class PairInterop19 {
    public static void main(String[] args) throws Exception {
        BufferedReader in=new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        PairChannel pair=new PairChannel(in.readLine(),"ab".repeat(32),false,true);
        String proof=null, id=null;
        for(String op:new String[]{"hello","poll","ack"}){
            String rid=PairChannel.randomHex(16);
            JSONObject body=new JSONObject().put("purpose","status-v1").put("op",op)
                .put("sdp","v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=application 0 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\n")
                .put("issued",System.currentTimeMillis()/1000).put("request",rid);
            if(proof!=null)body.put("proof",proof);
            if(op.equals("poll"))body.put("events",new JSONArray().put("ask").put("done"));
            if(op.equals("ack"))body.put("ackIds",new JSONArray().put(id));
            System.out.println(pair.send("offer",body).put("src",pair.phone).toString());
            JSONObject response=pair.receive(new JSONObject(in.readLine()),"answer");
            if(!rid.equals(response.getString("request")) || !"status-v1".equals(response.getString("purpose"))
                || response.getString("proof").equals(proof) || !response.getString("proof").matches("[a-f0-9]{32}"))
                throw new IOException("Mismatched status reply");
            proof=response.getString("proof");
            if(op.equals("poll")){
                JSONArray batch=response.getJSONArray("notices");
                if(batch.length()!=1 || batch.toString().contains("fake-private"))throw new IOException("Unexpected batch");
                JSONObject item=batch.getJSONObject(0);
                if(!"ask".equals(item.getString("event")) || !"Codex".equals(item.getString("source")))
                    throw new IOException("Wrong question event");
                id=item.getString("id");
            }
        }
    }
}
