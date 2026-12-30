import {scoped,slot,slotLabel,slots,replaceProfile} from './form.js';
import {validateLayout} from './keys.js';
import {nativeCall} from './live-native.js';

const libraryKey = 'FoldDesk.schemes.v1';
const previousKey = 'FoldDesk.previousLayout.v1';
const syncKey = 'FoldDesk.syncLayouts.v1';
const locations = {
  portrait: 'FoldDesk.desktop-placement.v1.portrait',
  landscape: 'FoldDesk.desktop-placement.v1.landscape',
  dock: 'FoldDesk.editDock.v1'
};
const keysKey = 'FoldDesk.layout.v1';
const cap = 32;
const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const validName = v => typeof v === 'string' && v.length > 0 && v.length <= 24 &&
  v.trim() === v && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v);
const validTime = t => Number.isSafeInteger(t) && t > 0 && t < 1e13;
const fraction = n => Number.isFinite(n) && n >= 0 && n <= 1;
const point = p => p === null || (p && fraction(p.x) && fraction(p.y) && Object.keys(p).length === 2);
const stamp = t => {
  const d = new Date(t);
  const pad = n => ('0'+n).slice(-2);
  return pad(d.getMonth()+1)+'/'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes());
};
function freshId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => ('0'+n.toString(16)).slice(-2)).join('');
}

// The same allowlist applies to local snapshots, imported files and desktop data.
// A scheme cannot carry a link, pairing identity, program, command or input text.
function checked(doc) {
  const reject = () => {throw Error('这份布局不完整或版本不受支持，当前布局未改动');};
  if (!doc || doc.version !== 1 || Object.keys(doc).length !== 8 || !validId(doc.id) ||
      !validName(doc.name) || !validTime(doc.time) || !Array.isArray(doc.keys) || doc.keys.length > 80) reject();
  const clean = {version:1, id:doc.id, name:doc.name, time:doc.time, keys:[]};
  for (const k of Object.keys(locations)) {
    if (!point(doc[k])) reject();
    clean[k] = doc[k] && {x:doc[k].x,y:doc[k].y};
  }
  for (const row of doc.keys) {
    if (!row || !validName(row.label) ||
        Object.keys(row).some(k => !['keys','label','size','position','opacity'].includes(k)) ||
        ('position' in row && !point(row.position)) ||
        ('size' in row && !(Number.isFinite(row.size) && row.size >= 24 && row.size <= 180)) ||
        ('opacity' in row && !fraction(row.opacity))) reject();
  }
  clean.keys = validateLayout(doc.keys);
  return clean;
}

function snapshot(keys, name) {
  const doc = {version:1,id:freshId(),name,time:Date.now(),keys:validateLayout(keys)};
  for (const [k,store] of Object.entries(locations)) {
    let p = null;
    try {p = JSON.parse(localStorage.getItem(scoped(store)));} catch {}
    doc[k] = point(p) ? p : null;
  }
  return checked(doc);
}

function readLibrary() {
  const data = JSON.parse(localStorage.getItem(libraryKey) || '[]');
  if (!Array.isArray(data) || data.length > cap) throw Error('无法读取手机方案库');
  return data.map(checked);
}
function writeLibrary(list) {
  if (list.length > cap) throw Error('手机已保存 32 个方案，请先删除不用的方案');
  localStorage.setItem(libraryKey,JSON.stringify(list));
}
function saveNew(doc) {
  const list = readLibrary();
  const match = list.find(r => r.id === doc.id);
  if (match) {
    if (JSON.stringify(match) !== JSON.stringify(doc)) throw Error('方案标识冲突，已保留手机原件');
    return;
  }
  writeLibrary([doc,...list]);
}
function apply(doc, current) {
  const data = checked(doc);
  const entries = [[scoped(previousKey), snapshot(current,'上一次布局')],[scoped(keysKey),data.keys]];
  for (const [prop,key] of Object.entries(locations)) entries.push([scoped(key),data[prop]]);
  const undo = entries.map(([key])=>[key,localStorage.getItem(key)]);
  const put = (key,raw) => raw === null ? localStorage.removeItem(key) : localStorage.setItem(key,raw);
  let done = 0;
  try {
    for (const [key,value] of entries) {
      put(key, value === null ? null : JSON.stringify(value));
      done++;
    }
  } catch {
    while (done > 0) put(...undo[--done]);
    throw Error('手机空间不足，已取消应用');
  }
}

