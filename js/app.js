// Fallback: stubs for todo module functions (overwritten when todomodule.js loads)
(function(){
  var _todoStub = function(){};
  var _todoAsyncStub = async function(){};
  var fns = [
    'renderTodo','renderTodoCalendar','loadTodos','openTodoModal','closeTodoModal',
    'saveTodo','openTodoDetail','closeTodoDetail','completeTodo','deleteTodo',
    'toggleTodoSubtask','switchTodoView','switchTodoFilter','addSubtask','renderProject','loadProjects','openProjectModal','closeProjectModal','saveProject','openProjectDetail','closeProjectDetail',
    'removeSubtask','updateSubtaskText','todoCalPrev','todoCalNext',
    'selectTodoCalDay','onTodoFab','formatDueDate','getDueClass'
  ];
  fns.forEach(function(fn){
    if(typeof window[fn] === 'undefined'){
      window[fn] = fn.startsWith('load') || fn === 'saveTodo' || fn === 'completeTodo' || fn === 'deleteTodo' ? _todoAsyncStub : _todoStub;
    }
  });
})();

// app.js - App Init, Core Render, Pull-to-Refresh, Events
let items=[], expenses=[];
let currentStatusFilter='全部',currentCatFilter='全部';
// 虚拟商品文件夹（v3.2.9）：服务商筛选 + 折叠状态持久化 + 搜索自动展开去重
let currentVirtualVendor='全部';
let virtualFolderOpen=false;
try{virtualFolderOpen=localStorage.getItem('purchase_virtual_open')==='1'}catch(e){}
let virtualAutoMatchCount=0;
let batchMode=false,selectedIds=new Set();
let currentTab=localStorage.getItem('activeTab')||'purchase';
let logDateState=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
let expenseViewMode='week';
let currentWeekFilter=-1;
let calYear, calMonth;
let calSelectedDate=null;


// ===== Pull-to-Refresh & Swipe =====
let ptrRefreshing=false,ptrStartY=0,ptrDist=0,isPulling=false;
let swipeEl=null,swipeStartX=0,swipeStartY=0,isSwiping=false,swipeDelta=0;
// ===== Auth =====
let isLoadingData=false;

// ===== Card Swipe =====
function setupSwipe(){
  document.addEventListener('touchstart',e=>{
    const card=e.target.closest('.swipe-card')||e.target.closest('.card[data-type]');
    if(!card)return;
    // 不拦截按钮点击
    if(e.target.closest('button')||e.target.closest('.card-checkbox'))return;
    swipeEl=card;
    swipeStartX=e.touches[0].clientX;
    swipeStartY=e.touches[0].clientY;
    isSwiping=false;
    swipeDelta=0;
    card.classList.add('swiping');
  },{passive:true});
  document.addEventListener('touchmove',e=>{
    if(!swipeEl)return;
    const dx=e.touches[0].clientX-swipeStartX;
    const dy=e.touches[0].clientY-swipeStartY;
    // 判断方向，只在水平滑动时拦截
    if(!isSwiping&&Math.abs(dy)>Math.abs(dx)){swipeEl.classList.remove('swiping');swipeEl=null;return}
    isSwiping=true;
    swipeDelta=Math.max(-120,Math.min(80,dx));
    swipeEl.style.transform=`translateX(${swipeDelta}px)`;
  },{passive:true});
  document.addEventListener('touchend',async()=>{
    if(!swipeEl)return;
    swipeEl.classList.remove('swiping');
    const card=swipeEl;
    swipeEl=null;
    if(!isSwiping){return}
    isSwiping=false;
    const id=card.dataset.id;
    const type=card.dataset.type; // 'purchase' or 'expense'
    if(swipeDelta<-80){
      // 左滑 → 删除
      card.style.transform='translateX(-100%)';
      card.style.opacity='0';
      card.style.transition='all .25s ease';
      setTimeout(async()=>{
        if(type==='expense') await delExpense(id);
        else await delItem(id);
      },250);
    }else if(swipeDelta>60){
      // 右滑改状态是旧 items 模型；需求卡已不参与 swipe，这里仅兜底
      card.style.transform='translateX(0)';
      toast('请进需求详情操作');
    }else{
      card.style.transform='translateX(0)';
    }
  });
}
function showSkeleton(){
  isLoadingData=true;
  const el=document.getElementById(currentTab==='purchase'?'list':currentTab==='expense'?'expenseContent':'statsContent');
  if(!el)return;
  if(currentTab==='purchase') el.innerHTML=skelCards(5);
  else if(currentTab==='expense') el.innerHTML=skelStats()+skelCards(4);
  else el.innerHTML=skelStats()+skelCards(3);
}
async function autoPromptNotification(){
  try{
    if(!('Notification' in window)||!('PushManager' in window)||!('serviceWorker' in navigator))return;
    const standalone=(typeof navigator.standalone==='boolean')?navigator.standalone:window.matchMedia('(display-mode: standalone)').matches;
    if(!standalone)return;
    if(Notification.permission==='denied')return;
    const reg=await navigator.serviceWorker.ready;
    if(!reg.pushManager)return;
    const sub=await reg.pushManager.getSubscription().catch(function(){return null});
    if(sub){
      if(!localStorage.getItem('webpush_on')){
        try{
          var r=await fetch(API_BASE+'/api/push/subscribe',{
            method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+getPin()},
            body:JSON.stringify({subscription:sub.toJSON()})
          });
          if(r.ok)localStorage.setItem('webpush_on','1');
        }catch(e){}
      }
      return;
    }
    if(Notification.permission!=='granted'){
      var perm=await Notification.requestPermission();
      if(perm!=='granted')return;
    }
    if(typeof _urlB64ToUint8==='undefined'||typeof WEBPUSH_VAPID_PUBLIC==='undefined')return;
    var newSub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:_urlB64ToUint8(WEBPUSH_VAPID_PUBLIC)});
    var r2=await fetch(API_BASE+'/api/push/subscribe',{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+getPin()},
      body:JSON.stringify({subscription:newSub.toJSON()})
    });
    if(r2&&r2.ok){localStorage.setItem('webpush_on','1');toast('🔔 已开启系统通知')}
  }catch(e){console.log('autoPromptNotification:',e.message)}
}
function setupPullToRefresh(){
  // iOS 风：悬浮圆徽章，拖动 1:1 跟手，无过渡拖动 / 松手回弹有过渡
  var pullIndicator=document.createElement('div');
  pullIndicator.id='pullIndicator';
  pullIndicator.style.cssText='position:fixed;top:0;left:0;right:0;height:0;z-index:9999;pointer-events:none;transform:translateY(-70px);transition:transform .4s cubic-bezier(.25,.46,.54,1.02)';
  pullIndicator.innerHTML=
    '<div class="ptr-badge" style="position:absolute;top:calc(12px + env(safe-area-inset-top,0px));left:50%;margin-left:-19px;width:38px;height:38px;border-radius:50%;background:var(--card,#fff);box-shadow:0 3px 12px rgba(0,0,0,.14);display:flex;align-items:center;justify-content:center;border:1px solid var(--border,#e2e8f0)">'
    +'<svg class="ptr-arrow" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="color:var(--muted,#8e8e93);transition:color .15s"><path d="M12 5v14M5 12l7 7 7-7"/></svg>'
    +'<div class="ptr-ring" style="display:none;width:18px;height:18px;border:2.5px solid var(--border,#e2e8f0);border-top-color:var(--pri,#6366f1);border-radius:50%;animation:ptr-spin .7s linear infinite"></div>'
    +'<svg class="ptr-check" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="display:none;color:var(--green,#10b981)"><path d="M20 6L9 17l-5-5"/></svg>'
    +'</div>';
  document.body.appendChild(pullIndicator);
  var badge=pullIndicator.querySelector('.ptr-badge');
  var arrow=pullIndicator.querySelector('.ptr-arrow');
  var ring=pullIndicator.querySelector('.ptr-ring');
  var check=pullIndicator.querySelector('.ptr-check');

  var THRESHOLD=80;       // 触发下拉刷新的拖动距离
  var MAXPULL=90;

  function blockedByUI(){
    if(document.querySelector('.overlay.active,.modal-overlay.active,.todo-detail-overlay.active,.settings-overlay.active'))return true;
    return false;   // 2026-10-17 修复：此前错误地禁用了待办/项目/统计页的下拉刷新
  }
  function setState(s){
    arrow.style.display=s==='pull'||s==='ready'?'':'none';
    ring.style.display=s==='loading'?'':'none';
    check.style.display=s==='done'?'':'none';
    badge.style.borderColor=s==='ready'?'var(--green,#10b981)':'var(--border,#e2e8f0)';
  }

  var startY=0,dist=0,active=false;

  function onMove(clientY){
    if(!active||ptrRefreshing)return;
    dist=Math.max(0,clientY-startY);
    if(dist<15)return;                      // 小幅移动不弹指示器（防误触）
    if(document.getSelection&&document.getSelection().toString())return;  // 正在选文字不触发
    // 拖动阶段：关掉过渡，1:1 跟手
    pullIndicator.style.transition='none';
    var pull=Math.min(dist*0.55,MAXPULL);
    pullIndicator.style.transform='translateY('+ (pull-40) +'px)';
    var deg=Math.min(dist/THRESHOLD*180,180);   // 到阈值恰好 180°（箭头朝上）
    arrow.style.transform='rotate('+deg+'deg)';
    var ready=dist>=THRESHOLD;
    arrow.style.color=ready?'var(--green,#10b981)':(deg>90?'var(--pri,#6366f1)':'var(--muted,#8e8e93)');
    setState(ready?'ready':'pull');
    // 越过阈值轻微放大反馈
    badge.style.transform=ready?'scale(1.08)':'scale(1)';
  }
  async function onRelease(){
    if(!active)return;
    active=false;
    if(dist>=THRESHOLD&&!ptrRefreshing){
      ptrRefreshing=true;
      pullIndicator.style.transition='transform .3s ease';
      pullIndicator.style.transform='translateY(12px)';   // 锁定在顶部
      badge.style.transform='scale(1)';
      setState('loading');
      try{ await loadAll(); }catch(e){ console.error('PTR load error',e); }
      setState('done');
      setTimeout(function(){
        pullIndicator.style.transition='transform .35s ease';
        pullIndicator.style.transform='translateY(-70px)';
        setTimeout(function(){setState('pull');ptrRefreshing=false;arrow.style.transform='';},360);
      },600);
    }else{
      pullIndicator.style.transition='transform .3s ease';
      pullIndicator.style.transform='translateY(-70px)';
      badge.style.transform='scale(1)';
      setTimeout(function(){arrow.style.transform='';},300);
    }
    dist=0;
  }
  function startPull(clientY){
    if(window.scrollY>5||ptrRefreshing||blockedByUI())return;
    startY=clientY;dist=0;active=true;
  }

  // ---- 触摸（手机）----
  document.addEventListener('touchstart',function(e){startPull(e.touches[0].clientY)},{passive:true});
  document.addEventListener('touchmove',function(e){if(active)onMove(e.touches[0].clientY)},{passive:true});
  document.addEventListener('touchend',function(){if(active)onRelease()});

  // ---- 鼠标（电脑）----
  document.addEventListener('mousedown',function(e){
    if(e.button!==0)return;
    if(e.target&&e.target.closest&&e.target.closest('input,textarea,select,[contenteditable]'))return;
    startPull(e.clientY);
  });
  document.addEventListener('mousemove',function(e){
    if(!active)return;
    if(Math.abs(e.clientY-startY)>3)onMove(e.clientY);
  });
  document.addEventListener('mouseup',function(){if(active)onRelease()});
}
// ===== 静默刷新：无变动零打扰，有变动自动更新（手机/电脑通用）=====
var _silentBusy=false,_lastSilentAt=0;
function _snap(){return JSON.stringify([items||[],expenses||[],
  (typeof needsList!=='undefined'?needsList:[]),
  (typeof todoList!=='undefined'?todoList:[]),(typeof projectList!=='undefined'?projectList:[]),
  (typeof getBudgets==='function'?getBudgets():{})])}
