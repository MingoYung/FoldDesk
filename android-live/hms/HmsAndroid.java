package cn.folddesk.live;

import android.content.Context;
import com.huawei.agconnect.config.AGConnectServicesConfig;
import com.huawei.hms.aaid.HmsInstanceId;

/** Included only in the HMS variant. The OAuth secret belongs on the Windows host. */
public final class HmsAndroid implements SystemPush.Provider {
    public String id(){return PushIds.APP;}
    private HmsInstanceId instance(Context app) {
        AGConnectServicesConfig config=AGConnectServicesConfig.fromContext(app);
        config.setParam("/client/app_id",PushIds.APP);
        config.setParam("/client/package_name",app.getPackageName());
        if(!PushIds.CP.isEmpty())config.setParam("/client/cp_id",PushIds.CP);
        return HmsInstanceId.getInstance(app);
    }
    public String acquire(Context app)throws Exception{return instance(app).getToken(id(),"HCM");}
    public void revoke(Context app)throws Exception{instance(app).deleteToken(id(),"HCM");}
}
