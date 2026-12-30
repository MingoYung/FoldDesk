'use strict';
const {open,ready,shot}=require('./phone21.cjs');
const {chromium,browserPath,customLayout,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
 const {ctx,p,errors}=await open(b,360,790);
 try{
  await ready(p);
  const seed=customLayout(),forms=['outer-portrait','outer-landscape','inner-landscape','inner-portrait'];
  await p.evaluate(seed=>{
    localStorage.setItem('FoldDesk.layout.v1',JSON.stringify(seed));
    window.shape='outer';FoldDeskNative.screenForm=()=>shape;
    window.change=id=>{
        const [s,axis]=id.split('-');
        if(shape!==s||!document.querySelector('#app').dataset.form){
            window.shape=s;window.dispatchEvent(new Event('folddesk:display'));
        }
        document.getElementById('orient-'+axis).click();
    };
    window.read=(id,field='layout.v1')=>localStorage.getItem('FoldDesk.form.1.'+id+'.'+field);
    stat(false,{standbyV:1,harnessV:1,readerAllowed:false});
  },seed);
  const change=async id=>{
    await p.evaluate(id=>change(id),id);
    assert.equal(await p.getAttribute('#app','data-form'),id);
  };
  for(const [i,id] of forms.entries()){
    await change(id);
    assert.deepEqual(JSON.parse(await p.evaluate(id=>read(id),id)),seed);
    const value=structuredClone(seed);value[0].label='图'+i;value[0].opacity=.55+i*.1;
    await p.evaluate(({id,value,i})=>{
       localStorage.setItem('FoldDesk.form.1.'+id+'.layout.v1',JSON.stringify(value));
       if(i%2===0)document.getElementById('toggle-keys-btn').click();
    },{id,value,i});
  }
  for(let i=0;i<60;i++){
    const id=forms[i%4];await change(id);
    assert.equal(await p.getAttribute('#app','data-keys-hidden'),i%2===0?'true':'false');
    assert.equal(await p.evaluate(id=>JSON.parse(read(id))[0].label,id),'图'+i%4);
  }
  await change(forms[0]);await p.setViewportSize({width:360,height:310});await delay(350);
  assert.equal(await p.getAttribute('#app','data-form'),forms[0]);
  await p.setViewportSize({width:360,height:790});await delay(340);
  const edit=async()=>{await p.click('#edit-mode-btn');await p.click('#dock-layouts');await p.waitForSelector('#layouts-form');};
  await edit();
  await p.selectOption('#layouts-form',forms[2]);await delay(300);await shot(p,'forms34');
  await p.click('#layouts-clone');await p.click('#layouts-yes');await delay(300);
  assert.equal(await p.evaluate(id=>JSON.parse(read(id))[0].label,forms[0]),'图2');
  await p.click('#dock-layouts');await p.click('#layouts-clear');await p.click('#layouts-yes');await delay(300);
  assert.equal(await p.evaluate(id=>read(id),forms[0]),null);
  await p.click('#dock-layouts');await p.click('#layouts-clear');await change(forms[3]);
  assert.ok(await p.isHidden('#layouts-yes'));
  assert.equal(await p.evaluate(id=>JSON.parse(read(id))[0].label,forms[3]),'图3');
  assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('FoldDesk.layout.v1'))),seed);
  assert.ok(await p.isHidden('#fd-reader'));assert.deepEqual(errors,[]);
  console.log('PASS four profiles: 60 changes, migration, independent keys/opacity/visibility, IME resize, copy, reset, stale confirm, opted out');
 }catch(e){await shot(p,'forms-fail');throw e;}
 finally{await ctx.close();await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