async function silentRefresh(force){
  if(_silentBusy)return false;
  if(!force&&Date.now()-_lastSilentAt<30000)return false;  // 30s 节流
  if(!getPin||!getPin())return false;
  _silentBusy=true;_lastSilentAt=Date.now();
  try{
    var snap=_snap();
    // allSettled：单个接口超时/失败不拖累其它模块刷新
    await Promise.allSettled([
      api('GET').then(function(r){if(r&&!r.error&&Array.isArray(r))items=r}),
      expenseApi('GET').then(function(r){if(r&&!r.error&&Array.isArray(r))expenses=r}),
      // 采购主数据也参与静默刷新：否则另一台设备/MCP 改完，本机列表和统计一直显示旧值
      (typeof loadNeeds==='function'?loadNeeds().then(function(r){
        if(Array.isArray(r)){needsList=r;try{setCachedData('needs',r)}catch(e){}}
      }):Promise.resolve()),
      (typeof loadTodos==='function'?loadTodos():Promise.resolve()),
      (typeof loadProjects==='function'?loadProjects():Promise.resolve())
    ]);
    var changed=_snap()!==snap;
    if(changed){
      try{setCachedData('items',items);setCachedData('expenses',expenses)}catch(e){}
      if(typeof render==='function'){try{render()}catch(e){}}
      window._lastAllAt=Date.now();
    }
    return changed;
  }catch(e){console.log('silentRefresh:',e&&e.message);return false}
  finally{_silentBusy=false}
}
// 自动刷新：回到窗口 / 页面可见时静默比对；前台每 2 分钟轻量轮询（有变动才动界面）
(function setupAutoRefresh(){
  function maybe(){ if(document.hidden)return; silentRefresh(); }
  document.addEventListener('visibilitychange',function(){if(!document.hidden)maybe()});
  window.addEventListener('focus',maybe);
  setInterval(function(){if(!document.hidden)silentRefresh();},120000);
})();
// 电脑端手动刷新按钮（🔄）
async function manualRefresh(){
  var b=document.getElementById('refreshBtn');
  if(!b||b.dataset.busy)return;
  b.dataset.busy='1';b.classList.add('spinning');
  try{
    var changed=await silentRefresh(true);
    if(changed)toast('数据已更新');
    // 无变动：静默结束，不打扰
  }finally{
    b.classList.remove('spinning');delete b.dataset.busy;
  }
}
// ===== 周报/月报：拉取 + 专属界面 + 每期只弹一次 =====
function fetchReportPeriod(tok,period){
  return fetch(API_BASE+'/api/push/report?mine=1&period='+period,{headers:{'Authorization':'Bearer '+tok}})
    .then(function(r){return r&&r.json?r.json():null})
    .then(function(j){return (j&&j.report)||null})
    .catch(function(){return null});
}
function fetchMyReport(){
  if(window._myReportPromise)return window._myReportPromise; // 每会话只拉一次
  window._myReport=null;
  window._myReports={weekly:null,monthly:null};
  function go(tok){
    return Promise.all([fetchReportPeriod(tok,'weekly'),fetchReportPeriod(tok,'monthly')])
      .then(function(pair){
        window._myReports={weekly:pair[0]||null,monthly:pair[1]||null};
        window._myReport=pair[0]||pair[1]||null;
        return window._myReports;
      });
  }
  var pin=getPin();
  if(!pin){window._myReportPromise=Promise.resolve(null);return window._myReportPromise;}
  window._myReportPromise=go(pin).then(function(res){
    if(res&&(res.weekly||res.monthly))return res;
    return refreshAccessToken().then(function(t){return t?go(t):null});
  });
  return window._myReportPromise;
}
function openReportModal(period){
  var r=(period&&window._myReports&&window._myReports[period])||window._myReport;
  if(!r||!r.data){return}
  var d=r.data;
  var box=document.getElementById('reportBody');
  if(!box)return;
  var W=d.period==='weekly'?'周报':'月报';
  var bigW=(d.label||'');
  var deltaColor=d.deltaGood===true?'var(--green)':d.deltaGood===false?'var(--red)':'var(--muted)';
  var gt=new Date(d.generatedAt+8*3600000);
  var gts=String(gt.getUTCMonth()+1).padStart(2,'0')+'-'+String(gt.getUTCDate()).padStart(2,'0')+' '+String(gt.getUTCHours()).padStart(2,'0')+':'+String(gt.getUTCMinutes()).padStart(2,'0');
  var html='';
  html+='<div style="text-align:center;padding:14px 0 4px">';
  html+='<div style="font-size:13px;font-weight:700;color:var(--muted);letter-spacing:2px">📊 '+W+'</div>';
  html+='<div style="font-size:13px;color:var(--muted);margin-top:6px">'+esc(d.rangeText||'')+'</div>';
  html+='<div style="font-size:14px;color:var(--muted);margin-top:16px">'+bigW+'支出</div>';
  html+='<div class="report-hero-num" style="margin-top:4px">¥'+Number(d.total||0).toLocaleString('zh-CN')+'</div>';
  html+='<div style="margin-top:8px;font-size:14px;font-weight:700;color:'+deltaColor+'">较'+esc(d.prevLabel||'')+' '+esc(d.deltaText||'')+'</div>';
  html+='</div>';
  var specialCell = Number(d.special||0);
  html+='<div class="report-cells" style="margin:14px 0'+(specialCell?';grid-template-columns:repeat(4,1fr)':'')+'">';
  html+='<div class="report-cell"><div style="font-size:11px;color:var(--muted)">采购</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">¥'+Number(d.buy||0).toLocaleString('zh-CN')+'</div></div>';
  html+='<div class="report-cell"><div style="font-size:11px;color:var(--muted)">记账</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">¥'+Number(d.exp||0).toLocaleString('zh-CN')+'</div></div>';
  if(specialCell){
    html+='<div class="report-cell"><div style="font-size:11px;color:var(--muted)">特批</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">¥'+specialCell.toLocaleString('zh-CN')+'</div></div>';
  }
  html+='<div class="report-cell"><div style="font-size:11px;color:var(--muted)">笔数</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">'+Number(d.count||0)+'</div></div>';
  html+='</div>';
  if(d.topDay){
    html+='<div style="display:flex;align-items:center;gap:10px;background:var(--card);border-radius:14px;padding:12px 14px;box-shadow:var(--shadow-1);margin-bottom:12px">';
    html+='<span style="font-size:20px">🏆</span>';
    html+='<div style="flex:1"><div style="font-size:12px;color:var(--muted)">最高一天</div><div style="font-size:14px;font-weight:700">'+esc(d.topDay.text||'')+'</div></div>';
    html+='<div class="a-num" style="font-size:17px;font-weight:800">¥'+Number(d.topDay.val||0).toLocaleString('zh-CN')+'</div>';
    html+='</div>';
  }
  if(d.budget&&d.budget.total>0){
    var pct=Math.min(Number(d.budget.pct||0),100);
    var bc=pct>90?'var(--red)':pct>70?'var(--orange)':'var(--green)';
    var b=d.budget;
    var bSub='可用池 ¥'+Number(b.available||0).toLocaleString('zh-CN')
      +' · 一般已用 ¥'+Number(b.generalUsed||0).toLocaleString('zh-CN');
    if(Number(b.fixed||0)>0)bSub+=' · 扣固定 ¥'+Number(b.fixed).toLocaleString('zh-CN');
    if(Number(b.installment||0)>0)bSub+=' · 扣分期 ¥'+Number(b.installment).toLocaleString('zh-CN');
    if(Number(b.special||0)>0)bSub+=' · 特批 ¥'+Number(b.special).toLocaleString('zh-CN');
    html+='<div style="background:var(--card);border-radius:14px;padding:14px;box-shadow:var(--shadow-1);margin-bottom:12px">';
    html+='<div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px"><span style="color:var(--muted)">一般预算 ¥'+Number(b.total).toLocaleString('zh-CN')+'</span><span style="font-weight:700;color:'+bc+'">一般已用 '+d.budget.pct+'%</span></div>';
    html+='<div style="font-size:11px;color:var(--muted);margin-bottom:8px">'+bSub+'</div>';
    html+='<div style="height:8px;background:rgba(120,120,128,.14);border-radius:4px;overflow:hidden"><div style="width:'+pct+'%;height:100%;background:'+bc+';border-radius:4px"></div></div>';
    html+='</div>';
  }
  if(d.topCats&&d.topCats.length){
    var maxCat=Math.max.apply(null,d.topCats.map(function(c){return c[1]}).concat([1]));
    html+='<div style="background:var(--card);border-radius:14px;padding:14px;box-shadow:var(--shadow-1);margin-bottom:12px">';
    html+='<div style="font-size:13px;color:var(--muted);margin-bottom:10px">支出分类</div>';
    var _repYm='';
    try{
      var _gt=new Date(Number(d.generatedAt||Date.now())+8*3600000);
      _repYm=_gt.getUTCFullYear()+'-'+String(_gt.getUTCMonth()+1).padStart(2,'0');
      // 月报 label 形如「10月」，优先用 label 所在年份+月；generatedAt 已是生成时（次月1日）
      if(d.period==='monthly'&&d.label){
        var _lm=/^(\d{1,2})月$/.exec(String(d.label));
        if(_lm&&typeof openStatsCatDetail==='function'){
          // 生成日在次月，label 月 = 生成月-1（若 label 是上月）
          var _m=Number(_lm[1]); var _y=_gt.getUTCFullYear();
          if(_gt.getUTCMonth()+1!==_m){ if(_m===12&&_gt.getUTCMonth()+1===1)_y=_gt.getUTCFullYear()-1; }
          _repYm=_y+'-'+String(_m).padStart(2,'0');
        }
      }
    }catch(_e){}
    d.topCats.forEach(function(c){
      var w=Math.max(Math.round(c[1]/maxCat*100),4);
      var _can=(typeof openStatsCatDetail==='function');
      var _cls=_can?' report-cat-row is-clickable':' report-cat-row';
      var _click=_can?(' data-cat=\"'+escAttr(c[0])+'\" data-month=\"'+_repYm+'\" onclick=\"openStatsCatDetail(this.dataset.cat,this.dataset.month)\"'):'';
      html+='<div class="'+_cls+'"'+_click+'><span class="report-cat-name">'+esc(c[0])+'</span><div class="report-cat-track"><div class="report-cat-fill" style="width:'+w+'%"></div></div><span class="report-cat-val">¥'+Number(c[1]).toLocaleString('zh-CN')+'</span></div>';
    });
    html+='</div>';
  }
  html+='<div style="text-align:center;font-size:11px;color:var(--muted);margin:4px 0 12px">'+gts+' 生成</div>';
  html+='<button class="a-btn a-btn-primary a-btn-block" style="min-height:48px;font-size:16px" onclick="closeReportModal()">好的</button>';
  box.innerHTML=html;
  document.getElementById('reportOverlay').classList.add('active');
}
function closeReportModal(){
  var o=document.getElementById('reportOverlay');
  if(o)o.classList.remove('active');
}
// 每期只自动弹一次：localStorage 记录已看的 generatedAt
var _reportPopupSession=false;
function maybeShowReportPopup(){
  if(_reportPopupSession)return;
  _reportPopupSession=true;
  fetchMyReport().then(function(res){
    try{
      var reps=[];
      if(res&&res.weekly)reps.push(res.weekly);
      if(res&&res.monthly)reps.push(res.monthly);
      if(!reps.length&&res&&res.data)reps.push(res); // 兼容旧返回
      if(!reps.length)return;
      var newest=reps[0];
      reps.forEach(function(x){if(Number((x.data&&x.data.generatedAt)||0)>Number((newest.data&&newest.data.generatedAt)||0))newest=x});
      var key='report_seen_'+(newest.data.period||'weekly');
      var seen=parseInt(localStorage.getItem(key)||'0',10)||0;
      var should=Number(newest.data.generatedAt)>seen;
      reps.forEach(function(x){ // 两张卡片都标记已读，避免下次再弹旧的那张
        try{
          var k='report_seen_'+(x.data.period||'weekly');
          var old=parseInt(localStorage.getItem(k)||'0',10)||0;
          var g=Number(x.data.generatedAt)||0;
          if(g>old)localStorage.setItem(k,String(g));
        }catch(e){}
      });
      if(should){ setTimeout(function(){openReportModal(newest.data.period)},600); } // 等首帧画完再弹
    }catch(e){}
  });
}

