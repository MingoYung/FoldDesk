import {glyph} from './glyph.js';
// Fold Desk 0.6.2 — Independent Mobile UI Module for Harness Task Progress Notifications
// Strictly DOM API + textContent only; plain text rendering, zero link execution, zero credential storage.
import {nativeCall} from './live-native.js';

const STATE_META = {
  connected: {label: '接收中', tone: 'direct'},
  starting: {label: '启动中', tone: 'pending'},
  reconnecting: {label: '等待直连恢复', tone: 'champagne'},
  permission_needed: {label: '需通知权限', tone: 'error'},
  vpn_blocked: {label: 'VPN 已阻断', tone: 'error'},
  revoked: {label: '授权已撤销', tone: 'error'},
  unpaired: {label: '未配对', tone: 'neutral'},
  stopped: {label: '已关闭', tone: 'neutral'},
  error: {label: '异常已停', tone: 'error'},
};

const EVENT_LABEL = {
  start: '开始',
  ask: '需要回复',
  progress: '进展',
  done: '完成',
  fail: '异常或取消',
};

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') node.className = value;
      else if (key === 'text') node.textContent = String(value);
      else if (key === 'hidden') node.hidden = Boolean(value);
      else if (key === 'disabled') node.disabled = Boolean(value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }
  return node;
}

