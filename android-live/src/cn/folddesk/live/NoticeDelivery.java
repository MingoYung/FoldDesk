package cn.folddesk.live;

import android.content.Context;
import org.json.JSONObject;

/** Serialize Android posting and deduplication across polling and standby. */
final class NoticeDelivery {
    private NoticeDelivery() {}

    static synchronized NoticeChannels.PostResult post(Context ctx,String epoch,JSONObject item,
                                                        boolean statusOnly,String via) throws Exception {
        String id=item.optString("id","");
        String event=item.optString("event","");
        if (!NoticeStore.remembered(ctx) || !NoticeTransport.selected(NoticeStore.filter(ctx),event))
            return NoticeChannels.PostResult.blocked("filtered_by_user");
        if (!id.matches("ntc_[a-f0-9]{24}") || epoch.isEmpty())
            return NoticeChannels.PostResult.blocked("notify_failed");
        if (NoticeStore.isDuplicate(ctx,epoch,id)) return NoticeChannels.PostResult.ok();
        String source=NoticeLabel.source(item.optString("source",""));
        String code=item.optString("sessionCode","");
        String name=NoticeTransport.sanitizeSingleLine(item.optString("sessionTitle",""),80);
        JSONObject row=item;
        if(statusOnly){
            row=new JSONObject().put("id",id).put("event",event).put("source",source)
                .put("title",source).put("body",NoticeLabel.summary(event));
            if(item.optBoolean("systemNotice"))row.put("systemNotice",true);
        }
        if(NoticeLabel.valid(source,code)){
            row.put("title",NoticeLabel.title(source,name)).put("sessionCode",code)
                .put("body",NoticeLabel.body(code,event));
        }
        NoticeChannels.PostResult result=NoticeChannels.postTaskNotice(ctx,row);
        NoticeStore.postingResult(result.posted);
        if(result.posted){
            NoticeStore.recordDelivered(ctx,epoch,row);
            NoticeStore.receivedVia(via);
        }
        return result;
    }
}