async function cleanupOrphanExpenses(){
  // 已停用：旧版「采购自动记账」早已停止生成新行，历史迁移也已完成。
  // 继续按备注关键字删除会误删用户自己写的含「[采购]/[分期]」的账目（数据丢失），
  // 因此不再自动清理；如确实有历史重复行，应由用户确认后手动删除。
  return;
}
// Cache helpers
function getCachedData(key){try{var s=localStorage.getItem('cache_'+key);if(!s)return null;var d=JSON.parse(s);return d.v}catch(e){return null}}  // 永不过期SWR：任何时间打开都秒开，后台静默校验新数据
function setCachedData(key,val){try{localStorage.setItem('cache_'+key,JSON.stringify({t:Date.now(),v:val}))}catch(e){}}

async function loadAll(){
  window._lastAllAt=Date.now();
  var _dbg=document.getElementById("debugBanner");
  function _log(m){console.log("LOADALL:",m);if(_dbg){_dbg.style.display="block";_dbg.innerHTML+="<div style=\"border-bottom:1px solid rgba(255,255,255,.3);padding:2px 0\">"+m+"</div>"}}
  _log("Starting loadAll, pin="+(getPin()?"YES":"NO"));

  // Stale-while-revalidate: 缓存秒开（7天有效），后台校验，仅真首次冷启动见骨架
  var ci=getCachedData('items'),ce=getCachedData('expenses'),ct=getCachedData('todos'),cp=getCachedData('projects'),cn=getCachedData('needs');
  var renderedFromCache=false;
  if(cn&&Array.isArray(cn)){needsList=cn;_log("Using cached needs: "+cn.length)}
  if(ci&&ce){items=ci;expenses=ce;if(ct)todoList=ct;if(cp&&typeof projectList!=='undefined')projectList=cp;_log("Using cached data: "+ci.length+" items, "+ce.length+" expenses");try{switchTab(currentTab)}catch(ex){} renderedFromCache=true}
  else if(!(items&&items.length)&&!(expenses&&expenses.length)){showSkeleton()}
  var preSnap=_snap();

  try{
    _log("Fetching critical (items+expenses+needs)...");
    // allSettled：任一接口异常不影响其它模块使用已返回的数据
    const settled=await Promise.allSettled([api("GET"),expenseApi("GET"),needsApi("GET","/needs")]);
    var r=settled[0].status==='fulfilled'?settled[0].value:{error:'fetch_failed'},
        e=settled[1].status==='fulfilled'?settled[1].value:{error:'fetch_failed'},
        nd=settled[2].status==='fulfilled'?settled[2].value:{error:'fetch_failed'};
    if(r && !r.error && Array.isArray(r)){items=r;setCachedData('items',r);_log("Items loaded: "+r.length)}
    else{_log("Items result: "+JSON.stringify(r).substring(0,200))}
    if(e && !e.error && Array.isArray(e)){expenses=e;setCachedData('expenses',e);_log("Expenses loaded: "+e.length)}
    else{_log("Expenses result: "+JSON.stringify(e).substring(0,200))}
    // needs 新模块；仅「端点不存在」（旧 server/飞书后端）才用 items 合成伪需求兜底。
    // 瞬时 5xx/超时保留缓存或现值，避免把降级数据当成真实采购写进 needsList。
    if(nd&&Array.isArray(nd)){needsList=nd;setCachedData('needs',nd);_log("Needs loaded: "+nd.length)}
    else if(needEndpointMissing(nd)){needsList=needsFromItems(r&&r.error?items:r);_log("Needs fallback from items: "+needsList.length)}
    else{_log("Needs load failed: "+JSON.stringify(nd).substring(0,200));if(!Array.isArray(needsList))needsList=[]}
    isLoadingData=false;
    // 关键数据到齐即可首绘（骨架/缓存路径按需），不等待办/项目/预算
    var postCritical=_snap();
    if(!renderedFromCache||postCritical!==preSnap){try{switchTab(currentTab)}catch(ex){_log("RENDER ERROR: "+ex.message)}}
    if(window.splashReady)window.splashReady();
  }catch(ex){console.error("loadAll fetch error:", ex);_log("FETCH ERROR: "+ex.message);isLoadingData=false;
    if(!renderedFromCache){try{switchTab(currentTab)}catch(e2){}}
    if(window.splashReady)window.splashReady();}  // 离线兜底：展示空态而非卡在骨架

  try{
    await Promise.allSettled([
      loadBudgetFromServer().catch(function(err){_log("budget error: "+err.message);return null}),
      loadTodos().catch(function(err){_log("todo err: "+err.message);return null}),
      (typeof loadProjects==='function'?loadProjects():Promise.resolve()).catch(function(e){_log("projects err: "+e.message)}),
      // 特殊净现金：只进合计展示（getBudgetPool 同步读缓存）；当月 + 本年已过月份供仪表盘/区间
      (App.api && App.api.prefetchSpecialCash
        ? App.api.prefetchSpecialCash((typeof getThisMonth==='function'?getThisMonth():'')).catch(function(){return null})
        : Promise.resolve()),
      (App.api && App.api.prefetchSpecialCashYear
        ? App.api.prefetchSpecialCashYear((typeof getThisMonth==='function'?getThisMonth():'').slice(0,4)).catch(function(){return null})
        : Promise.resolve())
    ]);
    // 次要数据有变化才补一帧渲染（无变化零打扰）
    if(_snap()!==postCritical){try{switchTab(currentTab)}catch(ex){}}
  }catch(ex){_log("secondary fetch error: "+(ex&&ex.message))}

  if(typeof loadExpenseCats==='function')loadExpenseCats().then(function(){try{if(typeof render==='function')render()}catch(ex){}}).catch(function(){});
  loadRecurringData().then(function(){
    if(currentTab==='expense'||currentTab==='stats') render();
  }).catch(function(ex){console.log("loadRecurringData error:",ex.message)});
  Promise.allSettled([checkRecurring(), cleanupOrphanExpenses()])
    .then(function(rs){rs.forEach(function(x){if(x.status==='rejected')console.log("background task error:",x.reason&&x.reason.message)})});
  _log("loadAll done, items="+items.length+", expenses="+expenses.length);
  if(getPin&&getPin())setTimeout(maybeShowReportPopup,800);
  if(getPin&&getPin())setTimeout(autoPromptNotification,1500);
  _log("loadAll complete");console.log("STATE_DUMP: "+JSON.stringify({ct:currentTab,pDisp:document.getElementById("tab-project")?.style.display,pComp:getComputedStyle(document.getElementById("tab-project")).display,pHTML:document.getElementById("projectContent")?.innerHTML?.length,listHTML:document.getElementById("list")?.innerHTML?.substring(0,200),todoHTML:document.getElementById("todoContent")?.innerHTML?.length,todoErr:window._todoRenderErr}));
}

