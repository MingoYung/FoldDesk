import {nativeCall} from './live-native.js';

export function mountPhoneImage(openPanel, closePanel, sendPicture) {
    const card = document.createElement('section');
    card.className = 'fdl-card fdl-card-wide fd-image';
    card.setAttribute('aria-label','图片与视频');
    card.innerHTML = `<div class="fdl-card-head">
      <div class="fdl-card-label-group"><svg class="fdl-card-icon fd-icon" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><use href="#fd-i-image"></use></svg>
      <h3 class="fdl-card-title">图片与视频</h3></div>
      <span class="fd-image-dest"></span></div>
      <div class="fd-image-row">
        <button type="button" class="fdl-btn fdl-btn-surface" id="fd-photo">选择图片</button>
        <button type="button" class="fdl-btn fdl-btn-surface" id="fd-video">选择视频</button>
        <button type="button" class="fdl-btn fdl-btn-surface" id="fd-clip">剪贴板图片</button>
      </div>
      <div class="fd-image-chosen" hidden>
        <div class="fd-image-row"><img alt="待发送的图片"><span class="fd-image-size"></span>
        <button type="button" class="fdl-btn fdl-btn-surface" id="fd-clear">移除</button></div>
        <div class="fd-image-row fd-image-actions">
          <button type="button" class="fdl-btn fdl-btn-primary" data-image="paste">直接粘贴</button>
          <button type="button" class="fdl-btn fdl-btn-surface" data-image="copy">复制到电脑</button>
          <button type="button" class="fdl-btn fdl-btn-surface" data-image="save">保存图片</button>
        </div>
      </div>
      <div id="fd-video-preview" hidden>
        <div class="fd-image-row">
        <svg class="fd-icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><use href="#fd-i-video"></use></svg>
        <strong id="fd-video-size"></strong>
        <button type="button" id="fd-video-clear" class="fdl-btn fdl-btn-surface">移除</button></div>
        <progress id="fd-video-progress" max="100" value="0" aria-label="视频传输进度" hidden></progress>
        <div class="fd-image-row fd-image-actions" id="fd-video-actions">
          <button type="button" class="fdl-btn fdl-btn-primary" data-video="paste">直接粘贴</button>
          <button type="button" class="fdl-btn fdl-btn-surface" data-video="copy">复制到电脑</button>
          <button type="button" class="fdl-btn fdl-btn-surface" data-video="save" id="fd-video-send">仅保存</button>
        </div>
      </div>
      <div class="fd-image-msg" role="status" aria-live="polite"></div>`;
    const $=selector=>card.querySelector(selector);
    let item=null, connected=false, busy=false, destroyed=false, turn=0;
    function paint() {
        card.setAttribute('aria-busy',String(busy));
        const video=item?.kind==='video';
        $('.fd-image-chosen').hidden=!item||video;
        $('#fd-video-preview').hidden=!video;
        $('#fd-video-clear').textContent=busy?'取消发送':'移除';
        $('#fd-video-progress').hidden=!busy;
        $('#fd-video-actions').hidden=busy;
        for (const btn of card.querySelectorAll('button')) {
            btn.disabled=(busy && btn.id!=='fd-video-clear') || ((btn.dataset.image || btn.dataset.video) && (!connected||!item));
        }
    }
    function say(text,error=false) {
        $('.fd-image-msg').textContent=text;
        $('.fd-image-msg').classList.toggle('is-error',error);
    }
    function clear(){
        item=null;
        $('img').removeAttribute('src');
        paint();
    }
    const help='图片和视频都可复制或直接粘贴。视频支持 MP4、MOV、3GP，每段最多 2 GB。打开相册会暂停远控。';
    const videoHelp='原视频含元数据，会保存到电脑「视频 / Fold Desk」。复制会替换剪贴板，直接粘贴还会在当前窗口按 Ctrl+V。';
    function selected(data) {
        if(data?.id && data.kind==='video'){
            item=data;
            $('#fd-video-progress').value=0;
            $('#fd-video-size').textContent='视频  '+(data.bytes<1e6?Math.ceil(data.bytes/1e3)+' KB':(data.bytes/1e6).toFixed(1)+' MB');
            say(connected?videoHelp:'视频已选好，电脑连接后可发送。'); paint();return;
        }
        if(!data?.id||!data.thumb){clear();say(help);return;}
        item=data;
        $('img').src='data:image/jpeg;base64,'+data.thumb;
        $('.fd-image-size').textContent=data.width+' × '+data.height;
        say(connected?'直接粘贴会替换电脑剪贴板，并在当前窗口按 Ctrl+V。保存到「图片 / Fold Desk」。':'已选好图片，电脑连接后可发送。');
        paint();
    }
    async function load(op) {
        const seq=++turn;
        busy=true;paint();
        if(op==='imageClip')say('正在读取剪贴板图片…');
        try{
            const data=await nativeCall(op);
            if(destroyed||seq!==turn)return;
            selected(data);
            if(data?.id && op==='imageStatus'){
                openPanel();
                requestAnimationFrame(()=>card.scrollIntoView({block:'nearest'}));
            }
        }catch(err){
            if(seq!==turn)return;
            clear();
            say(err.message||help,true);
        }finally{if(seq===turn){busy=false;paint();}}
    }
    const status=()=>load('imageStatus');
    window.addEventListener('folddesk:image-ready',status);
    document.addEventListener('visibilitychange',resume);
    function resume(){
        if(document.hidden){++turn;busy=false;clear();say(help);}
        else status();
    }
    $('#fd-photo').onclick=async()=>{
        try{await nativeCall('imageChoose');}
        catch(err){say(err.message,true);}
    };
    $('#fd-video').onclick=async()=>{
        try{await nativeCall('imageVideo');}catch(err){say(err.message,true);}
    };
    window.foldDeskUpload=(id,n)=>{
        if(!busy||item?.id!==id||destroyed)return;
        $('#fd-video-progress').value=n;
        say(n<100?'正在发送 '+n+'% · 请保持应用在前台':'已发送，正在等待电脑校验…');
    };
    for(const btn of card.querySelectorAll('[data-video]'))btn.onclick=async()=>{
        const action=btn.dataset.video;
        if(!connected||busy||item?.kind!=='video')return;
        const seq=++turn;
        busy=true;$('#fd-video-progress').value=0;paint();say('正在准备发送…');
        try{
            const result=await nativeCall('imageSendVideo',{id:item.id,action});
            if(destroyed||turn!==seq)return;
            clear();
            if(action==='save')say('已保存到「视频 / Fold Desk / '+result.name+'」');
            else if(result.clipboard==='pasteRequested'){
                say('视频文件已复制，已向当前窗口发送粘贴指令。');closePanel();
            }else if(result.clipboard==='copied'){
                say(action==='paste'?'视频已复制。为避免粘错，请在目标窗口手动粘贴。':'视频文件已复制到电脑，可在目标窗口粘贴。');
            }else if(result.clipboard==='unavailable'){
                say('未确认复制，剪贴板可能已变化或被占用。原视频已保存到「视频 / Fold Desk / '+result.name+'」。',true);
            }else say('原视频已保存到「视频 / Fold Desk」。请将电脑端更新至 0.6.12 或以上版本再使用复制。',true);
        }catch(err){if(seq===turn)say(err.message||'电脑未确认接收，请重试',true);}
        finally{if(seq===turn){busy=false;paint();}}
    };
    $('#fd-video-clear').onclick=async()=>{
        ++turn;const was=busy;busy=false;clear();
        say(was?'已取消发送。如进度已到 100%，请同时核对电脑。':help);
        await nativeCall('imageClear').catch(()=>{});
    };
    $('#fd-clip').onclick=()=>load('imageClip');
    $('#fd-clear').onclick=async()=>{
        ++turn;clear();say(help);
        await nativeCall('imageClear').catch(()=>{});
    };
    for(const btn of card.querySelectorAll('[data-image]')){
        btn.onclick=async()=>{
            if(!connected || !item || busy)return;
            const action=btn.dataset.image;
            const seq=++turn;
            busy=true;paint();say('正在传到电脑，请保持应用在前台…');
            try{
                const args={action,id:item.id};
                const result=await (sendPicture ? sendPicture(args,pct=>{
                    if(seq===turn)say(pct===100?'正在等待电脑校验图片…':'正在发送图片 '+pct+'%');
                }) : nativeCall('imageSend',args));
                if(destroyed || seq!==turn)return;
                clear();
                if(result.state==='saved')say('已保存到「图片 / Fold Desk / '+result.name+'」');
                else if(result.state==='pasteRequested'){say('已复制图片，并向当前窗口发出粘贴指令');closePanel();}
                else say(action==='paste'?'图片已复制。为避免粘错窗口，请在电脑上手动粘贴。':'已复制到电脑，可在目标窗口粘贴。');
            }catch(err){if(seq===turn)say(err.message||'传图未确认，请先查看电脑。',true);}
            finally{if(seq===turn){busy=false;paint();}}
        };
    }
    say(help);paint();
    setTimeout(()=>{if(!destroyed&&!turn)status();},100);
    return {
        card,
        update(online,name,paired){
            card.hidden=!paired&&!item;
            if(connected!==online&&item&&!busy)say(online&&item.kind==='video'?videoHelp:online?'直接粘贴会替换电脑剪贴板，并在当前窗口按 Ctrl+V。保存到「图片 / Fold Desk」。':'正在等待电脑连接…');
            connected=online;
            $('.fd-image-dest').textContent=online?(name||'当前电脑'):'等待连接';
            paint();
        },
        destroy(){
            destroyed=true;clear();delete window.foldDeskUpload;
            window.removeEventListener('folddesk:image-ready',status);
            document.removeEventListener('visibilitychange',resume);
        }
    };
}
