'use strict';
// Replay the sequence of events seen by the direct editor. No system input.
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try{
        const {ctx,p,errors}=await open(b,360,780);
        await ready(p);
        await p.evaluate(()=>localStorage.setItem('FoldDesk.layout.v1',JSON.stringify([{label:'键盘',keys:['VirtualKeyboard'],size:68,position:{x:.71,y:.82},opacity:.92}])));
        await p.reload();await ready(p);await p.evaluate(()=>{stat(false); FoldDeskNative.imeLanguage=()=>'zh';});
        await p.locator('.pad-item[data-kind="keyboard"]').tap();
        const result=await p.evaluate(count=>{
            const el=document.querySelector('#fdl-ime-textarea'),pad='\u200b';
            function direct(text,dom,type='insertText'){
                el.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,inputType:type,data:text}));
                el.value=pad+dom;
                el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:type,data:text}));
            }
            function composed(text,dom){
                el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''}));
                el.value=pad+'ni';
                el.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',data:'ni',isComposing:true,bubbles:true}));
                el.value=pad+dom;
                el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:text}));
            }
            let n=0;
            for(let i=0;i<count;i++) {
                const v=['你好','从这里开始','Aword','天气，晴','🙂测试','第'+i+'段'][i%6];
                const first=Array.from(v)[0];
                for(const [commit,text,dom] of [
                    [composed,v,'，'+v],[composed,v,','+v.slice(first.length)],
                    [direct,v,','+v],[direct,v,'，'+v.slice(first.length)],
                    [direct,'，'+v,'，'+v],[direct,',',','],[direct,'，','，'],
                    [composed,'字','，'],[direct,'，,，','，,，'],[direct,v,v]]){
                    sent.length=0;commit(text,dom);
                    const got=sent.filter(m=>m.type==='text').map(m=>m.text).join('');
                    if(got!==text || sent.some(m=>m.type==='keys'))return {n,text,got,dom};
                    n++;
                }
            }
            sent.length=0;
            direct(null,'，粘贴的原文','insertFromPaste');
            direct('，','，'); direct('，','，');
            return {n,tail:sent.filter(m=>m.type==='text').map(m=>m.text).join('')};
        },process.argv.includes('--stress')?200:10);
        if(process.argv.includes('--baseline')){
            assert.equal(result.got,'，你好');
            console.log('REPRO old editor used stale punctuation',result);
        }else{
            assert.equal(result.tail,'，粘贴的原文，，',JSON.stringify(result));
            assert.deepEqual(errors,[]);
            console.log('PASS',result.n,'IME event replays, retained intentional punctuation, paste and repeated commas');
        }
        await ctx.close();
    }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