function render(){
  if(currentTab==='purchase') renderPurchase();
  else if(currentTab==='expense') renderExpense();
  else if(currentTab==='savings' && typeof renderSavings==='function') renderSavings();
  else if(currentTab==='stats') renderStats();
  else if(currentTab==='todo') renderTodo();
  else if(currentTab==='project' && typeof renderProject==='function') renderProject();
  updateHeader();
  // Update FAB onclick
  var fab=document.getElementById('fabBtn');
  if(fab){
    if(currentTab==='todo'){fab.onclick=function(){openTodoModal()}}
    else if(currentTab==='project'){fab.onclick=function(){openProjectModal()}}
    else if(currentTab==='purchase'){fab.onclick=function(){openModal()}}
    else if(currentTab==='savings'){fab.onclick=function(){openIncomeModal()}}
    else if(currentTab==='expense'){fab.onclick=function(){openExpenseModal()}}
    else{fab.style.display='none'}
  }
  // 极速采购副 FAB：仅采购/记账页显示（拇指区双按钮）
  var fabQ=document.getElementById('fabQuickBtn');
  if(fabQ){
    if(currentTab==='purchase'||currentTab==='expense'){
      fabQ.style.display='flex';
      fabQ.onclick=function(){openQuickPurchaseModal()};
    } else {fabQ.style.display='none'}
  }
  // DEBUG: 在页面顶部显示状态
  // 延迟检测：3秒后再检查一次
}
function updateHeader(){
  var el=document.getElementById('headerStats');
  if(el) el.innerHTML='';
  // 吸顶 tabs 跟随真实顶栏高度，避免顶栏与页签之间漏出内容（看起来像顶部发糊）
  try{
    var h=document.querySelector('.header');
    if(h) document.documentElement.style.setProperty('--header-h', Math.round(h.getBoundingClientRect().height)+'px');
  }catch(e){}
}
window.addEventListener('resize', function(){ try{ updateHeader(); }catch(e){} });
// 单件商品在指定月份应计入「采购消耗」的金额：
// - 非分期：购买月 = 当月时按总价计入
// - 分期：分期窗口内每月按分期金额计入（与预算池的分期扣减同口径）
function getItemInstallmentStartMonth(i){var sm=i['分期开始月']||'';if(!sm){var d=i['日期'];if(d){var dd=new Date(typeof d==='number'?d+8*3600000:d);if(!isNaN(dd.getTime()))sm=dd.getUTCFullYear()+'-'+String(dd.getUTCMonth()+1).padStart(2,'0')}}return sm}
function getItemInstallmentAmount(i){var tp=Number(i['分期期数'])||1;return Number(i['分期金额'])||Math.round((Number(i['单价']||0)*Number(i['数量']||1))/tp)}
function getItemMonthInstallmentAmount(i,ym){if(typeof monthInDataRange==='function'&&!monthInDataRange(ym))return 0;if(!isActiveBuy(i['状态']))return 0;var tp=Number(i['分期期数'])||0;var sm=getItemInstallmentStartMonth(i);if(tp<=1||!/^\d{4}-\d{2}$/.test(sm))return 0;var parts=sm.split('-').map(Number);var tm=ym.split('-').map(Number);if(tm.length<2||!tm[0]||!tm[1])return 0;var diff=(tm[0]-parts[0])*12+(tm[1]-parts[1]);var now=new Date(Date.now()+8*3600000);var curIdx=now.getUTCFullYear()*12+now.getUTCMonth();var targetIdx=tm[0]*12+(tm[1]-1);return diff>=0&&diff<tp&&targetIdx<=curIdx?getItemInstallmentAmount(i):0}
function getItemMonthPurchaseAmount(i,ym){if(typeof monthInDataRange==='function'&&!monthInDataRange(ym))return 0;if((Number(i['分期期数'])||0)>1)return getItemMonthInstallmentAmount(i,ym);if(!isActiveBuy(i['状态']))return 0;if(getMonth(i['日期'])!==ym)return 0;if(typeof dateInDataRange==='function'&&!dateInDataRange(i['日期']))return 0;return (Number(i['单价'])||0)*(Number(i['数量'])||1)}
function getMonthInstallmentTotal(ym){if(typeof monthInDataRange==='function'&&!monthInDataRange(ym))return 0;return orderRows().reduce(function(s,i){return s+getItemMonthInstallmentAmount(i,ym)},0)}
function getEffectivePaid(item){var tp=Number(item['分期期数'])||0;if(tp<=0)return 0;var pd=Number(item['分期已还'])||0;var sm=item['分期开始月']||'';if(!sm){var d=item['日期'];if(d){var dd=new Date(typeof d==='number'?d+8*3600000:d);sm=dd.getUTCFullYear()+'-'+String(dd.getUTCMonth()+1).padStart(2,'0')}}var timePaid=0;if(sm&&/^\d{4}-\d{2}$/.test(sm)){var now=new Date(Date.now()+8*3600000);var cy=now.getUTCFullYear();var cm=now.getUTCMonth()+1;var parts=sm.split('-').map(Number);var diff=(cy-parts[0])*12+(cm-parts[1]);if(diff>=0)timePaid=diff+1}return Math.min(Math.max(pd,timePaid),tp)}
function getMonthPurchaseTotal(ym){if(typeof monthInDataRange==='function'&&!monthInDataRange(ym))return 0;return orderRows().filter(function(i){return isActiveBuy(i['状态'])&&getMonth(i['日期'])===ym}).reduce(function(s,i){var tp=Number(i['分期期数'])||0;if(tp>0){var ia=Number(i['分期金额'])||Math.round((Number(i['单价']||0)*Number(i['数量']||1))/tp);return s+ia}return s+(Number(i['单价'])||0)*(Number(i['数量'])||1)},0)}
function renderPurchase(){
  if(typeof renderGlobalSearch==='function'&&renderGlobalSearch('purchase'))return;
  const NEED_STATUSES=['全部','对比中','已定点','已完成','已取消'];
  if(NEED_STATUSES.indexOf(currentStatusFilter)<0)currentStatusFilter='全部'; // 旧 8 状态 filter 值守卫
  const q=document.getElementById('searchInput').value.toLowerCase();
  const supHit=function(n,qq){return (n.suppliers||[]).some(s=>((s['谁']||'')+' '+(s['平台']||'')).toLowerCase().includes(qq))};
  let f=needsList;
  if(q)f=f.filter(n=>(n['名称']||'').toLowerCase().includes(q)||(n['分类']||'').toLowerCase().includes(q)||supHit(n,q));
  if(currentStatusFilter!=='全部')f=f.filter(n=>n['状态']===currentStatusFilter);
  if(currentCatFilter!=='全部')f=f.filter(n=>n['分类']===currentCatFilter);
  const sorted=[...f].sort((a,b)=>String(b['创建时间']||'').localeCompare(String(a['创建时间']||'')));
  // 虚拟采购单独收进顶部文件夹；实体采购仍按月出卡片
  const virtualNeeds=sorted.filter(isVirtualNeed);
  const normalNeeds=sorted.filter(n=>!isVirtualNeed(n));
  // 搜索命中虚拟条目时自动展开一次；手动收起后继续输入不反复弹开
  const _vgMatches=q?virtualNeeds.length:0;
  if(q&&_vgMatches>0&&virtualAutoMatchCount===0)virtualFolderOpen=true;
  virtualAutoMatchCount=_vgMatches;
  const cats=['全部',...new Set(needsList.map(n=>n['分类']).filter(Boolean))];
  const filterEl=document.getElementById('statusChips');
  filterEl.innerHTML=NEED_STATUSES.map(s=>{const active=s===currentStatusFilter;const n=s==='全部'?needsList.length:needsList.filter(x=>x['状态']===s).length;return`<button type="button" class="chip ${active?'active':''}" data-filter-kind="status" data-filter-value="${escAttr(s)}" aria-pressed="${active}">${esc(s)} <span>${n}</span></button>`}).join('')+'<span class="filter-separator" aria-hidden="true"></span>'+cats.map(c=>{const active=c===currentCatFilter;return`<button type="button" class="chip ${active?'active':''}" data-filter-kind="category" data-filter-value="${escAttr(c)}" aria-pressed="${active}">${esc(c)}</button>`}).join('');
  if(filterEl.dataset.bound!=='1'){
    filterEl.dataset.bound='1';
    filterEl.addEventListener('click',function(event){
      const chip=event.target.closest('button[data-filter-kind]');
      if(!chip||!filterEl.contains(chip))return;
      if(chip.dataset.filterKind==='status')currentStatusFilter=chip.dataset.filterValue||'全部';
      else currentCatFilter=chip.dataset.filterValue||'全部';
      render();
    });
  }
  const listEl=document.getElementById('list');
  if(batchMode)listEl.classList.add('batch-mode');else listEl.classList.remove('batch-mode');
  if(!sorted.length){listEl.classList.remove('anim-stagger');listEl.dataset.enter='0';listEl.dataset.entered='1';listEl.innerHTML='<div class="empty"><div class="icon">📦</div>暂无采购需求<br>点右下角 + 提交需求</div>';return}
  let html=virtualNeeds.length?renderVirtualFolder(virtualNeeds):'';
  // 实体采购按创建月分组；分区 ¥ = 组内 ACTIVE_BUY 子单入账合计（虚拟金额在文件夹内按月审计）
  const groups={};normalNeeds.forEach(n=>{const m=(String(n['创建时间']||'').slice(0,7))||'未设置日期';if(!groups[m])groups[m]=[];groups[m].push(n)});
  for(const[month,list]of Object.entries(groups)){
    const mt=list.reduce((s,n)=>s+needSpend(n),0);
    const dm=month==='未设置日期'?month:month.replace('-','年')+'月';
    html+=`<div class="section-title purchase-month"><span class="purchase-month-label">${dm}</span><span class="purchase-month-sum">¥${mt.toFixed(2)}</span></div>`;
    list.forEach(n=>{html+=renderPurchaseCard(n)});
  }
  listEl.innerHTML=html;
  // 入场 stagger 仅：切到采购 tab / 首屏播一次；状态更新等静默 render 不重放
  listEl.classList.remove('anim-stagger');
  var _reduceMotion=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(listEl.dataset.enter==='1'&&!_reduceMotion){
    listEl.dataset.enter='0';
    listEl.dataset.entered='1';
    listEl.classList.add('anim-stagger');
    var kids=listEl.children;
    for(var ki=0;ki<kids.length;ki++){
      if(ki>=8){kids[ki].style.animation='none';kids[ki].style.opacity='1';}
      else kids[ki].style.setProperty('--i', String(ki));
    }
  }else{
    listEl.dataset.enter='0';
    listEl.dataset.entered='1';
  }
}
function renderPurchaseCard(n){
  const id=String(n.id||'');
  const status=n['状态']||'对比中';
  const category=n['分类']||'其他';
  const dims=needDims(n);
  const sups=n.suppliers||[];
  const trials=(n.orders||[]).filter(o=>o.role==='trial');
  const buyCount=(n.orders||[]).filter(o=>isActiveBuy(o['状态'])).length;
  const colors={'日常护理':'#f472b6','生活用品':'#10b981','食品饮料':'#f59e0b','电子产品':'#8b5cf6','运动装备':'#ef4444','云服务':'#0ea5e9','API':'#8b5cf6','会员':'#f59e0b','软件':'#6366f1','日用':'#0ea5e9','运动':'#ef4444','家具':'#b45309','数码':'#8b5cf6','服饰':'#ec4899','美妆':'#f472b6','家居':'#10b981','食品':'#f59e0b','图书':'#6366f1'};
  const icons={'日常护理':'🧴','生活用品':'🏠','食品饮料':'🍕','电子产品':'📱','运动装备':'🏃','云服务':'☁️','API':'🔌','会员':'🎫','软件':'💿','日用':'🧺','运动':'🏃','家具':'🛋️','数码':'📱','服饰':'👕','美妆':'💄','家居':'🏠','食品':'🍕','图书':'📚','其他':'📦'};
  const pinnedIds=Array.isArray(n['定点供应商IDs'])?n['定点供应商IDs']:[];
  const winnerId=n['定点供应商ID']||pinnedIds[0]||'';
  const winner=winnerId?sups.find(s=>s.id===winnerId):null;
  // 胜出者（已定点）或最高分（对比中）
  let best=sups[0]||null,bestScore=-1;
  sups.forEach(s=>{const t=supplierWeightedTotal(dims,s['打分']);if(t>bestScore){bestScore=t;best=s}});
  const shown=winner||best;
  const mainPrice=needBudgetText(n);
  let meta='<span class="badge badge-'+escAttr(status)+'">'+esc(status)+'</span><span class="cat-badge">'+esc(category)+'</span>';
  if(shown){
    const who=esc(shown['谁']||'');
    const plat=shown['平台']&&shown['平台']!==shown['谁']?'（'+esc(shown['平台'])+'）':'';
    const price=fmtY(shown['报价'])+(pinnedIds.length>1?'，等'+pinnedIds.length+'家':'');
    meta+='<span class="meta-sec">'+who+plat+' '+price+'</span>';
  }
  if(trials.length||buyCount){
    const parts=[];
    if(trials.length)parts.push('试用 '+trials.length+' 次');
    if(buyCount)parts.push('入账 '+buyCount+' 单');
    meta+='<span class="meta-sec">'+parts.join('，')+'</span>';
  }
  if(n['虚拟']==='1')meta+='<span class="virtual-chip">💾 虚拟</span>';
  if(n['历史']==='1')meta+='<span class="cat-badge">历史</span>';
  const quick=n['极速']==='1'?'<span class="quick-badge">极速免审</span>':'';
  const palette=['#6366f1','#0ea5e9','#10b981','#f59e0b','#ef4444','#ec4899','#8b5cf6','#14b8a6'];
  let accent=colors[category];
  if(!accent){let h=0;for(let i=0;i<category.length;i++)h=(h*31+category.charCodeAt(i))>>>0;accent=palette[h%palette.length];}
  // 需求卡不参与 swipe（左滑删除/右滑改状态是旧 items 模型），操作走卡上按钮
  return '<article class="card purchase-card" style="--purchase-accent:'+escAttr(accent)+'" data-id="'+escAttr(id)+'">'
    +quick
    +'<button type="button" class="purchase-card-main" onclick="openDetailModal(\''+escAttr(id)+'\')" aria-label="打开 '+escAttr(n['名称']||'需求')+'">'
    +'<span class="top"><span class="purchase-head"><span class="purchase-icon" style="background:'+accent+'24" aria-hidden="true">'+(icons[category]||'📦')+'</span><span class="name">'+esc(n['名称']||'')+'</span></span>'+(mainPrice?'<span class="price budget-price">'+esc(mainPrice)+'</span>':'')+'</span>'
    +'<span class="meta">'+meta+'</span>'
    +'</button><div class="actions"><button type="button" onclick="event.stopPropagation();openNeedEdit(\''+escAttr(id)+'\')" title="编辑" aria-label="编辑 '+escAttr(n['名称']||'需求')+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l10-10-4-4L4 16z"/><path d="M13.5 5.5l4 4"/></svg></button><button type="button" onclick="event.stopPropagation();deleteNeed(\''+escAttr(id)+'\')" title="删除" aria-label="删除 '+escAttr(n['名称']||'需求')+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/></svg></button></div></article>';
}

// ===== 虚拟商品文件夹（v3.2.9）=====
function _vgMonthLabel(month){
  if(month==='未设置日期')return month;
  const p=String(month||'').split('-');
  return p.length===2?(p[0]+'年'+Number(p[1])+'月'):String(month||'');
}
function _vgStatusBadge(status){
  const s=String(status||'').trim();
  if(!s)return '';
  const safe=/^[一-龥A-Za-z0-9_-]+$/.test(s)?s:'';
  return '<span class="badge'+(safe?' badge-'+escAttr(safe):'')+'">'+esc(s)+'</span>';
}
function renderVirtualFolder(vNeeds){
  const rows=buildVirtualAuditRows(vNeeds);
  const vendors=virtualVendorOptions(rows);
  if(currentVirtualVendor!=='全部'&&!vendors.some(v=>v.vendor===currentVirtualVendor))currentVirtualVendor='全部';
  const filteredRows=currentVirtualVendor==='全部'?rows:rows.filter(r=>r.vendor===currentVirtualVendor);
  const months=summarizeVirtualAudit(filteredRows);
  const count=virtualAuditCount(rows);
  const total=virtualAuditTotal(rows);
  const uncounted=rows.length-count;
  const activeVendor=vendors.find(v=>v.vendor===currentVirtualVendor)||null;
  const filterNote=currentVirtualVendor==='全部'?''
    :'筛选：'+esc(currentVirtualVendor)+'，共 '+virtualAuditCount(filteredRows)+' 笔，'+fmtY(virtualAuditTotal(filteredRows));

  const vendorChips=['<button type="button" class="vg-vendor-chip'+(!activeVendor?' active':'')+'" data-vg-vendor="全部" aria-pressed="'+(!activeVendor?'true':'false')+'" onclick="setVirtualVendor(this.dataset.vgVendor)">全部</button>']
    .concat(vendors.map(v=>'<button type="button" class="vg-vendor-chip'+(activeVendor&&activeVendor.vendor===v.vendor?' active':'')+'" data-vg-vendor="'+escAttr(v.vendor)+'" aria-pressed="'+(activeVendor&&activeVendor.vendor===v.vendor?'true':'false')+'" onclick="setVirtualVendor(this.dataset.vgVendor)">'+esc(v.vendor)+' <span>'+v.count+'</span></button>'))
    .join('');

  const audit=months.length?months.map(g=>{
    const vText=g.vendors.length?g.vendors.map(v=>esc(v.vendor)+' '+fmtY(v.amount)).join('，'):(g.rows.length?'无入账':'—');
    return '<div class="vg-audit-row">'
      +'<div class="vg-audit-line"><span class="vg-audit-month">'+esc(_vgMonthLabel(g.month))+'</span><span class="vg-audit-count">'+g.count+' 笔</span><span class="vg-audit-amount">'+fmtY(g.amount)+'</span></div>'
      +'<div class="vg-audit-vendors">'+vText+'</div>'
      +'</div>';
  }).join(''):'<div class="vg-empty">当前筛选无记录</div>';

  const detail=months.map(g=>{
    const monthRows=g.rows.map(r=>{
      const tags=(r.special?'<span class="vg-tag vg-tag-special">特殊预算</span>':'')
        +(r.synthetic?'<span class="vg-tag">未入账</span>':'')
        +(!r.counted&&!r.synthetic&&!r.special?'<span class="vg-tag">未计入</span>':'');
      const note=r.note?'<span class="vg-note">'+esc(r.note)+'</span>':'';
      return '<button type="button" class="vg-row'+(r.counted?'':' vg-row-muted')+'" data-need-id="'+escAttr(r.needId)+'" onclick="openDetailModal(this.dataset.needId)" aria-label="打开 '+escAttr(r.name||'需求')+' 详情">'
        +'<span class="vg-cell-date">'+esc(r.dateLabel||'—')+'</span>'
        +'<span class="vg-cell-name"><span class="vg-name">'+esc(r.name||'未命名')+'</span>'+_vgStatusBadge(r.status)+tags+note+'</span>'
        +'<span class="vg-cell-vendor">'+esc(r.vendor||'其他')+'</span>'
        +'<span class="vg-cell-amount'+(r.counted?'':' zero')+'">'+fmtY(r.amount)+'</span>'
        +'</button>';
    }).join('');
    return '<div class="vg-month"><div class="vg-month-head"><span>'+esc(_vgMonthLabel(g.month))+'</span><span>共 '+g.count+' 笔，'+fmtY(g.amount)+'</span></div>'+monthRows+'</div>';
  }).join('');

  return '<section class="vg-folder" aria-labelledby="vgFolderTitle">'
    +'<button type="button" class="vg-folder-head" aria-expanded="'+(virtualFolderOpen?'true':'false')+'" aria-controls="vgFolderBody" onclick="toggleVirtualFolder()">'
    +'<span class="vg-folder-icon" aria-hidden="true">💾</span>'
    +'<span class="vg-folder-title" id="vgFolderTitle">虚拟商品</span>'
    +'<span class="vg-folder-meta">共 <b>'+count+' 笔</b>，合计 <span class="vg-folder-total">'+fmtY(total)+'</span>'+(uncounted?'<span class="vg-folder-extra">，'+uncounted+' 笔未计入</span>':'')+'</span>'
    +'<span class="vg-folder-chevron" aria-hidden="true">›</span>'
    +'</button>'
    +'<div class="vg-folder-body" id="vgFolderBody"'+(virtualFolderOpen?'':' hidden')+'>'
    +'<div class="vg-vendor-chips">'+vendorChips+'</div>'
    +(filterNote?'<div class="vg-filter-note">'+filterNote+'</div>':'')
    +'<div class="vg-audit"><div class="vg-audit-title"><span>月度审计</span><span>按实付 × 数量</span></div>'+audit+'</div>'
    +'<div class="vg-table-head" aria-hidden="true"><span>日期</span><span>商品 / 状态</span><span>供应商</span><span class="right">金额</span></div>'
    +detail
    +'<div class="vg-footnote">合计口径：已下单/已到/已归档且非特殊预算的「实付 × 数量」；退款、取消、待下单、特殊预算显示 ¥0.00 且不计入。主列表月份合计仅含实体采购。</div>'
    +'</div></section>';
}
function toggleVirtualFolder(){
  virtualFolderOpen=!virtualFolderOpen;
  try{localStorage.setItem('purchase_virtual_open',virtualFolderOpen?'1':'0')}catch(e){}
  const head=document.querySelector('.vg-folder-head');
  if(head)head.setAttribute('aria-expanded',virtualFolderOpen?'true':'false');
  const body=document.getElementById('vgFolderBody');
  if(body)body.hidden=!virtualFolderOpen;
}
function setVirtualVendor(vendor){
  currentVirtualVendor=String(vendor||'全部');
  render();
  try{const chip=document.querySelector('.vg-vendor-chip.active');if(chip&&chip.focus)chip.focus({preventScroll:true})}catch(e){}
}
function changeLogDate(delta) {
  const parts = logDateState.split('-').map(Number);
  const d = new Date(parts[0], parts[1] - 1, parts[2] + delta);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  logDateState = y + '-' + m + '-' + day;
  loadLogs();
}
// 预算审计详情是 JSON；收起时只显示“哪个月从多少变到多少”，展开可看完整 before/after。
function formatLogDetail(log) {
  const raw = String(log.details || '');
  if (!raw) return '';
  if (log.action === 'budget_create' || log.action === 'budget_update' || log.action === 'budget_delete') {
    try {
      const d = JSON.parse(raw);
      const months = Array.isArray(d.changedMonths) ? d.changedMonths : [];
      const sums = Array.isArray(d.summary) ? d.summary : [];
      const line = months.map(function(m) {
        const s = sums.find(function(x) { return x.month === m; }) || {};
        let t = m + ' ¥' + Number(s.totalBefore || 0).toFixed(0) + ' → ¥' + Number(s.totalAfter || 0).toFixed(0);
        if (s.additionsAdded && s.additionsAdded.length) t += ' · 追加 +' + s.additionsAdded.length + ' 笔';
        if (s.additionsRemoved && s.additionsRemoved.length) t += ' · 删除追加 ' + s.additionsRemoved.length + ' 笔';
        return t;
      }).join('；');
      return '<details style="margin-top:2px"><summary style="cursor:pointer;color:var(--pri)">' + esc(line || '预算变更') + '</summary>'
        + '<pre style="white-space:pre-wrap;word-break:break-all;font-size:10px;color:var(--muted);margin:6px 0 0">' + esc(JSON.stringify(d, null, 2)) + '</pre></details>';
    } catch (e) { /* 旧数据或非 JSON：退回原文 */ }
  }
  return esc(raw);
}

async function loadLogs(date) {
  if (date) logDateState = date;
  const el = document.getElementById('logList');
  const dateEl = document.getElementById('logDate');
  el.textContent = '加载中...';
  dateEl.textContent = logDateState;
  try {
    const r = await fetch(API_BASE + '/api/auth?action=list-logs&date=' + logDateState, {
      headers: { 'Authorization': 'Bearer ' + getPin() }
    });
    const d = await r.json();
    if (!d.ok) { el.textContent = d.error || '加载失败'; return; }
    if (!d.logs.length) { el.textContent = '暂无日志'; return; }

    const actionLabels = {
      'login': '🟢 登录',
      'register': '🆕 注册',
      'logout': '🔴 退出登录',
      'delete_user': '🔴 删除用户',
      'create_invite': '📧 创建邀请码',
      'status_change': '📋 状态变更',
      'export': '📤 导出',
      'budget_create': '🎯 新建预算',
      'budget_update': '🎯 修改预算',
      'budget_delete': '🎯 删除预算',
      'expense_create': '🧾 新增记账',
      'expense_update': '🧾 修改记账',
      'expense_delete': '🧾 删除记账',
    };

    // 如果是管理员，显示所有用户的日志；否则只显示自己的
    const isAdmin = d.isAdmin;
    const showUsername = isAdmin;

    el.innerHTML = d.logs.map(function(log) {
      const label = actionLabels[log.action] || log.action;
      const time = log.ts.replace('T', ' ').replace('Z', ' UTC').slice(0, 22);
      const usernameHtml = showUsername ? '<span style="font-size:11px;color:var(--muted);margin-left:8px">' + esc(log.username) + '</span>' : '';
      return '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">' +
        '<div>' +
          '<span style="font-size:13px">' + label + '</span>' +
          usernameHtml +
          '<div style="font-size:11px;color:var(--muted);margin-top:2px">' + formatLogDetail(log) + '</div>' +
        '</div>' +
        '<div style="text-align:right">' +
          '<div style="font-size:10px;color:var(--muted)">' + time + '</div>' +
          '<div style="font-size:9px;color:var(--muted)">' + esc(log.ip) + '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    dateEl.textContent = d.date;
  } catch(e) { el.textContent = '加载失败'; }
}
function openLogsPanel() {
  document.getElementById('logsPanel').style.display = 'block';
  loadLogs();
}
function closeLogsPanel() {
  document.getElementById('logsPanel').style.display = 'none';
}
function updateOnlineStatus(){
    if(!navigator.onLine){
      banner.style.display='block';
      setTimeout(()=>banner.style.transform='translateY(0)',10);
    }else{
      banner.style.transform='translateY(-100%)';
      setTimeout(()=>banner.style.display='none',300);
      // 联网后自动刷新数据
      if(typeof loadAll==='function')loadAll();
    }
  }
function openRecurringModal(){
  var overlay=document.getElementById('recurringOverlay');
  if(!overlay){
    overlay=document.createElement('div');
    overlay.id='recurringOverlay';
    overlay.className='modal-overlay';
    overlay.onclick=function(e){if(e.target===this)closeRecurringModal()};
    overlay.innerHTML='<div class="modal" style="max-width:480px;max-height:85vh;overflow-y:auto;-webkit-overflow-scrolling:touch"><h2>📌 固定支出管理</h2><div id="recurringList"></div><div style="margin-top:12px"><button class="btn btn-primary" style="width:100%" onclick="showAddRecurring()">+ 添加固定支出</button></div><div class="btn-row" style="margin-top:12px"><button class="btn btn-secondary" onclick="closeRecurringModal()">关闭</button></div></div>';
    document.body.appendChild(overlay);
  }
  renderRecurringList();
  overlay.classList.add('active');
}
function closeRecurringModal(){
  var el=document.getElementById('recurringOverlay');
  if(el)el.classList.remove('active');
}
function renderRecurringList(){
  var list=document.getElementById('recurringList');
  if(!list)return;
  var recItems=_recurringData.items||[];
  if(!recItems.length){
    list.innerHTML='<div style="text-align:center;padding:20px;color:var(--muted)"><div style="font-size:32px;margin-bottom:8px">📌</div>还没有固定支出<br>添加房租、水电等每月固定开销</div>';
    return;
  }
  var html='';
  recItems.forEach(function(item,idx){
    var statusIcon=item.active?'🟢':'⏸️';
    html+='<div style="background:var(--bg);border-radius:12px;padding:12px;margin-bottom:8px;display:flex;align-items:center;gap:10px">';
    html+='<div style="flex:1"><div style="font-weight:700;font-size:14px">'+statusIcon+' '+esc(item.name)+'</div>';
    html+='<div style="font-size:12px;color:var(--muted);margin-top:2px">¥'+Number(item.amount).toFixed(0)+' · 每月'+item.dayOfMonth+'号 · '+(item.category||'其他')+'</div>';
    if(item.note)html+='<div style="font-size:11px;color:var(--muted);margin-top:2px">'+esc(item.note)+'</div>';
    html+='</div>';
    html+='<div style="display:flex;gap:4px">';
    html+='<button onclick="toggleRecurringActive('+idx+')" style="padding:6px 10px;border:none;background:var(--card);border-radius:8px;font-size:12px;cursor:pointer">'+(item.active?'⏸':'▶')+'</button>';
    html+='<button onclick="editRecurringItem('+idx+')" style="padding:6px 10px;border:none;background:var(--card);border-radius:8px;font-size:12px;cursor:pointer">✏️</button>';
    html+='<button onclick="deleteRecurringItem('+idx+')" style="padding:6px 10px;border:none;background:var(--card);border-radius:8px;font-size:12px;cursor:pointer;color:var(--red)">🗑</button>';
    html+='</div></div>';
  });
  list.innerHTML=html;
}
function showAddRecurring(){
  var name=prompt('固定支出名称 (如: 房租)');
  if(!name)return;
  var amount=parseFloat(prompt('金额 (元)'));
  if(isNaN(amount)||amount<=0)return alert('请输入有效金额');
  var day=parseInt(prompt('每月几号扣款? (1-28)', '1'));
  if(isNaN(day)||day<1||day>28)day=1;
  var cats=(typeof getExpenseCats==='function')?getExpenseCats():['餐饮','交通','购物','娱乐','居住','医疗','教育','其他'];
  var cat=prompt('分类: '+cats.join(', '), '居住');
  if(!cat)cat='其他';
  var note=prompt('备注 (选填)')||'';
  _recurringData.items=_recurringData.items||[];
  _recurringData.items.push({
    id:'rec_'+Date.now(), name:name, amount:amount, category:cat,
    dayOfMonth:day, note:note, active:true, lastGenerated:''
  });
  saveRecurringData();
  renderRecurringList();
  toast('已添加固定支出: '+name);
}
function editRecurringItem(idx){
  var item=(_recurringData.items||[])[idx];
  if(!item)return;
  var amount=parseFloat(prompt('金额 (元)', item.amount));
  if(isNaN(amount)||amount<=0)return;
  var day=parseInt(prompt('每月几号扣款? (1-28)', item.dayOfMonth));
  if(isNaN(day)||day<1||day>28)day=item.dayOfMonth;
  item.amount=amount;
  item.dayOfMonth=day;
  saveRecurringData();
  renderRecurringList();
  toast('已更新');
}
function deleteRecurringItem(idx){
  if(!confirm('确定删除此固定支出?'))return;
  _recurringData.items.splice(idx,1);
  saveRecurringData();
  renderRecurringList();
  toast('已删除');
}
function toggleRecurringActive(idx){
  var item=(_recurringData.items||[])[idx];
  if(!item)return;
  item.active=!item.active;
  saveRecurringData();
  renderRecurringList();
}
function openSettings(){
  document.getElementById('settingsOverlay').classList.add('active');
}
function closeSettings(){
  document.getElementById('settingsOverlay').classList.remove('active');
}
// ===== 连接 Agent（MCP）：一次性安装链接 =====
// 链接里的票据只放在 #fragment，不会随请求发到服务器；10 分钟有效、只能兑换一次。
function agentLinkOrigin(){
  // App 内（Capacitor）没有 http(s) 源，改用配置的 API 地址
  var o = location.origin;
  try {
    var u = new URL(API_BASE || o, o);
    if (/^https?:$/.test(u.protocol)) return u.origin;
  } catch (e) {}
  return o;
}
function openAgentLink(){
  var err = document.getElementById('agentLinkError');
  if (err) err.textContent = '';
  var box = document.getElementById('agentLinkResult');
  if (box) box.style.display = 'none';
  var btn = document.getElementById('agentLinkBtn');
  if (btn) btn.style.display = '';
  document.getElementById('agentOverlay').classList.add('active');
}
function closeAgentLink(){
  var box = document.getElementById('agentLinkResult');
  if (box) box.style.display = 'none';
  var urlEl = document.getElementById('agentLinkUrl');
  if (urlEl) urlEl.value = '';
  document.getElementById('agentOverlay').classList.remove('active');
}
async function createAgentLink(){
  var btn = document.getElementById('agentLinkBtn');
  var err = document.getElementById('agentLinkError');
  if (err) err.textContent = '';
  if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }
  try {
    var req = function(t){
      return fetch(API_BASE + '/api/auth?action=agent-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t },
        body: '{}',
      });
    };
    var r = await req(getPin());
    if (r.status === 401) {
      var nt = await refreshAccessToken();
      if (nt) r = await req(nt);
    }
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok || !d || !d.ticket) throw new Error((d && d.error) || ('HTTP ' + r.status));
    var url = agentLinkOrigin() + '/agent#t=' + encodeURIComponent(d.ticket);
    document.getElementById('agentLinkUrl').value = url;
    document.getElementById('agentLinkCmd').value = 'npx -y github:begin2019510/purchase-app-mcp install "' + url + '"';
    var expTxt = '10 分钟内有效、只能使用一次';
    if (d.expiresAt) {
      var dt = new Date(d.expiresAt);
      if (!isNaN(dt.getTime())) {
        expTxt = '有效期至 ' + dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '（只能使用一次）';
      }
    }
    document.getElementById('agentLinkExp').textContent = expTxt;
    document.getElementById('agentLinkResult').style.display = '';
    if (btn) btn.style.display = 'none';
    copyAgentLink();
  } catch (e) {
    if (err) err.textContent = '生成失败：' + (e && e.message ? e.message : '请稍后重试');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '生成安装链接'; }
  }
}
function copyAgentLink(){
  var el = document.getElementById('agentLinkUrl');
  if (!el || !el.value) return;
  var done = function(){ toast('安装链接已复制，请立即发给 agent'); };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(el.value).then(done).catch(function(){ legacyCopy(el); done(); });
      return;
    }
  } catch (e) { /* fall through */ }
  legacyCopy(el);
  done();
}

