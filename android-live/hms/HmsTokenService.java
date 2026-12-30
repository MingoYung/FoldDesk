package cn.folddesk.live;

public final class HmsTokenService extends com.huawei.hms.push.HmsMessageService {
    @Override public void onNewToken(String token){SystemPush.received(this,token);}
    @Override public void onNewToken(String token,android.os.Bundle extras){SystemPush.received(this,token);}
}
