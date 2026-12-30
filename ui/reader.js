import {slot} from './form.js';
import {locationIn,renderRows} from './reader-text.js';

const stages={wait:'待确认',start:'已开始',progress:'处理中',fail:'出错',done:'已完成'};
const tips={
    target:'请先在电脑前台打开这条会话，确认只有一个同名会话和空输入框。',
    approval:'有操作需要确认，请回电脑模式查看。',
    occupied:'电脑输入框已有草稿，已保留两边的内容。',
    busy:'上一次发送正在处理，请稍后再试。',
    changed:'会话有更新，读完新内容后再发送。',
    invalid:'这段话无法传输，请缩短后再试。',
    draft:'文字已填到电脑，请回电脑模式核对并发送。',
    uncertain:'未能确认是否发出。请先在电脑核对，避免重复发送。',
    sent:'已在电脑点击发送，等待会话更新。',
    gone:'这条会话已不可用，请重新选择。',
    unavailable:'暂时无法读取，请重试。'
};
function element(tag,cls,label){
    const n=document.createElement(tag);n.className=cls;
    if(label)n.textContent=label;
    return n;
}
function button(cls,label,fn){
    const n=element('button',cls,label);n.type='button';n.addEventListener('click',fn);return n;
}
export function mountReader(api) {
    const page=element('section','rd');page.id='fd-reader';page.hidden=true;
    page.setAttribute('aria-label','会话模式');
    const bar=element('header','rd-bar'), brand=element('h2','rd-brand','会话');
    const choose=button('rd-choose','选择会话',()=>showList(!listing));
    const exit=button('rd-exit','电脑模式',leave);
    const stop=button('rd-stop','断开',api.disconnect);
    bar.append(brand,choose,exit,stop);
    const main=element('div','rd-main'),nav=element('nav','rd-nav');
    const list=element('div','rd-list'), listTitle=element('h3','rd-title','近期会话');
    nav.append(listTitle,list);
    const pane=element('div','rd-pane'), view=element('div','rd-view');
    view.tabIndex=0;view.setAttribute('aria-label','会话内容');
    const jump=button('rd-jump','↓ 最新消息',()=>{view.scrollTop=view.scrollHeight;jump.hidden=true;});
    const note=element('div','rd-hint');note.setAttribute('role','status');
    const actions=element('div','rd-actions'),retry=button('rd-again','重新读取',()=>{note.textContent='正在重新读取…';retry.hidden=true;later(0);});
    const copy=button('rd-copy','复制草稿',()=>{
        input.focus();input.select();
        try{if(document.execCommand('copy')){note.textContent='已复制。请回电脑模式选中输入框后粘贴。';return;}}catch{}
        note.textContent='已选中，请长按复制。';
    });
    const desktop=button('rd-confirm','到电脑查看',leave);
    actions.append(retry,copy,desktop);
    const bottom=element('div','rd-bottom'),form=element('div','rd-form');
    const input=element('textarea','rd-input');input.rows=1;input.maxLength=3000;
    input.setAttribute('aria-label','会话草稿');input.autocomplete='off';
    input.placeholder='输入消息';input.spellcheck=false;
    const submit=button('rd-send','发送',sendText);
    form.append(input,submit);bottom.append(note,actions,form);
    pane.append(view,jump,bottom);main.append(nav,pane);page.append(bar,main);
    document.body.append(page);
    const entry=button('fdl-btn fdl-btn-surface rd-enter','会话模式',()=>open(true));
    entry.id='fd-reader-open';entry.hidden=true;
    const row=document.getElementById('fdl-conn-action-btn')?.parentElement;
    const hint=element('div','rd-guide');
    row?.after(entry,hint);
    let owner='',choice=null,decided=false,lane=0,epoch=0,serial=0,query=null;
    let listing=true,poll=0,items=[],key='',version='',lastList=0,session=null;
    let selection=0;
    let sending=false,composing=false,queued=false,up=false;
    const drafts=new Map(),scrolls=new Map(),alerts=new Map(),inert=[];
    const active=()=>!page.hidden && !!lane && up && !document.hidden;
    function present(text,kind=''){
        note.textContent=text||'';
        retry.hidden=kind!=='retry';
        copy.hidden=kind!=='manual'||!input.value;
        desktop.hidden=kind!=='manual' && kind!=='approval';
    }
    function warn(code){
        const kind=code==='sent'?'':code==='approval'?'approval':'manual';
        if(key)alerts.set(key,[tips[code]||tips.uncertain,kind]);
        present(tips[code]||tips.uncertain,kind);
    }
    function restoreAlert(){
        if(session?.stage==='wait')present(tips.approval,'approval');
        else present(...(alerts.get(key)||['']));
    }
    function save(){
        if(!key)return;
        if(input.value)drafts.set(key,input.value);else drafts.delete(key);
        if(version)scrolls.set(key,locationIn(view));
    }
    function size(){
        input.style.height='auto';
        input.style.height=Math.min(124,Math.max(40,input.scrollHeight))+'px';
        const visual=window.visualViewport;
        page.style.height=(visual?.height||window.innerHeight)+'px';
        page.style.top=(visual?.offsetTop||0)+'px';
    }
    function buttons(){
        input.readOnly=sending;
        submit.disabled=sending||composing||!input.value.trim()||!version||session?.stage==='wait'||!active();
        submit.textContent=sending?'发送中':'发送';
        choose.disabled=sending;nav.inert=sending;
    }
    function showList(on){
        listing=on||!key;page.dataset.list=String(listing);
        choose.setAttribute('aria-expanded',String(listing));
        if(listing){input.blur();if(Date.now()-lastList>5000){lastList=0;later(0);}}
        size();
    }
    function renderList(){
        const frag=document.createDocumentFragment();
        if(!items.length)frag.append(element('p','rd-empty','近 24 小时没有可读取的会话。请先在电脑端配置任务提醒，并打开一次会话。'));
        for(const item of items){
            const b=button('rd-item','',()=>select(item));
            b.dataset.key=item.key;
            b.setAttribute('aria-current',String(item.key===key));
            const meta=element('span','rd-meta',item.source+' · '+item.code);
            const state=element('span','rd-stage',stages[item.stage]||'近期');
            state.dataset.stage=item.stage; meta.append(state);
            b.append(meta,element('strong','rd-name',item.title));frag.append(b);
        }
        const top=list.scrollTop;list.replaceChildren(frag);list.scrollTop=top;
    }
    function title(){
        choose.replaceChildren(element('strong','rd-name',session?.title||'选择会话'));
        if(session)choose.append(element('span','rd-meta',session.source+' · '+session.code+' · '+(stages[session.stage]||'近期')));
    }
    function select(item){
        if(sending || !active())return;
        if(key===item.key && version){showList(false);return;}
        save();selection++;session=item;key=item.key;version='';
        input.value=drafts.get(key)||'';input.blur();composing=false;
        view.replaceChildren(element('p','rd-empty','正在读取最新对话…'));
        present('');form.hidden=false;jump.hidden=true;
        title();renderList();buttons();showList(false);later(0);
    }
    function request(data){
        if(query || !active())return Promise.reject(Error('stop'));
        return new Promise((resolve,reject)=>{
            const req=++serial;
            const q=query={req,resolve,reject,buffer:''};
            q.timer=setTimeout(()=>end(null,'timeout'),data.op==='send'?14000:8500);
            if(!api.send({type:'harness',id:lane,req,...data}))end(null,'offline');
        });
    }
    function end(data,err){
        const q=query;if(!q)return;
        query=null;clearTimeout(q.timer);
        if(err)q.reject(Error(err));else q.resolve(data);
        q.after?.();
    }
    function receive(p) {
        const q=query;
        if(!active()||!q||p.id!==lane||p.req!==q.req)return;
        if(p.error)return end({error:'unavailable'});
        if(p.offset!==q.buffer.length||typeof p.data!=='string'||p.data.length>5400||
            q.buffer.length+p.data.length>220000)return end(null,'chunk');
        q.buffer+=p.data;
        if(!p.end)return;
        try {
            const bytes=Uint8Array.from(atob(q.buffer),c=>c.charCodeAt(0));
            end(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
        } catch {end(null,'format');}
    }
    function later(delay=1900){
        clearTimeout(poll);
        if(active()&&!sending)poll=setTimeout(refresh,delay);
    }
    function failRead(){
        version='';buttons();present('电脑暂时没有响应，请重试。','retry');
        if(!key)list.replaceChildren(element('p','rd-empty','暂时无法获取列表。'),button('rd-again','重新读取',()=>later(0)));
    }
    async function refresh(){
        if(!active()||query||sending)return;
        const run=epoch;
        let delay=1900;
        try {
            if(!key||Date.now()-lastList>12500){
                const res=await request({op:'list'});
                if(run!==epoch||!active())return;
                if(res.error==='access')return revoke();
                if(!Array.isArray(res.sessions))throw Error('list');
                lastList=Date.now();
                items=res.sessions.filter(s=>/^[A-F0-9]{24}$/.test(s.key));
                if(resumeKey){
                    const prior=items.find(s=>s.key===resumeKey);
                    resumeKey='';
                    if(prior&&!key)select(prior);
                }
                renderList();
                if(sending)return;
                if(!key){present('');delay=4800;return;}
            }
            const target=key, stamp=selection;
            const res=await request({op:'view',key:target,revision:version});
            if(run!==epoch||!active())return;
            if(res.error==='access')return revoke();
            if(target!==key||stamp!==selection){delay=0;return;}
            if(res.error==='gone'){
                save();key=version='';session=null;title();form.hidden=true;showList(true);
                view.replaceChildren(element('p','rd-empty',tips.gone));input.value='';jump.hidden=true;lastList=0;
                return;
            }
            if(!res.revision||res.session?.key!==target||(!version&&!Array.isArray(res.messages)))throw Error('invalid');
            const prior=session;
            session=res.session;
            if(prior?.stage!==session.stage||prior?.title!==session.title)title();
            if(Array.isArray(res.messages)){
                const location=version?locationIn(view):scrolls.get(key);
                renderRows(view,res.messages,session.source,location);
                jump.hidden=!location;
            }
            version=res.revision;restoreAlert();buttons();
        } catch {
            if(run===epoch&&active()){failRead();delay=4200;}
        } finally { if(run===epoch)later(delay); }
    }
    async function sendText(){
        if(submit.disabled||sending||composing||!active())return;
        const text=input.value, target=key, rev=version, run=epoch;
        const data=btoa(String.fromCharCode(...new TextEncoder().encode(text)));
        if(data.length>19*768)return present('内容太长，请分段发送。');
        sending=true;buttons();save();clearTimeout(poll);present('正在核对电脑上的会话…');
        let committed=false;
        try {
            if(query) {
                const q=query;
                await new Promise(resolve=>{q.after=resolve;});
            }
            if(run!==epoch||!active()||key!==target)return;
            if(!rev||rev!==version||session.stage==='wait')return warn('changed');
            for(let i=0;i<data.length;i+=768){
                const seq=i/768,final=i+768>=data.length;
                committed=final;
                if(final)alerts.set(target,[tips.uncertain,'manual']);
                const res=await request({op:final?'send':'part',seq,key:target,data:data.slice(i,i+768),revision:rev});
                if(run!==epoch||!active()||target!==key)return;
                if(res.error==='access')return revoke();
                if(res.error)return warn(res.error);
                if(final){
                    if(res.result==='sent'){input.value='';drafts.delete(target);size();}
                    warn(res.result||'uncertain');
                } else if(res.next!==seq+1)throw Error('seq');
            }
        }catch{if(run===epoch)warn(committed?'uncertain':'unavailable');}
        finally{if(run===epoch){sending=false;buttons();later(300);}}
    }
    function purge(){
        drafts.clear();scrolls.clear();alerts.clear();owner=key=resumeKey='';choice=null;decided=false;
    }
    function hide(reset=false){
        epoch++;clearTimeout(poll);up=false;lane=0;end(null,'stop');
        if(!page.hidden){
            save();if(!key&&resumeKey)key=resumeKey;input.blur();page.hidden=true;
            for(const n of inert.splice(0))n.inert=false;
        }
        input.value='';view.replaceChildren();list.replaceChildren();items=[];
        version='';session=null;lastList=0;title();present('');jump.hidden=true;
        sending=false;composing=false;form.hidden=true;
        if(reset)purge();
    }
    function leave(){
        choice=false;hide();api.stop();
    }
    function revoked(){
        hide(true);choice=false;
    }
    function revoke(){revoked();api.stop(true);}
    function ready(id){
        if(page.hidden||lane!==id||up)return;
        up=true;later(0);
    }
    function open(manual){
        const s=api.state();
        if(!page.hidden||!s.active||!s.allowed||s.blocked||document.hidden){
            if(manual)hint.textContent='请结束当前操作后重试。';
            return;
        }
        if(manual)choice=true;
        lane=api.begin();
        if(!lane)return;
        decided=true;
        for(const n of Array.from(document.body.children)){
            if(n!==page && !n.inert && n.tagName!=='SCRIPT'){inert.push(n);n.inert=true;}
        }
        const previous=key;
        page.hidden=false;lastList=0;form.hidden=true;input.value='';
        key='';up=false;epoch++;
        title();showList(true);present('');
        view.replaceChildren(element('p','rd-empty','选择一条会话，继续阅读'));
        list.replaceChildren(element('p','rd-empty','正在同步电脑上的会话…'));
        // Restore selection only after a new list from this paired connection.
        resumeKey=previous;
    }
    let resumeKey='';
    function sync(){
        if(queued)return;queued=true;
        Promise.resolve().then(()=>{
            queued=false;
            const s=api.state();
            if(s.owner!==owner){hide(true);owner=s.owner;}
            if(!page.hidden)return;
            entry.hidden=!s.active||!s.available;
            hint.hidden=entry.hidden||s.allowed;
            entry.disabled=!s.allowed;
            hint.textContent=s.allowed?'':'请先在电脑端设置中允许手机使用会话模式。';
            if(s.available && s.active && !s.allowed){purge();owner=s.owner;return;}
            if(!s.active||!s.available||s.blocked||document.hidden)return;
            if(!decided && !document.getElementById('fdl-drawer-layer')?.hidden)return;
            decided=true;
            if(choice??(slot()==='outer-portrait'))open(false);
        });
    }
    function back(){
        if(page.hidden)return false;
        if(document.activeElement===input)input.blur();
        else if(listing && key)showList(false);
        else leave();
        return true;
    }
    window.addEventListener('folddesk:form',e=>{
        if(e.detail?.reload)return;
        choice=null;decided=false;
        if(!page.hidden && slot()!=='outer-portrait'){hide();api.stop();}
        else {size();sync();}
    });
    window.addEventListener('resize',()=>{if(!page.hidden)size();});
    window.visualViewport?.addEventListener('resize',()=>{if(!page.hidden)size();});
    page.addEventListener('keydown',e=>{
        e.stopPropagation();
        if(e.key==='Escape'&&!e.isComposing){e.preventDefault();back();}
    });
    input.addEventListener('compositionstart',()=>{composing=true;buttons();});
    input.addEventListener('compositionend',()=>{composing=false;buttons();});
    input.addEventListener('input',()=>{alerts.delete(key);restoreAlert();buttons();size();});
    view.addEventListener('scroll',()=>{jump.hidden=!locationIn(view);},{passive:true});
    hide(true);sync();
    return {sync,hide,ready,receive,back,revoked};
}