// ===== 连接工作模式（work-mode MCP）：一次性安装链接 =====
function openWorkModeLink(){
  var err = document.getElementById('workModeError');
  if (err) err.textContent = '';
  var box = document.getElementById('workModeResult');
  if (box) box.style.display = 'none';
  var btn = document.getElementById('workModeBtn');
  if (btn) btn.style.display = '';
  var el = document.getElementById('workModeUrl');
  if (el) el.value = '';
  document.getElementById('workModeOverlay').classList.add('active');
}
function closeWorkModeLink(){
  var box = document.getElementById('workModeResult');
  if (box) box.style.display = 'none';
  var el = document.getElementById('workModeUrl');
  if (el) el.value = '';
  document.getElementById('workModeOverlay').classList.remove('active');
}
async function createWorkModeLink(){
  var btn = document.getElementById('workModeBtn');
  var err = document.getElementById('workModeError');
  if (err) err.textContent = '';
  if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }
  try {
    var req = function(t){
      return fetch(API_BASE + '/api/auth?action=work-mode-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t },
        body: '{}',
      });
    };
    var r = await req(getPin());
    if (r.status === 401) {
      var nt = await refreshAccessToken();
      if (nt) r = await req(nt);
    }
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok || !d || !d.url) throw new Error((d && (d.message || d.error)) || ('HTTP ' + r.status));
    document.getElementById('workModeUrl').value = d.url;
    var expTxt = '10 分钟内有效、只能使用一次';
    if (d.expiresAt) {
      var dt = new Date(d.expiresAt);
      if (!isNaN(dt.getTime())) {
        expTxt = '有效期至 ' + dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '（只能使用一次）';
      }
    }
    document.getElementById('workModeExp').textContent = expTxt;
    document.getElementById('workModeResult').style.display = '';
    if (btn) btn.style.display = 'none';
    copyWorkModeLink();
  } catch (e) {
    if (err) err.textContent = '生成失败：' + (e && e.message ? e.message : '请稍后重试');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '生成安装链接'; }
  }
}
function copyWorkModeLink(){
  var el = document.getElementById('workModeUrl');
  if (!el || !el.value) return;
  var done = function(){ toast('工作模式安装链接已复制，请立即发给 agent'); };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(el.value).then(done).catch(function(){ legacyCopy(el); done(); });
      return;
    }
  } catch (e) { /* fall through */ }
  legacyCopy(el);
  done();
}

