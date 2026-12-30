package cn.folddesk.live;

/** Panel changes, independent of the app's orientation lock, keyboard and window height. */
final class DisplayForm {
    static String choose(int min,int max,float density) {
        if(min<=0 || max<min || density<=0)return "";
        // The reference foldable has a near-square main display and an elongated cover.
        return (min/density>=600 && max<=min*1.8f || max<=min*1.37f)?"inner":"outer";
    }
    private DisplayForm(){}
}