export function mountLayouts({current,connected,restored}) {
  const $ = name => document.getElementById('layouts-'+name);
  const dialog = $('dialog'), rows = $('rows'), feedback = $('feedback');
  try { $('sync').checked = localStorage.getItem(syncKey) !== 'off'; } catch {}
  $('sync').onchange = () => {
    try {localStorage.setItem(syncKey,$('sync').checked ? 'on' : 'off');} catch {}
  };
  const online = () => {
    if (!connected()) throw Error('请先直连已配对的电脑');
  };
  let busy = false, pc = false, origin, pending = null, revision = 0;
  function message(text='',error=false) {
    feedback.textContent = text;
    feedback.classList.toggle('is-error',error);
  }
  function run(job) {
    if (busy || !dialog.open) return;
    const ticket = revision;
    busy = true;
    dialog.setAttribute('aria-busy','true');
    message();
    Promise.resolve().then(job).catch(e=>{
      if (dialog.open && ticket===revision) message(e instanceof SyntaxError ? '文件格式不正确' :
          e.name==='QuotaExceededError' ? '手机存储空间不足，原方案已保留' : e.message || '操作未完成',true);
    }).finally(()=>{
      busy=false;
      dialog.removeAttribute('aria-busy');
    });
  }
  function confirm(title, desc, action, job, danger=false) {
    pending = job;
    $('verify').textContent = title;
    $('explain').textContent = desc;
    $('yes').textContent = action;
    $('yes').className = 'pill-btn '+(danger?'pill-danger':'pill-primary');
    $('manage').hidden = true;
    $('confirm').hidden = false;
    $('cancel').focus();
  }
  function cancel() {
    pending=null;
    $('manage').hidden=false;
    $('confirm').hidden=true;
  }
  function button(text,job,kind='surface') {
    const el=document.createElement('button');
    el.type='button';
    el.className='pill-btn pill-'+kind;
    el.textContent=text;
    el.onclick=()=>run(job);
    return el;
  }
  function storageTabs(remote) {
    pc=remote;
    $('pc').setAttribute('aria-pressed',String(remote));
    $('local').setAttribute('aria-pressed',String(!remote));
    $('import').hidden=remote;
    rows.replaceChildren();
  }
  async function backup(doc) {
    online();
    message('正在备份到电脑…');
    const result=await nativeCall('layouts',{op:'put',doc:checked(doc)});
    if(result.saved!==doc.id) throw Error('电脑未确认备份，请稍后重试');
    message('已保存在手机和电脑');
  }
  function addRow(row, remote, previous=false) {
    const count=remote?row.count:row.keys.length;
    if (!validName(row.name) || !validTime(row.time) || !validId(row.id) ||
        !Number.isInteger(count) || count<0 || count>80) throw Error('方案列表无效');
    const entry=document.createElement('div');
    entry.className='scheme-entry';
    const line=document.createElement('div');
    line.className='scheme-line';
    const text=document.createElement('div');
    text.className='scheme-text';
    const title=document.createElement('strong'), meta=document.createElement('span');
    title.textContent=row.name;
    meta.textContent=(previous?'自动保留 · ':'')+count+' 键 · '+stamp(row.time);
    text.append(title,meta);
    const load=async()=>{
      if(!remote) return row;
      online();
      const doc=checked((await nativeCall('layouts',{op:'get',id:row.id})).doc);
      if(doc.id!==row.id || doc.name!==row.name || doc.time!==row.time || doc.keys.length!==count)
        throw Error('电脑备份已变化，请重新查看');
      return doc;
    };
    const use=button(remote||previous?'恢复':'使用',async()=>{
      const target=slot(),token=revision;
      const doc=await load();
      if(!dialog.open || token!==revision || target!==slot())return;
      confirm('使用「'+doc.name+'」？', count+' 个按键和横竖屏桌面位置将一起恢复。当前布局会自动保留为「上一次布局」。','应用方案',()=>{
        if(target!==slot()||token!==revision)throw Error('屏幕已切换，请重新选择');
        apply(doc,current());
        dialog.close();
        restored();
      });
    });
    const more=button('•••',()=>{
      tools.hidden=!tools.hidden;
      more.setAttribute('aria-expanded',String(!tools.hidden));
    },'ghost');
    more.setAttribute('aria-label',row.name+'的更多操作');
    more.setAttribute('aria-expanded','false');
    line.append(text,use,more);
    const tools=document.createElement('div');
    tools.className='scheme-buttons';
    tools.hidden=true;
    if (!remote) tools.append(button('备份到电脑',()=>backup(row)));
    if (remote || previous) tools.append(button('存到手机',async()=>{
      const doc=await load();
      saveNew(doc);
      local();
      message('已加入手机方案');
    }));
    tools.append(button('导出文件',async()=>{
      const doc=await load();
      confirm('导出「'+doc.name+'」？','文件只包含方案名、按键与位置。打开系统文件选择器会暂停远控。','选择位置',async()=>{
        const r=await nativeCall('layoutFile',{doc});
        message(r.cancelled?'已取消导出':'已导出布局文件');
      });
    }));
    if(!previous) tools.append(button('删除',()=>{
      confirm('删除「'+row.name+'」？','仅删除'+(remote?'电脑':'手机')+'上的这一份，当前画面和其他副本会保留。','删除',async()=>{
        if(remote){
          online();
          const r=await nativeCall('layouts',{op:'delete',id:row.id});
          if(r.deleted!==row.id) throw Error('未确认删除，请刷新列表');
          entry.remove();
          if (!rows.childElementCount) empty('电脑还没有备份');
        }else{
          writeLibrary(readLibrary().filter(r=>r.id!==row.id));
          local();
        }
        message('已删除');
      },true);
    },'danger'));
    entry.append(line,tools);
    rows.append(entry);
  }
  function empty(t) {const el=document.createElement('p');el.textContent=t;rows.append(el);}
  function local() {
    storageTabs(false);
    for (const doc of readLibrary()) addRow(doc,false);
    const previous=localStorage.getItem(scoped(previousKey));
    if (previous) addRow(checked(JSON.parse(previous)),false,true);
    if (!rows.childElementCount) empty('保存当前布局后，方案会显示在这里。');
  }
  $('local').onclick=()=>run(local);
  $('pc').onclick=()=>run(async()=>{
    storageTabs(true);
    online();
    message('正在读取电脑备份…');
    const result=await nativeCall('layouts',{op:'list'});
    if (!Array.isArray(result.items)||result.items.length>cap) throw Error('请更新电脑端后重试');
    if (!dialog.open || !pc) return;
    for (const row of result.items) addRow(row,true);
    if (!rows.childElementCount) empty('电脑还没有备份');
    message();
  });
  $('save').onsubmit=event=>{
    event.preventDefault();
    run(async()=>{
      const name=$('name').value.trim()||'布局 '+stamp(Date.now());
      if(!validName(name)) throw Error('请输入 1 至 24 个字符的方案名');
      const doc=snapshot(current(),name);
      saveNew(doc);
      $('name').blur();
      $('name').value='';
      local();
      if ($('sync').checked) {
        try {await backup(doc);}
        catch (e) {message('已存手机。'+e.message+'。稍后点「••• → 备份到电脑」。',true);}
      } else message('已存到手机');
    });
  };
  $('import').onclick=()=>run(()=>{
    confirm('导入布局文件？','请选择 Fold Desk 导出的 JSON。只会加入手机方案，当前画面保持不变。打开文件选择器会暂停远控。','选择文件',async()=>{
      const r=await nativeCall('layoutFile',{});
      if (r.cancelled) return message('已取消导入');
      saveNew(checked(JSON.parse(r.data)));
      local();
      message('已加入手机方案，点「使用」即可应用');
    });
  });
  $('cancel').onclick=()=>{cancel();message();};
  $('yes').onclick=()=>run(async()=>{const job=pending;cancel();if(job)await job();});
  const picker=$('form'),group=$('displays');
  const overwrite=source=>run(()=>{
    const target=slot(),token=revision;
    if(!target || source===target)return;
    confirm(source?'复制到'+slotLabel()+'？':'重置'+slotLabel()+'？',
        (source?'使用'+slotLabel(source)+'的按键、灵敏度和画面偏好。':'恢复默认按键、灵敏度和画面偏好。')+'只修改'+slotLabel()+'，保留其他三套。',
        source?'确认复制':'重置当前',()=>{
          if(token!==revision||target!==slot())throw Error('屏幕已切换，请重新选择');
          localStorage.setItem(scoped(previousKey),JSON.stringify(snapshot(current(),'上一次布局')));
          replaceProfile(source);
          dialog.close();
        },!source);
  });
  $('clone').onclick=()=>overwrite(picker.value);
  $('clear').onclick=()=>overwrite(null);
  window.addEventListener('folddesk:form-leave',()=>{
    revision++;if(dialog.open)dialog.close();
  });
  $('close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{
    revision++;cancel();message();rows.replaceChildren();
    if (origin?.isConnected) origin.focus({preventScroll:true});
  });
  return {
    keepPrevious:()=>localStorage.setItem(scoped(previousKey),JSON.stringify(snapshot(current(),'上一次布局'))),
    open(trigger) {
      origin=trigger;
      $('name').value='';
      $('sub').textContent=(slot()?slotLabel()+' · ':'')+current().length+' 个按键 · '+(slot()?'自动保存':'横竖屏桌面位置 · 工具栏');
      group.hidden=!slot();
      picker.replaceChildren();
      for(const id of slots)if(id!==slot())picker.append(new Option(slotLabel(id),id));
      dialog.showModal();
      try {local();} catch {message('手机方案读取失败，可尝试电脑备份或导入文件',true);}
      $('close').focus();
    }
  };
}