function legacyCopy(el){
  try { el.focus(); el.select(); document.execCommand('copy'); } catch (e) { /* ignore */ }
}

// ===== 修改密码 =====
function openChangePassword(){
  var err = document.getElementById('cpError');
  if (err) err.textContent = '';
  ['cpOld','cpNew','cpNew2'].forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  var btn = document.getElementById('cpSubmitBtn');
  if (btn) { btn.disabled = false; btn.textContent = '确认修改'; }
  document.getElementById('changePwOverlay').classList.add('active');
}
function closeChangePassword(){
  ['cpOld','cpNew','cpNew2'].forEach(function(id){
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  var err = document.getElementById('cpError');
  if (err) err.textContent = '';
  document.getElementById('changePwOverlay').classList.remove('active');
}
async function submitChangePassword(){
  var err = document.getElementById('cpError');
  var btn = document.getElementById('cpSubmitBtn');
  if (err) err.textContent = '';
  var oldP = (document.getElementById('cpOld').value || '');
  var newP = (document.getElementById('cpNew').value || '');
  var new2 = (document.getElementById('cpNew2').value || '');
  if (!oldP || !newP || !new2) { if (err) err.textContent = '请填写全部三个字段'; return; }
  if (newP.length < 6 || newP.length > 128) { if (err) err.textContent = '新密码需为6-128位'; return; }
  if (newP !== new2) { if (err) err.textContent = '两次输入的新密码不一致'; return; }
  if (newP === oldP) { if (err) err.textContent = '新密码不能与当前密码相同'; return; }
  if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
  try {
    var req = function(t){
      return fetch(API_BASE + '/api/auth?action=change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t },
        body: JSON.stringify({ oldPassword: oldP, newPassword: newP }),
      });
    };
    var r = await req(getPin());
    if (r.status === 401) {
      var d0 = await r.json().catch(function(){ return {}; });
      // 当前密码错误 401 不触发 refresh；仅 token 失效时才换新再试
      if (d0 && d0.error && d0.error !== '当前密码错误' && d0.error !== '账号不存在') {
        var nt = await refreshAccessToken();
        if (nt) r = await req(nt);
      } else {
        if (err) err.textContent = (d0 && d0.error) || ('HTTP ' + r.status);
        if (btn) { btn.disabled = false; btn.textContent = '确认修改'; }
        return;
      }
    }
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok || !d || !d.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
    if (d.token) setPin(d.token);
    if (d.refreshToken) setRefreshToken(d.refreshToken);
    closeChangePassword();
    if (typeof toast === 'function') toast('密码已修改，其它设备已退出登录');
  } catch (e) {
    if (err) err.textContent = (e && e.message) || '修改失败，请稍后重试';
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '确认修改'; }
  }
}

