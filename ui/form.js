// A screen form is reported by Android from its full display. The WebView
// height includes keyboard and split-window changes and is never a hinge sensor.
import {getOrientation} from './orientation.js';
const forms=['outer','inner'], axes=['portrait','landscape'];
export const slots=['outer-portrait','outer-landscape','inner-portrait','inner-landscape'];
const names=['外屏竖屏','外屏横屏','内屏竖屏','内屏横屏'];
export function slotLabel(id=active){return names[slots.indexOf(id)]||'当前屏幕';}
function physical(){
    try {const s=window.FoldDeskNative?.screenForm?.();return forms.includes(s)?s:'';} catch {return '';}
}
let screen=physical(), active=screen?screen+'-'+getOrientation():'';
export const slot=()=>active;
const store=(id,key)=>id?'FoldDesk.form.1.'+id+'.'+key.replace(/^FoldDesk\./,''):key;
export const scoped=key=>store(active,key);
const common=['FoldDesk.layout.v1','FoldDesk.editDock.v1','FoldDesk.joystickSensitivity.v1',
    'FoldDesk.dragReach.v1','FoldDesk.extraKeys','FoldDesk.hideKeys','FoldDesk.view',
    'FoldDesk.desktop-placement.v1.portrait','FoldDesk.desktop-placement.v1.landscape',
    'FoldDesk.record-timer.v1.portrait','FoldDesk.record-timer.v1.landscape'];
function apply(entries){
    const undo=entries.map(([k])=>[k,localStorage.getItem(k)]);
    const put=(k,v)=>v===null?localStorage.removeItem(k):localStorage.setItem(k,v);
    let n=0;
    try {for (const [k,v] of entries){put(k,v); n++;}}
    catch(err){for(const [k,v] of undo.slice(0,n).reverse())put(k,v);throw err;}
}
function initialize(id){
    if (!id || localStorage.getItem(store(id,'migrated'))==='1')return;
    const rows=common.filter(k=>localStorage.getItem(store(id,k))===null)
        .map(k=>[store(id,k),localStorage.getItem(k)]).filter(pair=>pair[1]!==null);
    apply([...rows,[store(id,'migrated'),'1']]);
}
function prepare(id){
    try {initialize(id);return true;}
    catch {window.dispatchEvent(new Event('folddesk:storage-failed'));return false;}
}
prepare(active);
export function replaceProfile(source){
    if (!active || (source && (!slots.includes(source)||source===active)))throw Error('请选择其他屏幕布局');
    if(source)initialize(source);
    const from=source?.split('-')[1],to=active.split('-')[1];
    const entries=common.map(key=>{
        const k=key.endsWith('.'+to)?key.slice(0,-to.length)+from:key;
        return [store(active,key),source?localStorage.getItem(store(source,k)):null];
    });
    apply([...entries,[store(active,'migrated'),'1']]);
    window.dispatchEvent(new CustomEvent('folddesk:form',{detail:{slot:active,reload:true}}));
}
function change(form,axis) {
    if(!forms.includes(form)||!axes.includes(axis))return;
    const next=form+'-'+axis;
    if(next===active)return;
    window.dispatchEvent(new Event('folddesk:form-leave'));
    screen=form;active=next;
    prepare(active);
    window.dispatchEvent(new CustomEvent('folddesk:form',{detail:{slot:active}}));
}
window.addEventListener('folddesk:orientation',e=>change(screen,e.detail?.mode),true);
window.addEventListener('folddesk:display',()=>change(physical(),getOrientation()));
export function flag(key,on) {
    if(!active)return false;
    try{
        if(on===undefined)return localStorage.getItem(scoped(key))==='1';
        localStorage.setItem(scoped(key),on?'1':'0');
    } catch {window.dispatchEvent(new Event('folddesk:storage-failed'));}
    return false;
}
