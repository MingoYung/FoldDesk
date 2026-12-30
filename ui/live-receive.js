import {nativeCall} from './live-native.js';

// Backpressure comes from the Android writer. Never offer a remote path API.
export function inbox(send, ready) {
    let file=null, serial=Promise.resolve(), expiry;
    function report(text, offer=false, done=false) {
        clearTimeout(expiry);
        window.dispatchEvent(new CustomEvent('folddesk:inbox',{detail:{text,offer,done}}));
        if (!done && file) expiry=setTimeout(()=>cancel('接收超时，文件未保存'),offer?85000:24000);
    }
    function cancel(reason='已取消接收') {
        const old=file;
        file=null;
        if(old){
            send({type:'download',op:'cancel',id:old.id});
            if(old.accepted)nativeCall('receiveFile',{op:'cancel',id:old.id}).catch(()=>{});
        }
        report(reason,false,true);
    }
    window.addEventListener('folddesk:session-end',()=>{
        if(file)cancel('直连已结束，未完成的文件已取消');
    });
    function next(item) {
        if(item===file && !send({type:'download',op:'next',id:item.id,at:item.at}))cancel('连接中断，文件未保存');
    }
    async function accept() {
        const item=file;
        if(!item || !item.offered || item.accepted || !ready())return;
        item.accepted=true;
        report('正在保存到下载文件夹…');
        try {
            await nativeCall('receiveFile',{op:'start',id:item.id,name:item.name,size:item.size});
            next(item);
        } catch(err) { if(item===file) cancel(err.message); }
    }
    function receive(p) {
        if(!ready() || !/^[a-f0-9]{32}$/.test(p.id))return;
        if(p.op==='choosing' && !file){
            file={id:p.id,at:0,pending:0};
            report('请在电脑上选择或拖入一个文件');
            clearTimeout(expiry);
            expiry=setTimeout(()=>cancel('选择已超时'),95000);
            return;
        }
        const item=file;
        if(!item || p.id!==item.id)return;
        if(p.op==='cancel' || p.op==='error'){cancel(p.op==='cancel'?'已取消发送':'电脑无法发送这个文件');return;}
        if(p.op==='offer' && !item.offered && Number.isSafeInteger(p.size) && p.size>=0 && p.size<=536870912 &&
                typeof p.name==='string' && p.name.length<=220 && !/[\x00-\x1f/\\\u202a-\u202e\u2066-\u2069]/.test(p.name)){
            Object.assign(item,{offered:true,name:p.name,size:p.size});
            report(p.name+'  ·  '+(p.size<1024?p.size+' B':p.size<1048576?Math.ceil(p.size/1024)+' KB':(p.size/1048576).toFixed(1)+' MB'),true);
            return;
        }
        if(!item.accepted || !['part','end'].includes(p.op) || ++item.pending>8){cancel('接收顺序异常');return;}
        serial=serial.then(async()=>{
            if(file!==item)return;
            const ack=await nativeCall('receiveFile',p);
            if(file!==item)return;
            item.pending--;
            if(p.op==='end'){
                file=null;
                send({type:'download',op:'saved',id:item.id});
                report('校验完成 · 已保存到 下载 / Fold Desk',false,true);
            }else{
                item.at=ack.at;
                if(p.wait){
                    next(item);
                    if(!item.paint || performance.now()-item.paint>350) {
                        item.paint=performance.now();
                        report('正在接收 '+Math.floor(item.at/item.size*100)+'% · '+item.name);
                    }
                }
            }
        }).catch(err=>{if(item===file)cancel(err.message);});
    }
    function open(){
        if(!ready())throw new Error('请先连接电脑');
        if(file)throw new Error('已有文件正在传输');
        if(!send({type:'download',op:'open'}))throw new Error('请检查连接');
    }
    return {receive,accept,cancel,open,busy:()=>!!file};
}