function settingsAction(action){
  closeSettings();
  switch(action){
    case 'specialBudget': openSpecialBudget(); break;
    case 'claude': openClaudeChat(); break;
    case 'ai':
      if (typeof aixIsAdmin === 'function' && !aixIsAdmin()) { toast('AI 功能仅限管理员使用'); break; }
      // v3.4.18：进入 AI 对话界面（统计页 AI 区块），不再只弹模型配置；配置入口在区块内「⚙ 模型设置」
      if (typeof switchTab === 'function') {
        switchTab('stats');
        setTimeout(function(){
          var el = document.getElementById('aixCard') || document.getElementById('aiExpenseMount');
          if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 120);
      } else if (typeof openAiSettings === 'function') openAiSettings();
      break;
    case 'kb': if (typeof openKbLink === 'function') openKbLink(); break;
    case 'agent': openAgentLink(); break;
    case 'workMode': openWorkModeLink(); break;
    case 'changePassword': openChangePassword(); break;
    case 'darkMode': toggleDarkMode(); break;
    case 'background': toggleBgPicker(); break;
    case 'webpush': setupWebPush(); break;
    case 'admin': openAdminPanel(); break;
    case 'aboutDev': if (typeof openUgriAbout === 'function') openUgriAbout(); break;
    case 'logs': openLogsPanel(); break;
    case 'help': window.open('/help','_blank'); break;
    case 'export': 
      if(currentTab==='purchase') exportData();
      else if(currentTab==='expense') exportExpenses();
      break;
    case 'batch': toggleBatch(); break;
    case 'budget': openBudgetModal(); break;
    case 'cats': openCatManager(); break;
    case 'push': setupPush(); break;
    case 'changelog': openChangelog(); break;
    case 'exercises': if (typeof openExercises === 'function') openExercises(); break;
    case 'recurring': openRecurringModal(); break;
    case 'logout': logout(); break;
  }
}

setupPullToRefresh();
setupSwipe();

// ===== Modal Scroll Lock v2（2026-10-17）=====
// iOS 上 body overflow:hidden 锁不住页面，改用 position:fixed + 记录滚动位置；
// 覆盖所有弹层类型（modal-overlay / overlay / todo-detail-overlay / settings-overlay）
(function(){
  var lockedY = 0;
  var SEL = '.modal-overlay.active, .overlay.active, .todo-detail-overlay.active, .settings-overlay.active';
  function anyOverlay(){ return !!document.querySelector(SEL); }
  function update(){
    var has = anyOverlay();
    var locked = document.body.classList.contains('modal-open');
    if (has && !locked) {
      lockedY = window.scrollY || window.pageYOffset || 0;
      document.body.style.top = (-lockedY) + 'px';
      document.body.classList.add('modal-open');
    } else if (!has && locked) {
      document.body.classList.remove('modal-open');
      document.body.style.top = '';
      window.scrollTo(0, lockedY);
    }
  }
  var observer = new MutationObserver(update);
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  update();
})();;





// === Notification init (Bug #8) ===
if (typeof requestNotificationPermission === 'function') {
  try { requestNotificationPermission(); } catch(e) {}
}
if (typeof checkTodoNotifications === 'function') {
  setInterval(function() { try { checkTodoNotifications(); } catch(e) {} }, 60000);
}

// ===== Capacitor Native Init =====
if (IS_NATIVE) {
  document.addEventListener('deviceready', async function() {
    try {
      if (window.Capacitor.Plugins.StatusBar) {
        await window.Capacitor.Plugins.StatusBar.setStyle({ style: 'DARK' });
      }
      if (window.Capacitor.Plugins.SplashScreen) {
        await window.Capacitor.Plugins.SplashScreen.hide();
      }
            // JPush
      if (window.Capacitor.Plugins.JPush) {
        try {
          await window.Capacitor.Plugins.JPush.startJPush();
          await window.Capacitor.Plugins.JPush.requestPermissions();
          console.log("JPush initialized, waiting for registration ID...");
          // 延迟获取 registrationId，因为需要时间连接 JPush 服务器
          setTimeout(async function() {
            try {
              var regId = await window.Capacitor.Plugins.JPush.getRegistrationID();
              console.log("JPush RegistrationId:", regId.registrationId);
              if (regId.registrationId) {
                fetch('/api/push/jpush?action=register', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('token') },
                  body: JSON.stringify({ registrationId: regId.registrationId })
                }).then(function(r) { return r.json(); }).then(function(d) { console.log('JPush registered:', d); }).catch(function(e) { console.log('JPush register error:', e); });
              } else {
                console.log("JPush registration ID is empty, will retry...");
                // 再次重试
                setTimeout(async function() {
                  var regId2 = await window.Capacitor.Plugins.JPush.getRegistrationID();
                  console.log("JPush RegistrationId (retry):", regId2.registrationId);
                  if (regId2.registrationId) {
                    fetch('/api/push/jpush?action=register', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('token') },
                      body: JSON.stringify({ registrationId: regId2.registrationId })
                    }).then(function(r) { return r.json(); }).then(function(d) { console.log('JPush registered:', d); }).catch(function(e) { console.log('JPush register error:', e); });
                  }
                }, 5000);
              }
            } catch(e) { console.log("JPush getRegistrationID error:", e); }
          }, 3000);
        } catch(e) { console.log("JPush init error:", e); }
      }
      if (window.Capacitor.Plugins.App) {
        window.Capacitor.Plugins.App.addListener('backButton', function() {
          if (currentTab !== 'purchase') { switchTab('purchase'); }
          else { window.Capacitor.Plugins.App.exitApp(); }
        });
      }
    } catch(e) { console.log('Capacitor init error:', e); }
  }, false);
}
// === App.app namespace exports ===
App.app.setupSwipe = setupSwipe;
App.app.showSkeleton = showSkeleton;
App.app.fetchMyReport = fetchMyReport;
App.app.openReportModal = openReportModal;
App.app.closeReportModal = closeReportModal;
App.app.maybeShowReportPopup = maybeShowReportPopup;
App.app.setupPullToRefresh = setupPullToRefresh;
App.app.cleanupOrphanExpenses = cleanupOrphanExpenses;
App.app.loadAll = loadAll;
App.app.render = render;
App.app.updateHeader = updateHeader;
App.app.renderPurchase = renderPurchase;
App.app.changeLogDate = changeLogDate;
App.app.loadLogs = loadLogs;
App.app.openLogsPanel = openLogsPanel;
App.app.closeLogsPanel = closeLogsPanel;
App.app.updateOnlineStatus = updateOnlineStatus;
App.app.openRecurringModal = openRecurringModal;
App.app.closeRecurringModal = closeRecurringModal;
App.app.renderRecurringList = renderRecurringList;
App.app.showAddRecurring = showAddRecurring;
App.app.editRecurringItem = editRecurringItem;
App.app.deleteRecurringItem = deleteRecurringItem;
App.app.toggleRecurringActive = toggleRecurringActive;
App.app.openSettings = openSettings;
App.app.closeSettings = closeSettings;
// ===== Background theme picker =====
const BG_PRESETS = [
  ['default','默认','#f5f6fa'],['white','纯白','#ffffff'],['paper','纸感','#faf9f6'],
  ['mist','雾灰','#eef2f7'],['lavender','淡紫','#f3f0ff'],['mint','薄荷','#eefaf3'],
  ['peach','蜜桃','#fff5ee'],['slate','岩灰','#e8eaf0']
];
function applyBgTheme(name){
  try{
    document.body.removeAttribute('data-bg');
    if(name && name!=='default') document.body.setAttribute('data-bg', name);
    localStorage.setItem('bg_theme', name||'default');
    document.querySelectorAll('#bgSwatches .bg-sw').forEach(function(el){
      el.style.outline = (el.dataset.bg===(name||'default')) ? '2px solid var(--pri)' : 'none';
      el.style.outlineOffset = '2px';
    });
  }catch(e){}
}
function toggleBgPicker(){
  var box = document.getElementById('bgSwatches');
  if(!box) return;
  if(box.style.display==='none' || !box.style.display){
    var cur = localStorage.getItem('bg_theme')||'default';
    box.innerHTML = BG_PRESETS.map(function(p){
      return '<div class="bg-sw" data-bg="'+p[0]+'" title="'+p[1]+'" onclick="applyBgTheme(\''+p[0]+'\')" style="width:34px;height:34px;border-radius:50%;background:'+p[2]+';cursor:pointer;border:1px solid var(--border);box-shadow:'+(p[0]===cur?'2px solid var(--pri)':'none')+';outline:'+(p[0]===cur?'2px solid var(--pri)':'none')+';outline-offset:2px"></div>';
    }).join('');
    box.style.display='flex';
  } else {
    box.style.display='none';
  }
}
(function(){ try{ var b=localStorage.getItem('bg_theme'); if(b&&b!=='default'){document.body.setAttribute('data-bg',b);} }catch(e){} })();

App.app.settingsAction = settingsAction;
