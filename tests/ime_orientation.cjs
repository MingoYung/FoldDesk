// Offline WebView contract test. The host, IME insets and physical resize are
// simulated. This does not exercise a manufacturer's input method or compositor.
'use strict';
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const path = require('node:path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
if (!process.argv[2]) throw Error('Pass the path to assets/live.html');
const entry = 'https://appassets.androidplatform.net/index.html?live';
const browserPath = process.env.FOLDDESK_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

async function check(browser, cover, nativeInsets) {
  const portrait = cover ? [360,800] : [720,744];
  const landscape = cover ? [800,360] : [784,680];
  const compactHeight = cover ? 177 : 360;
  const dpr = nativeInsets ? 3 : 1;
  const context = await browser.newContext({viewport:{width:portrait[0],height:portrait[1]},
    deviceScaleFactor:dpr, hasTouch:true, isMobile:true, serviceWorkers:'block'});
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(3600);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => route.request().url() === entry ?
        route.fulfill({path:path.resolve(process.argv[2]),contentType:'text/html;charset=utf-8'}) : route.abort());
    await page.addInitScript(() => {
      const put = (key,value) => { if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify(value)); };
      put('FoldDesk.layout.v1',[{label:'键盘',keys:['VirtualKeyboard'],size:68,position:{x:.71,y:.82},opacity:.92}]);
      put('FoldDesk.desktop-placement.v1.portrait',{x:.25,y:.18});
      put('FoldDesk.desktop-placement.v1.landscape',{x:.66,y:.76});
      window.calls = [];
      window.events = [];
      window.FoldDeskNative = {
        call(id,op,data) {
          if (op === 'keyboard') calls.push(JSON.parse(data).show);
          const result = op === 'profile' ? {paired:true,autoConnect:true,name:'工作电脑'} :
            op === 'turboConnect' ? {supported:true} : {};
          setTimeout(() => window.foldDeskNativeReply(id,result,null),1);
        },
        turboSend(data) {events.push(JSON.parse(data)); return true;},
        setVideoViewport(...bounds) {window.currentVideo = bounds;},
        keyTick() {}
      };
    });
    const cdp = await context.newCDPSession(page);
    const ime = async (visible,gap=0) => {
      if (nativeInsets) await page.evaluate(detail => window.dispatchEvent(
          new CustomEvent('folddesk:system-ime',{detail})),{visible,bottomPixels:gap*dpr});
    };
    const resize = async ([width,height]) => {
      await page.setViewportSize({width,height});
      await sleep(110);
    };
    const boot = async () => {
      await page.goto(entry);
      await page.waitForSelector('#app[data-status="connected"]');
      await page.evaluate(() => {
        window.foldDeskTurboMessage({type:'status',bitrateKbps:6000,relativePointer:true});
        window.foldDeskTurboTelemetry({videoWidth:1920,videoHeight:1080,videoFps:55,rttMs:5});
        events.length=0;
      });
      await ime(false);
      await sleep(250);
    };
    const checkMode = async (mode,typing) => {
      const data = await page.evaluate(() => ({
        title:document.title, mode:document.querySelector('#app').dataset.orientation,
        stored:localStorage.getItem('FoldDesk.orientation.v1'),
        open:!document.querySelector('#fdl-ime-bar').hidden, focus:document.activeElement.id,
        rect:window.currentVideo, width:innerWidth, height:innerHeight,
        layout:JSON.parse(localStorage.getItem('FoldDesk.layout.v1')),
        pos:JSON.parse(localStorage.getItem('FoldDesk.desktop-placement.v1.'+document.querySelector('#app').dataset.orientation))
      }));
      assert.equal(data.title,'Fold Desk/4/ready/'+mode);
      assert.equal(data.mode,mode);
      assert.equal(data.stored,mode);
      assert.equal(data.open,typing,JSON.stringify(data));
      if (typing) assert.equal(data.focus,'fdl-ime-textarea');
      assert.equal(data.layout[0].keys[0],'VirtualKeyboard');
      assert.deepEqual(data.pos,mode==='portrait'?{x:.25,y:.18}:{x:.66,y:.76});
      const [x,y,w,h] = data.rect;
      assert.ok(w>0 && h>0 && x>=0 && y>=0 && x+w<=data.width*dpr+1 && y+h<=data.height*dpr+1, JSON.stringify(data));
    };
    const tap = async selector => {
      if(selector.startsWith('#orient-') && !await page.locator(selector).isVisible()) {
        const op=page.locator('#fd-rotate');
        assert.equal(await op.getAttribute('aria-label'),selector.endsWith('landscape')?'切换横屏':'切换竖屏');
        return op.tap();
      }
      return page.locator(selector).tap();
    };
    const keyboard = '.pad-item[data-kind="keyboard"]';
    const keyOffset = () => page.locator(keyboard).evaluate(e =>
      e.getBoundingClientRect().top-document.querySelector('.stage').getBoundingClientRect().top);
    await boot();
    await checkMode('portrait',false);
    const savedY = await keyOffset();
    await tap('#orient-landscape');
    await resize(landscape);
    await checkMode('landscape',false);
    const wideY = await keyOffset();
    await tap(keyboard);
    await ime(true,landscape[1]-compactHeight);
    await resize([landscape[0],compactHeight]);
    await sleep(480);
    await checkMode('landscape',true);
    assert.ok(Math.abs(await keyOffset() - wideY) < 2,'landscape keys drifted');
    assert.deepEqual(await page.evaluate(()=>window.calls),[true]);
    await cdp.send('Input.imeSetComposition',{text:'heng',selectionStart:4,selectionEnd:4});
    await sleep(60);
    assert.deepEqual(await page.evaluate(()=>events),[]);
    await cdp.send('Input.insertText',{text:'横屏输入'});
    await sleep(80);
    assert.deepEqual(await page.evaluate(()=>events.splice(0)),[{type:'text',text:'横屏输入'}]);
    // In the other direction a brief full-height frame must not dismiss typing.
    await cdp.send('Input.imeSetComposition',{text:'zhuan',selectionStart:5,selectionEnd:5});
    await tap('#orient-portrait');
    await ime(false);
    await resize(portrait);
    await sleep(120);
    await ime(true,portrait[1]-(cover?490:423));
    await resize([portrait[0],cover?490:423]);
    await sleep(470);
    await checkMode('portrait',true);
    assert.deepEqual(await page.evaluate(()=>events.splice(0)),[],'composition committed while turning');
    await cdp.send('Input.insertText',{text:'转换'});
    await sleep(95);
    assert.deepEqual(await page.evaluate(()=>events.splice(0)),[{type:'text',text:'转换'}]);
    if (nativeInsets) assert.ok(Math.abs(await keyOffset() - savedY) < 2,'portrait keys drifted');
    assert.deepEqual(await page.evaluate(()=>calls),[true]);
    if (nativeInsets) {
      // A taller window or floating keyboard alone is not a dismissal.
      await ime(true,0);
      await resize(portrait);
      await sleep(250);
      await checkMode('portrait',true);
      await ime(false);
    } else {
      await resize(portrait);
    }
    await sleep(280);
    await checkMode('portrait',false);
    assert.ok(Math.abs(await keyOffset() - savedY) < 2,'portrait layout did not recover');
    assert.deepEqual(await page.evaluate(()=>calls),[true,false]);
    await tap('#orient-landscape');
    await resize(landscape);
    await boot();
    await checkMode('landscape',false);
    await tap(keyboard);
    await ime(true,landscape[1]-compactHeight);
    await resize([landscape[0],compactHeight]);
    await checkMode('landscape',true);
    await tap('#fdl-ime-close-btn');
    await ime(false);
    await resize(landscape);
    await checkMode('landscape',false);
    assert.deepEqual(await page.evaluate(()=>calls),[true,false]);
    assert.deepEqual(await page.evaluate(()=>events),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS',cover?'cover':'unfolded',nativeInsets?'system IME events':'legacy resize');
  } finally {await context.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
  try {
    for (const cover of [false,true]) for (const insets of [true,false]) await check(browser,cover,insets);
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