function formatTime(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

// Report known blocks separately from battery-management advice. No inference
// that being managed by Android by itself means a notification was lost.
function diagnosis(s) {
  const active=s.running || s.wanted;
  if(!s.canPostTasks){
    if(s.blockReason==='channel_blocked' || !s.channelEnabled)
      return ['channel','任务通知渠道已关闭','请开启「电脑任务进度通知」。只开后台接收状态，任务提醒仍然不会显示。','打开任务通知设置'];
    return ['notifications',s.permissionGranted?'系统通知已关闭':'需要通知权限',
      '请在系统中允许 Fold Desk 发送通知，返回后会自动复查。'+(!active?'再点「开启」接收任务提醒。':''),'打开通知设置'];
  }
  if(!active)return s.decided ? null : ['setup','任务通知尚未开启','想在切到后台后收到电脑提醒，请点上方「开启」，再选择提醒时机。',''];
  if(s.restricted)return ['app','后台活动受限','请在应用信息的电池或耗电管理中允许后台活动。','查看应用信息'];
  if(s.limited && s.metered!==false)return ['data','后台流量受限','当前网络开启了流量节省。请允许 Fold Desk 在后台使用流量。','查看后台流量设置'];
  if(s.postFailed)return ['channel','手机未确认显示','手机收到过任务，但系统未确认显示。请检查通知渠道，再点「测试手机通知」。','查看任务通知设置'];
  if(s.quiet)return ['channel','任务通知为静默','任务可能只显示在通知栏。需要声音或振动时，请检查此渠道的提醒方式。','查看声音和振动'];
  if(!s.running)return ['retry','接收服务未运行','请检查系统是否允许后台活动，然后重新启动接收。','重新启动接收'];
  if(s.state==='vpn_blocked')return ['offline','通知网络受限','通知接收已暂停。请检查当前网络是否允许直连。',''];
  if(s.stalled || (s.state==='reconnecting' && !s.lastPollOkAtMs))
    return ['offline','任务通知等待重连',s.detail && s.state==='reconnecting' ? s.detail :
      '超过 55 秒没有收到电脑回执，正在重连。请检查电脑和手机的网络。',''];
  if(s.huawei && s.optimized)return ['guide','检查华为后台设置','锁屏后漏提醒时，在系统设置搜索「应用启动管理」，找到 Fold Desk。若有「自动管理」，关闭后允许后台活动，并按需允许自启动和关联启动。','查看应用信息'];
  return null;
}

export function mountNoticeCard(container,openNotice) {
  if (!container) {
    return {setPaired() {}, refresh() {}, destroy() {}};
  }

  let destroyed = false;
  let busy = false;
  let switching = false;
  let refreshVersion = 0;
  let retryAfter=0, retryTimer=0, pendingPoll=null;
  let knownPaired = false;
  let pollTimer = 0;
  let errorText = '';
  let latestIssue=null, reminderTimer=0;
  const seen=new Set();
  const openAlert=el('button',{type:'button',id:'fd-open-reminder'});
  const hideAlert=el('button',{type:'button','aria-label':'暂时收起通知提醒'},[glyph('x','',16)]);
  const reminder=el('aside',{id:'fd-notice-reminder',role:'status',hidden:true},[openAlert,hideAlert]);
  const bar=document.querySelector('.topbar');
  const status=bar?.querySelector('.status-pill');
  const warning=el('span',{className:'sr-only',text:'任务通知权限需要检查',hidden:true});
  status?.append(warning);
  function dismiss(){
    reminder.hidden=true;
    clearTimeout(reminderTimer);
  }
  const review=()=>{dismiss();openNotice?.();};
  openAlert.addEventListener('click',review);
  hideAlert.addEventListener('click',dismiss);
  // A separate flex row leaves HUD and recording controls inside the stage.
  if (bar) bar.after(reminder);
  else document.body.prepend(reminder);
  function remind(issue,eligible){
    const key=issue?.[0];
    const blocked=eligible && (key==='channel'||key==='notifications');
    warning.hidden=!blocked;
    status?.toggleAttribute('data-notice-blocked',!!blocked);
    if(!key || !eligible || document.hidden){dismiss();return;}
    if(reminder.dataset.key===key && !reminder.hidden)return;
    dismiss();
    if(seen.has(key))return;
    const storage='FoldDesk.notice.hint.'+key;
    try {
      if(Date.now()<Number(localStorage.getItem(storage)))return;
      localStorage.setItem(storage,String(Date.now()+(key==='guide'?86400000:600000)));
    }catch{}
    seen.add(key);
    reminder.dataset.key=key;
    openAlert.replaceChildren(issue[1]+'　查看',glyph('chevr','',16));
    reminder.hidden=false;
    reminderTimer=setTimeout(dismiss,12000);
  }

  let snapshot = {
    running: false,
    state: 'stopped',
    detail: '手机能直连电脑时就可以接收提醒。',
    events: ['done'],
    paired: false,
    permissionGranted: true,
    systemNotificationsEnabled: true,
    channelEnabled: true,
    canPostTasks: true,
    blockReason: '',
    receivedCount: 0,
    recent: [],
  };

  const badgeDotEl = el('span', {className: 'fdl-badge-dot', 'aria-hidden': 'true'});
  const badgeTextEl = el('span', {text: '已关闭'});
  const badgeEl = el('span', {id: 'fdl-notice-badge', className: 'fdl-badge', 'data-fdl-tone': 'neutral'}, [
    badgeDotEl,
    badgeTextEl,
  ]);

  const detailEl = el('p', {id: 'fdl-notice-detail', className: 'fdl-note', text: snapshot.detail});
  const boundaryEl = el('p', {
    className: 'fdl-note',
    text: 'Fold Desk 靠手机后台联网收取提醒。若接收服务被系统暂停，恢复后才能补收电脑仍保留的消息。请检查系统是否允许通知、锁屏显示、后台活动和后台流量。华为手机可搜索「应用启动管理」，关闭自动管理后勾选允许后台活动、自启动和关联启动。熄屏后断网可检查「休眠时始终保持网络连接」。请同时核对下方勾选的提醒时机。强行停止应用后需重新打开。',
  });
  const filters = el('div', {className:'fd-notice-options', role:'group', 'aria-label':'提醒时机，可多选'});
  const push=el('button',{type:'button',className:'fd-switch',role:'switch','aria-label':'华为系统推送',hidden:true});
  const pushTag=el('span',{className:'fd-notice-inactive',text:'未生效',hidden:true});
  const pushInfo=el('p',{className:'fdl-note',hidden:true});
  push.addEventListener('click',()=>void chooseEvent(null,true));
  const away=el('button',{type:'button',className:'fd-switch',role:'switch','aria-label':'外网状态提醒'});
  away.addEventListener('click',()=>void chooseEvent(null));
  const filterButtons = new Map();
  for (const [key,label] of [['ask','提问与确认'],['fail','异常或取消'],['done','完成'],['start','开始'],['progress','进度']]) {
    const button = el('button',{type:'button',className:'fd-notice-option','data-event':key,'aria-pressed':'false'}, [
      el('span',{'aria-hidden':'true'},[glyph('check','',16)]),label
    ]);
    button.addEventListener('click',()=>void chooseEvent(key));
    filterButtons.set(key,button);
    filters.append(button);
  }
  const permAlertEl = el('p', {
    id: 'fdl-notice-perm-alert',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });
  const errorEl = el('p', {
    id: 'fdl-notice-error',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });

  const toggleBtn = el('button', {
    id: 'fdl-notice-toggle-btn',
    type: 'button',
    role: 'switch',
    'aria-checked': 'false',
    'aria-label': '后台接收任务通知',
    className: 'fd-notice-switch fd-switch',
  });

  const refreshBtn = el('button', {
    id: 'fdl-notice-refresh-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-surface fdl-btn-compact',
    text: '刷新状态',
  });

  const testBtn=el('button',{id:'fdl-test-notice',type:'button',className:'fdl-btn fdl-btn-surface fdl-btn-compact',text:'测试手机通知'});
  async function settings(target) {
    if(busy || !window.confirm('打开系统设置会暂时断开远控并停麦。返回后会重新检查设置。继续吗？'))return;
    try {await nativeCall('noticeSettings',{target});}
    catch(err){errorText=err.message||'请到系统设置中搜索 Fold Desk';render();}
  }
  const fix=el('button',{type:'button',id:'fd-notice-fix',className:'fdl-btn fdl-btn-surface',hidden:true});
  fix.addEventListener('click',()=>{
    const target=latestIssue?.[0];
    if(target==='retry')void toggle(true);
    else if(target)void settings(target==='guide'?'app':target);
  });
  const battery=el('button',{type:'button',className:'fdl-btn fdl-btn-surface fdl-btn-compact',text:'应用与后台权限'});
  battery.addEventListener('click',()=>void settings('app'));
  const channel=el('button',{type:'button',className:'fdl-btn fdl-btn-surface fdl-btn-compact',text:'通知声音与振动'});
  channel.addEventListener('click',()=>void settings('channel'));
  const power=el('button',{type:'button',className:'fdl-btn fdl-btn-surface fdl-btn-compact',text:'电池优化设置'});
  power.addEventListener('click',()=>void settings('power'));
  const diagnostic=el('p',{id:'fdl-notice-check',className:'fdl-note'});
  const result=el('p',{hidden:true,className:'fdl-note',role:'status'});
  const clearBtn = el('button', {
    id: 'fdl-notice-clear-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact',
    text: '清空记录',
    hidden: true,
  });

  const recentListEl = el('div', {
    id: 'fdl-notice-recent',
    className: 'fdl-profile-box',
    hidden: true,
  });

  const row=(...children)=>el('div',{className:'fd-state-row'},children);
  const noticeSummary=el('span',{className:'fd-state-value'});
  const hostTime=el('time');
  const hostRow=row(el('strong',{text:'主机直连'}),noticeSummary,hostTime);
  const pushState=el('span',{className:'fd-state-value'});
  const explain=el('button',{type:'button',className:'fd-text-btn',text:'详情','aria-expanded':'false'});
  const pushStateRow=row(el('strong',{text:'华为兜底'}),pushState,explain);
  const trouble=el('span',{className:'fd-state-value'});
  const diagnosisRow=row(el('strong',{text:'诊断'}),trouble,fix);
  const pushRow=el('div',{className:'fd-channel fd-push-row'},[
    el('div',{},[el('strong',{text:'华为系统推送'}),pushTag,el('p',{text:'发送令牌和通用提示，不含会话标题、短号和聊天正文'})]),push
  ]);
  const recentBar=el('div',{className:'fd-notice-when'},[el('strong',{text:'最近提醒'}),clearBtn]);
  const receipt=el('p',{id:'fd-push-receipt',hidden:true,className:'fdl-note'});
  const pushHelp=el('div',{id:'fd-push-help',hidden:true},[pushInfo,receipt,
    el('p',{className:'fdl-note',text:'开启后，华为接收推送令牌与通用提示，不含聊天正文、会话标题或短号。电脑未配置时，先在电脑上完成华为推送配置。'})]);
  explain.setAttribute('aria-controls',pushHelp.id);
  explain.onclick=()=>{
    pushHelp.hidden=!pushHelp.hidden;
    explain.setAttribute('aria-expanded',String(!pushHelp.hidden));
    explain.textContent=pushHelp.hidden?'详情':'收起';
  };
  const cardEl = el('section', {
    id: 'fdl-notice-card',className:'fdl-card fdl-card-wide','aria-label':'电脑任务进度通知接收'
  }, [
    el('div',{className:'fd-receive'},[
      el('div',{},[el('h3',{text:'后台接收'}),el('p',{text:'切到其他应用后仍接收任务提醒'})]),badgeEl,toggleBtn
    ]),
    errorEl,
    el('div',{className:'fd-health'},[hostRow,pushStateRow,pushHelp,diagnosisRow]),
    el('div',{className:'fd-notice-when'},[el('strong',{text:'何时提醒'}),el('span',{text:'可多选'})]),
    filters,
    el('div',{className:'fd-channels'},[
      el('div',{className:'fd-channel'},[el('div',{},[el('strong',{text:'外网状态提醒'}),el('p',{text:'加密传送应用名、会话标题、短号和状态'})]),away]),
      pushRow
    ]),
    recentBar,recentListEl,diagnostic,
    el('div',{className:'fd-notice-tools'},[refreshBtn,testBtn]),result,
    el('details',{className:'fd-notice-help'},[
      el('summary',{text:'收不到后台提醒？'}),detailEl,permAlertEl,boundaryEl,
      el('p',{className:'fdl-note',text:'外网提醒需要启用外网直连，不传聊天正文。服务商可见连接时间和公网 IP。'}),
      el('div',{className:'fd-notice-tools'},[battery,channel,power])])
  ]);
  let lastList='';
  function renderRecent(list) {
    const items=Array.isArray(list)?list.slice(0,6):[];
    const key=JSON.stringify(items);
    if(key===lastList)return;
    lastList=key;
    recentBar.hidden=!items.length;
    recentListEl.replaceChildren();
    recentListEl.hidden = items.length === 0;
    clearBtn.hidden = items.length === 0;
    for (const item of items.slice(0, 6)) {
      if (!item || typeof item !== 'object') continue;
      const ev = EVENT_LABEL[item.event] || '进展';
      const pct = Number.isInteger(item.progress) ? ` ${item.progress}%` : '';
      const timeStr = formatTime(item.receivedAtMs);
      const status = el('span',{className:'fdl-notice-event',text:ev+pct});
      if (item.event==='ask' || item.event==='fail') status.dataset.event=item.event;
      if (/^[0-9A-F]{8}$/.test(item.sessionCode) && ['Codex','Antigravity'].includes(item.source)) {
        recentListEl.appendChild(el('div',{className:'fdl-notice-session'},[
          el('div',{className:'fdl-notice-heading'},[
            status, el('div',{className:'fdl-profile-val fdl-profile-val-sans',text:String(item.title || item.sessionTitle || item.source).slice(0,120)}),
          ]),
          el('div',{className:'fdl-notice-meta'},[
            el('span',{className:'fdl-notice-code',text:'#'+item.sessionCode}),
            el('span',{className:'fdl-notice-time',text:timeStr}),
          ]),
        ]));
        continue;
      }
      const automatic = /^fd-[a-f0-9]{32}$/.test(item.taskId) && ['Codex','Antigravity'].includes(item.source);
      const head = String(item.title || '').trim();
      const subParts = [];
      if (!automatic && item.stage) subParts.push(`阶段：${String(item.stage)}`);
      if (item.taskId && !item.sessionCode) subParts.push(automatic ? '任务 ' + item.taskId.slice(3,9) : `任务：${String(item.taskId)}`);
      if (item.body) subParts.push(String(item.body).replace(/\s+/g, ' ').slice(0, 90));
      const row = el('div',{className:'fdl-notice-session'},[
        el('div',{className:'fdl-notice-heading'},[
          status, el('span',{className:'fdl-profile-val fdl-profile-val-sans',text:head}),
        ]),
        el('div',{className:'fdl-notice-meta'},[
          el('span',{text:subParts.join(' · ')}),
          el('span',{className:'fdl-notice-time',text:timeStr}),
        ]),
      ]);
      recentListEl.appendChild(row);
    }
  }

  function render() {
    if (destroyed) return;
    const paired = Boolean(snapshot.paired || knownPaired);
    const running = Boolean(snapshot.running);
    const enabled = running || snapshot.wanted;
    const meta = STATE_META[snapshot.state] || STATE_META.stopped;

    badgeEl.setAttribute('data-fdl-tone', meta.tone);
    badgeTextEl.textContent = meta.label;
    detailEl.textContent = snapshot.state==='connected' ? snapshot.detail :
      snapshot.state==='stopped' ?
      '退出远控后只收任务提醒。点通知查看记录，不会自动连接桌面。' : snapshot.detail || '未开启任务通知接收。';

    for (const [key,button] of filterButtons) {
      button.disabled = !paired || busy;
      button.setAttribute('aria-pressed', String(snapshot.events.includes(key)));
    }
    push.hidden=pushInfo.hidden=!snapshot.pushAvailable;
    pushTag.hidden=push.hidden || !snapshot.pushOn || snapshot.pushState!=='not_configured';
    push.disabled=busy||!paired||(!snapshot.pushOn&&(!snapshot.wanted||!snapshot.canPostTasks));
    pushRow.hidden=pushStateRow.hidden=!snapshot.pushAvailable;
    push.setAttribute('aria-checked',String(!!snapshot.pushOn));
    const hint={ready:'已绑定。直连 6 秒未确认时，电脑会请求华为代发通用提醒。',expired:'绑定已过期，等待连通电脑后续期。',registering:'等待电脑确认。',not_configured:'电脑端尚未配置华为推送。',
      mismatch:'手机与电脑的应用配置不匹配。',unavailable:'华为推送暂不可用，直连仍可接收。'};
    pushInfo.textContent=snapshot.pushOn?(hint[snapshot.pushState]||'正在向华为申请设备令牌…'):
      ((!snapshot.wanted||!snapshot.canPostTasks)?'请先开启任务通知。':'')+
      '直连未确认时，华为可代发完成、失败和待确认提醒。';
    away.disabled=busy||!paired;
    away.setAttribute('aria-describedby','fdl-notice-check');
    away.setAttribute('aria-checked',String(!!snapshot.away));
    toggleBtn.disabled = busy || (!paired && !enabled);
    toggleBtn.dataset.pending=String(!!enabled && (!running || !snapshot.canPostTasks));
    toggleBtn.setAttribute('aria-checked', enabled ? 'true' : 'false');
    toggleBtn.setAttribute('aria-busy',String(switching));
    toggleBtn.title=switching?'切换中':enabled?(running && snapshot.canPostTasks?'已开启':'待恢复'):paired?'开启':'请先配对';

    testBtn.disabled = busy || !running || !snapshot.canPostTasks;
    const when=ms=>ms ? new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '暂无';
    diagnostic.textContent='上次连通电脑 '+when(snapshot.lastPollOkAtMs)+' · 本次收到 '+(snapshot.receivedCount||0)+' 条';
    latestIssue=paired ? diagnosis(snapshot) : null;
    if(snapshot.lastVia)diagnostic.textContent+=' · 最近通过'+snapshot.lastVia+'送达';
    if(snapshot.backgroundCheck)diagnostic.textContent+='。'+snapshot.backgroundCheck+'。';
    if(snapshot.limited)diagnostic.textContent+=' · 已开启流量节省';
    if(snapshot.optimized)diagnostic.textContent+=' · 受电池优化管理';
    if(snapshot.away && snapshot.discovery===false)diagnostic.textContent+=' · 外网提醒还需在连接中开启外网直连';
    cardEl.setAttribute('aria-busy',String(!!busy));
    const asking=pendingPoll!==null;
    refreshBtn.disabled = busy || performance.now()<retryAfter;
    refreshBtn.setAttribute('aria-busy',String(asking));
    refreshBtn.textContent=asking?'正在刷新…':'刷新状态';
    clearBtn.disabled = busy;
    const issue=latestIssue;
    if(issue && !['guide','setup'].includes(issue[0])) {
      badgeEl.setAttribute('data-fdl-tone',issue[0]==='offline'?'pending':'champagne');
      badgeTextEl.textContent=issue[0]==='offline'?'等待重连':issue[0]==='channel'?'检查渠道':issue[0]==='notifications'?'需权限':'需检查';
    }
    detailEl.hidden=!!issue && (issue[0]==='offline'||!snapshot.canPostTasks||!running);
    permAlertEl.hidden=!issue;
    const tip=issue ? issue[1]+'。'+issue[2] : '';
    if(permAlertEl.textContent!==tip)permAlertEl.textContent=tip;
    permAlertEl.classList.toggle('fd-notice-advice',['guide','setup'].includes(issue?.[0]));
    fix.hidden=!issue?.[3];fix.disabled=busy;
    fix.textContent=issue?.[3]||'';
    power.hidden=!snapshot.optimized;
    const online=enabled && running && snapshot.canPostTasks && snapshot.state==='connected' && !snapshot.stalled;
    hostRow.firstChild.textContent=online && snapshot.detail?.startsWith('外网')?'外网连接':'主机直连';
    hostRow.dataset.tone=online?'ok':enabled?'warn':'idle';
    noticeSummary.textContent=online?'正常 · 本次收到 '+(snapshot.receivedCount||0)+' 条':badgeTextEl.textContent;
    hostTime.textContent=snapshot.lastPollOkAtMs?new Date(snapshot.lastPollOkAtMs).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}):'';
    const bound=snapshot.pushOn && snapshot.pushState==='ready' && snapshot.canPostTasks && enabled;
    const pending=snapshot.pushOn&&!bound;
    const failed=snapshot.pushResult==='declined'||snapshot.pushResult==='unavailable';
    pushStateRow.dataset.tone=bound&&!failed?'ok':pending||failed?'warn':'idle';
    pushState.textContent=!snapshot.pushOn?'未开启':bound?'电脑已绑定':snapshot.pushState==='not_configured'?'未生效 · 电脑端未配置':(hint[snapshot.pushState]||'等待设备注册');
    push.dataset.pending=String(!!pending);
    pushRow.classList.toggle('fd-inactive',!!pending);
    if(snapshot.pushState==='not_configured'&&snapshot.pushOn){pushState.textContent='电脑端尚未配置华为推送';pushInfo.textContent='开启电脑端支持后再刷新任务通知。';}
    else if (pending && (!enabled || !snapshot.canPostTasks))pushState.textContent='等待恢复任务通知';
    receipt.hidden=true;
    if(snapshot.pushOn && snapshot.pushAvailable && enabled && snapshot.canPostTasks && snapshot.pushResult) {
      const age=snapshot.pushAge;
      const when=age<60?'刚刚':age<3600?Math.floor(age/60)+' 分钟前':Math.floor(age/3600)+' 小时前';
      const detail=snapshot.pushResult==='accepted'?'华为已受理，手机是否显示仍需核实':
        snapshot.pushResult==='declined'?'华为未受理，保留直连补送':'未收到华为确认，保留直连补送';
      receipt.hidden=false;
      receipt.textContent='上次代发 · '+when+'，'+detail+'。'+(snapshot.pushCode?'返回码 '+snapshot.pushCode:'');
      if(failed && bound)pushState.textContent='已绑定 · 上次代发异常';
    }
    diagnosisRow.hidden=!issue;
    diagnosisRow.dataset.tone='warn';
    trouble.textContent=issue?.[1] || '';
    trouble.title=tip;
    if (issue?.[3])fix.textContent=issue[0]==='retry'?'重试':'去设置';
    cardEl.toggleAttribute('data-attention',!!(pending&&snapshot.pushAvailable)||!!(issue&&!['guide','setup'].includes(issue[0])));
    remind(issue,!!snapshot.paired && (enabled || !snapshot.decided));

    if (errorText) {
      errorEl.textContent = errorText;
      errorEl.hidden = false;
    } else {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }

    renderRecent(snapshot.recent);
  }

  function applySnapshot(next) {
    if (!next || typeof next !== 'object') return;
    snapshot = {
      events: Array.isArray(next.events) && next.events.length ? next.events : ['done'],
      limited:next.limited===true,optimized:next.optimized===true,metered:next.metered,
      restricted:next.restricted===true,quiet:next.quiet===true,huawei:next.huawei===true,
      postFailed:next.postFailed===true,stalled:next.stalled===true,discovery:next.discovery,
      wanted:next.wanted===true,decided:next.decided!==false,
      away: next.away===true,
      pushAvailable: next.pushAvailable===true, pushOn: next.pushOn===true, pushState: next.pushState,
      pushAge:Number.isInteger(next.pushAge) && next.pushAge>=0 ? next.pushAge : 0,
      pushCode:typeof next.pushCode==='string' && /^[0-9]{8}$/.test(next.pushCode) ? next.pushCode : '',
      pushResult:['accepted','declined','unavailable'].includes(next.pushResult) ? next.pushResult : '',
      running: Boolean(next.running),
      state: typeof next.state === 'string' ? next.state : 'stopped',
      detail: typeof next.detail === 'string' ? next.detail : snapshot.detail,
      paired: Boolean(next.paired),
      permissionGranted: next.permissionGranted !== false,
      systemNotificationsEnabled: next.systemNotificationsEnabled !== false,
      channelEnabled: next.channelEnabled !== false,
      canPostTasks: next.canPostTasks !== false,
      blockReason: typeof next.blockReason === 'string' ? next.blockReason : '',
      lastPollOkAtMs: Number(next.lastPollOkAtMs)||0,
      receivedCount: Number(next.receivedCount) || 0,
      lastVia: typeof next.lastVia==='string'?next.lastVia:'',
      backgroundCheck: typeof next.backgroundCheck==='string'?next.backgroundCheck:'',
      recent: Array.isArray(next.recent) ? next.recent : [],
    };
    knownPaired = snapshot.paired;
    if(pendingPoll) {
      if(!snapshot.paired || !snapshot.wanted || !snapshot.canPostTasks){
        pendingPoll=null;
        result.hidden=true;
      } else if(snapshot.lastPollOkAtMs && snapshot.lastPollOkAtMs!==pendingPoll.last) {
        pendingPoll=null;
        result.textContent='已收到电脑的新回应。';
      } else if(performance.now()-pendingPoll.start>27000) {
        pendingPoll=null;
        result.textContent='暂未收到电脑的新回应，后台会继续尝试。';
      }
    }
    render();
  }

  async function chooseEvent(key,changePush=false) {
    if (destroyed || busy) return;
    const events = new Set(snapshot.events);
    if (key!==null) { if (events.has(key)) events.delete(key); else events.add(key); }
    if (!events.size) {
      errorText = '请保留至少一种提醒。如需全部暂停，可关闭任务通知。';
      render();
      return;
    }
    ++refreshVersion;
    busy = true;
    errorText = '';
    result.hidden = true;
    render();
    try {
      const prefs={events:[...events],away:key===null&&!changePush?!snapshot.away:snapshot.away};
      if(changePush)prefs.push=!snapshot.pushOn;
      const saved = await nativeCall('noticePrefs',prefs);
      if (!Array.isArray(saved?.events) || !saved.events.length) throw new Error('请更新 Fold Desk 手机端');
      if (!destroyed) applySnapshot(saved);
    } catch (err) {
      errorText = err?.message || '设置未保存，请重试';
    } finally {
      busy = false;
      render();
    }
  }

  async function refresh(manual=false) {
    if (destroyed || busy || !window.FoldDeskNative) return;
    const retry=manual===true && snapshot.paired && snapshot.wanted && snapshot.canPostTasks;
    if(retry) {
      const now=performance.now();
      if(now<retryAfter)return;
      retryAfter=now+5000;
      pendingPoll={last:snapshot.lastPollOkAtMs,start:now};
      result.hidden=false;
      result.textContent='正在向电脑请求最新提醒…';
      window.clearTimeout(retryTimer);
      retryTimer=window.setTimeout(()=>{if(!destroyed)render();},5050);
      render();
    }
    const version = ++refreshVersion;
    try {
      const data = await nativeCall('noticeStatus',retry?{refresh:true}:{});
      if (destroyed || busy || version!==refreshVersion) return;
      errorText = '';
      applySnapshot(data);
    } catch (err) {
      if (destroyed || busy || version!==refreshVersion) return;
      if(pendingPoll){pendingPoll=null;result.hidden=true;}
      errorText = err && err.message ? String(err.message).slice(0, 120) : '当前版本未接入通知原生接口';
      render();
    }
  }

  async function toggle(retry=false) {
    if (destroyed || busy) return;
    switching = busy = true;
    ++refreshVersion;
    errorText = '';
    render();
    try {
      const op = !retry && (snapshot.running || snapshot.wanted) ? 'noticeDisable' : 'noticeEnable';
      const data = await nativeCall(op);
      if (destroyed) return;
      applySnapshot(data);
    } catch (err) {
      if (destroyed) return;
      errorText = err && err.message ? String(err.message).slice(0, 120) : '切换任务通知状态失败';
    } finally {
      switching = busy = false;
      render();
    }
  }

  async function clearHistory() {
    if (destroyed || busy) return;
    busy = true;
    render();
    try {
      const data = await nativeCall('noticeClear');
      if (!destroyed) applySnapshot(data);
    } catch (err) {
      if (!destroyed) errorText = err && err.message ? String(err.message).slice(0, 120) : '无法清空通知记录';
    } finally {
      busy = false;
      render();
    }
  }

  testBtn.addEventListener('click', async () => {
    if (busy) return;
    pendingPoll=null;
    busy=true;render();result.hidden=false;result.textContent='正在检查手机通知…';
    try {
      await nativeCall('noticeTest');
      result.textContent='手机系统已接收本地测试。电脑任务送达情况请看最近记录。';
    } catch (e) { result.textContent=e.message || '请检查系统通知权限'; }
    finally { busy=false;render(); }
  });
  toggleBtn.addEventListener('click', () => { void toggle(); });
  refreshBtn.addEventListener('click', () => { void refresh(true); });
  clearBtn.addEventListener('click', () => { void clearHistory(); });

  const onVisibility = () => {
    if (document.hidden || destroyed) {dismiss();return;}
    void refresh();
    nativeCall('noticeReturn').then(r=>{if(!destroyed && r?.reopen)review();}).catch(()=>{});
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('folddesk:foreground',onVisibility);
  pollTimer = window.setInterval(() => {
    if (!document.hidden && !destroyed && !busy) void refresh();
  }, 4500);

  container.appendChild(cardEl);
  render();
  onVisibility();

  return {
    setPaired(value) {
      knownPaired = Boolean(value);
      if (!knownPaired && snapshot.paired) {
        snapshot.paired = false;
        snapshot.running = false;
        snapshot.state = 'unpaired';
        snapshot.recent = [];
      }
      render();
      void refresh();
    },
    refresh,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      window.clearInterval(pollTimer);
      window.clearTimeout(retryTimer);
      window.removeEventListener('folddesk:foreground',onVisibility);
      dismiss();reminder.remove();
      warning.remove();status?.removeAttribute('data-notice-blocked');
      document.removeEventListener('visibilitychange', onVisibility);
      if (cardEl.parentNode) cardEl.parentNode.removeChild(cardEl);
    },
  };
}
