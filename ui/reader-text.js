// Conversation text is untrusted. Never interpret HTML, load remote images or navigate.
function node(tag, value, cls) {
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(value!=null)n.textContent=value;
    return n;
}
function inline(n,text){
    let p=0;
    for (const m of text.matchAll(/\x60([^\x60\n]{1,600})\x60|\*\*([^*\n]{1,500})\*\*/g)){
        n.append(text.slice(p,m.index),node(m[1]?'code':'strong',m[1]||m[2]));
        p=m.index+m[0].length;
    }
    n.append(text.slice(p));
}
function content(n,text) {
    const lines=text.split('\n');
    let fence=null,table=null,para=[];
    function flush(){
        if(!para.length)return;
        const p=node('p');
        inline(p,para.join('\n'));n.append(p);para=[];
    }
    for (const line of lines) {
        if(/^\s*\x60\x60\x60/.test(line)){
            flush();table=null;
            if (fence){fence=null;continue;}
            fence=node('pre');n.append(fence);continue;
        }
        if (fence){fence.append(line+'\n');continue;}
        if(/^\s*\|.*\|\s*$/.test(line)){
            flush();
            if(!table){
                const scroller=node('div',null,'rd-table');
                table=node('table');scroller.append(table);n.append(scroller);
            }
            if (/^[\s|:-]+$/.test(line))continue;
            const tr=node('tr');
            for(const item of line.trim().slice(1,-1).split('|').slice(0,24)){
                const c=node(table.rows.length?'td':'th');inline(c,item.trim());tr.append(c);
            }
            table.append(tr);continue;
        }
        table=null;
        const head=line.match(/^#{1,6}\s+(.+)/);
        if(head){flush();const h=node('h3');inline(h,head[1]);n.append(h);}
        else if(!line.trim()) flush();
        else para.push(line.replace(/^[-*] /,'• '));
    }
    flush();
}
export function renderRows(view,rows,source,position){
    const group=document.createDocumentFragment();
    if(!rows.length)group.append(node('p','正在等这条会话的第一条消息','rd-empty'));
    else group.append(node('p','近期对话 · 仅显示提问和回复','rd-note'));
    const seen=new Map();
    for (const row of rows){
        const mine=row.role==='user', text=String(row.text);
        const item=node('article',null,mine?'rd-mine':'rd-reply');
        // Keep a visible paragraph anchored when older messages roll out of the tail.
        let h=0;
        for(const c of text.slice(0,180))h=(Math.imul(h,31)+c.charCodeAt(0))|0;
        const key=row.role+h;
        seen.set(key,(seen.get(key)||0)+1);
        item.dataset.anchor=key+'-'+seen.get(key);
        item.append(node('header',mine?'我':source));
        if(mine)item.append(node('p',text));else content(item,text);
        group.append(item);
    }
    view.replaceChildren(group);
    if(!position)view.scrollTop=view.scrollHeight;
    else {
        const anchor=Array.from(view.children).find(n=>n.dataset.anchor===position.anchor);
        view.scrollTop=anchor?anchor.offsetTop+position.delta:position.y;
    }
}
export function locationIn(view){
    if(view.scrollHeight-view.clientHeight-view.scrollTop<44)return null;
    const first=Array.from(view.children).find(n=>n.dataset.anchor && n.offsetTop+n.offsetHeight>view.scrollTop);
    return {y:view.scrollTop,anchor:first?.dataset.anchor,delta:view.scrollTop-(first?.offsetTop||0)};
}
