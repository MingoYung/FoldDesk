'use strict';
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const out=path.dirname(path.resolve(process.argv[2]));
async function check(browser,w,h){
    const {p,ctx,errors}=await open(browser,w,h);
    try{
        await ready(p);
        await p.evaluate(()=>localStorage.setItem('FoldDesk.layout.v1',JSON.stringify([{label:'键盘',keys:['VirtualKeyboard'],size:68,position:{x:.71,y:.82},opacity:.92}])));
        await p.reload();await ready(p);
        await p.evaluate(()=>{
            stat(false,{standbyV:1});
            window.lang='en';
            FoldDeskNative.imeLanguage=()=>lang;
            window.editor=document.querySelector('#fdl-ime-textarea');
            window.ops=()=>sent.filter(m=>m.type==='text'||m.type==='keys');
            window.computer=()=>ops().reduce((text,m)=>m.type==='text'?text+m.text:
                m.keys.join()==='Backspace'?Array.from(text).slice(0,-1).join(''):text,'');
            window.clear=()=>{sent.length=0};
        });
        const cdp=await ctx.newCDPSession(p);
        const compose=text=>cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
        const commit=text=>cdp.send('Input.insertText',{text});
        const pc=()=>p.evaluate(()=>computer());
        const expect=async text=>assert.equal(await pc(),text,JSON.stringify(await p.evaluate(()=>ops())));
        await p.locator('.pad-item[data-kind="keyboard"]').tap();
        for(const word of ['h','he','hel','hell','hello']){
            await compose(word);
            if(process.argv.includes('--baseline'))console.log('before',word,JSON.stringify(await pc()));
            else await expect(word);
        }
        await commit('hello');
        await expect('hello');
        if(process.argv.includes('--baseline')){console.log('on selection',await pc());return;}
        const keys=()=>p.evaluate(()=>ops());
        const reset=()=>p.evaluate(()=>clear());
        const language=lang=>p.evaluate(tag=>{window.lang=tag},lang);
        const abc=p.locator('#fdl-ime-english');
        assert.deepEqual((await keys()).map(m=>m.text),[...'hello']);
        await commit(' '); await expect('hello ');
        for (const part of ['F','Fo','Fol','Fold','Fol','Fold']) {
            await compose(part); await expect('hello '+part);
        }
        await commit('Fold'); await commit(' Desk-0.6.24!'); await expect('hello Fold Desk-0.6.24!');
        await p.keyboard.press('Backspace'); await expect('hello Fold Desk-0.6.24');
        await reset();
        for(const part of ['t','te','teh'])await compose(part);
        await expect('teh');
        await commit('the');await expect('the');
        await reset();
        await language('zh-CN');
        for(const part of ['n','ni','nih','niha','nihao']){await compose(part);await expect('');}
        await commit('你好'); await expect('你好');
        await commit('A👋，B');await expect('你好A👋，B');
        await language('en-US');
        await compose('A'); await expect('你好A👋，BA');
        await compose('AB'); await expect('你好A👋，BAB');
        await commit('AB');await expect('你好A👋，BAB');
        await reset();
        await language('');
        await compose('pin');await expect('');
        await commit('拼');await expect('拼');
        assert.equal(await abc.getAttribute('aria-pressed'),'false');
        await abc.tap();
        assert.equal(await abc.getAttribute('aria-pressed'),'true');
        assert.equal(await p.evaluate(()=>document.activeElement===editor),true);
        await compose('x'); await expect('拼x');
        await compose('xy'); await expect('拼xy');
        await commit('xy'); await expect('拼xy');
        await p.locator('#fdl-ime-bar').screenshot({path:path.join(out,'keyboard24-'+w+'.png')});
        await abc.tap();
        await compose('zhong');await expect('拼xy');
        await commit('中');await expect('拼xy中');
        await reset();
        // Rapid independent commits and paste should never leak the editor pad.
        await p.keyboard.type('HHttP://localhost:1234/?q=A+B');
        await commit(' + test@example.net 123');
        await expect('HHttP://localhost:1234/?q=A+B + test@example.net 123');
        await reset();
        await p.evaluate(()=>{
            editor.value='abc\u200b';
            editor.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'abc',bubbles:true}));
        });
        await expect('abc');
        await reset();
        await abc.tap();await compose('h');await expect('h');
        await p.locator('#fdl-ime-close-btn').tap();
        await p.locator('.pad-item[data-kind="keyboard"]').tap();
        await expect('h');
        await language('zh');await compose('hao');await expect('h');
        await commit('好');await expect('h好');
        await p.locator('#fdl-ime-combos-btn').click();
        await p.locator('#fdl-ime-mode-btn').click();
        await language('en');await compose('test');await expect('h好');
        await commit('test');await expect('h好');
        await p.keyboard.press('Backspace');
        await p.locator('#fdl-ime-send-btn').tap();await expect('h好tes');
        assert.deepEqual(await p.evaluate(()=>ops().filter(x=>x.text?.includes('\u200b'))),[]);
        console.log('PASS each h/he/hel/hell/hello, commit once, repeated letters, edits, uppercase, punctuation, space, backspace, correction, Chinese, emoji, mixed input, fallback, close, paste, draft');
        assert.deepEqual(errors,[]);
        console.log('PASS keyboard',w,h);
    }finally{await ctx.close();}
}
(async()=>{
    const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try{
        await check(browser,360,780);
        if(!process.argv.includes('--baseline'))await check(browser,720,784);
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
