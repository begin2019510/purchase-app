// api.js - API Layer, Budget, Recurring
const API = API_BASE + '/api/items';
const EXPENSE_API = API_BASE + '/api/expenses';
var _budgetCache=null;
function getBudgets(){if(_budgetCache)return _budgetCache;try{_budgetCache=JSON.parse(localStorage.getItem('purchase_budgets')||'{}')}catch{_budgetCache={}}return _budgetCache}
function setBudgets(b){_budgetCache=b;localStorage.setItem('purchase_budgets',JSON.stringify(b));syncBudgetToServer(b)}
function getBudget(m){return getBudgets()[m]||0}
var _budgetDirty=false,_budgetSyncing=false;
async function syncBudgetToServer(b){
  if(_budgetSyncing){_budgetDirty=true;return}   // 正在写：标记脏，写完自动补一轮（合并最新值）
  _budgetSyncing=true;_budgetDirty=false;
  try{
    do{
      _budgetDirty=false;
      var payload=getBudgets();              // 总是发送当下最新状态，不发旧引用
      var token=getPin();
      var r=await fetch(API_BASE + '/api/budgets',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify({data:payload})});
      if(r.status===401){var nt=await refreshAccessToken();if(nt){await fetch(API_BASE + '/api/budgets',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+nt},body:JSON.stringify({data:payload})})}}
    }while(_budgetDirty);                     // 期间又有新改动 → 补发
  }catch(e){}
  _budgetSyncing=false;
}
async function loadBudgetFromServer(){
  try{
    var token=getPin();
    var r=await fetch(API_BASE + '/api/budgets',{headers:{'Authorization':'Bearer '+token}});
    if(r.status===401){var nt=await refreshAccessToken();if(nt){r=await fetch(API_BASE + '/api/budgets',{headers:{'Authorization':'Bearer '+nt}})}}
    if(!r.ok)return getBudgets();
    var d=await r.json();
    if(d&&d.data){if(_budgetDirty||_budgetSyncing)return getBudgets();  // 本地有未落盘的修改：拒绝旧数据回灌
    _budgetCache=d.data;localStorage.setItem('purchase_budgets',JSON.stringify(d.data));return d.data}
    return getBudgets();
  }catch(e){return getBudgets()}
}
function getBudgetNum(m){var b=getBudget(m);return(b&&typeof b==='object')?(b.total||0):(typeof b==='number'?b:0)}
// === 周预算系统 ===
function getMonthWeeks(ym){
  var parts=ym.split('-');var y=Number(parts[0]);var m=Number(parts[1]);
  var ld=new Date(y,m,0).getDate();
  var base=Math.floor(ld/4);var rem=ld%4;
  var w=[];var s=1;
  for(var i=0;i<4;i++){
    var days=base+(i<rem?1:0);
    w.push({num:i+1,start:s,end:s+days-1,startDate:ym+'-'+String(s).padStart(2,'0')});
    s+=days;
  }
  return w;
}
function getWeekForDate(ds,ym){
  if(!ds)return -1;
  if(typeof ds==="number"){var _d=new Date(ds+8*3600000);ds=_d.getUTCFullYear()+"-"+String(_d.getUTCMonth()+1).padStart(2,"0")+"-"+String(_d.getUTCDate()).padStart(2,"0")}
  var d=parseInt(ds.slice(8,10));
  var w=getMonthWeeks(ym);
  for(var i=0;i<w.length;i++){if(d>=w[i].start&&d<=w[i].end)return i}
  return -1;
}
function getWeekBudgets(m){const b=getBudgets();if(!b[m])return{total:0,perWeek:0,weeks:{}};if(typeof b[m]==='number')return{total:b[m],perWeek:0,weeks:{}};return{total:b[m].total||0,perWeek:b[m].perWeek||0,weeks:b[m].weeks||{}}}
function getWeekBudget(m,i){const wb=getWeekBudgets(m);if(wb.weeks[i]!==undefined)return wb.weeks[i];if(wb.perWeek>0)return wb.perWeek;return 0}
function setWeekBudgets(m,total,pw,wo){const b=getBudgets();const prev=(b[m]&&typeof b[m]==='object')?b[m]:{};b[m]={total:total,perWeek:pw||0,weeks:wo||{}};if(prev.additions)b[m].additions=prev.additions;setBudgets(b)}
function renderWeekBudgetInputs(m,total){
  const weeks=getMonthWeeks(m);
  const wb=getWeekBudgets(m);
  const container=document.getElementById('weekBudgetCards');
  if(!container)return;
  container.innerHTML='';
  weeks.forEach((w,i)=>{
    const card=document.createElement('div');
    card.style.cssText='background:var(--bg);border-radius:12px;padding:10px 12px;margin-bottom:8px';
    const header=document.createElement('div');
    header.style.cssText='display:flex;justify-content:space-between;align-items:center;margin-bottom:6px';
    header.innerHTML='<span style="font-size:12px;font-weight:600">第'+w.num+'周 <span style="color:var(--muted)">'+w.start+'-'+w.end+'日</span></span>';
    card.appendChild(header);
    const input=document.createElement('input');
    input.id='weekBudget_'+i;
    input.type='number';
    input.min='0';
    input.step='1';
    input.placeholder='¥0';
    input.value=wb.weeks[i]||'';
    input.style.cssText='width:100%;padding:8px;border:1.5px solid var(--border);border-radius:8px;font-size:14px';
    card.appendChild(input);
    container.appendChild(card);
  });
}

async function analyzeBudget(){
  const m=document.getElementById('budgetMonth').value||getThisMonth();
  const total=parseFloat(document.getElementById('budgetInput').value)||0;
  const weeks=getMonthWeeks(m);
  const wo={};
  weeks.forEach((w,i)=>{const el=document.getElementById('weekBudget_'+i);wo[i]=el?parseFloat(el.value)||0:0});
  const monthExpenses=expenses.filter(e=>{if(!e['日期'])return false;try{return getMonth(e['日期'])===m}catch{return false}});
  const totalOut=monthExpenses.filter(e=>e['类型']==='支出').reduce((s,e)=>s+Number(e['金额']||0),0);
  const catMap={};
  monthExpenses.filter(e=>e['类型']==='支出').forEach(e=>{const c=e['分类']||'其他';catMap[c]=(catMap[c]||0)+Number(e['金额']||0)});
  const catStr=Object.entries(catMap).sort((a,b)=>b[1]-a[1]).map(([k,v])=>k+':'+v.toFixed(0)+'元').join(', ');
  let histStr='';
  for(let off=1;off<=3;off++){
    const d=new Date();d.setMonth(d.getMonth()-off);
    const hm=d.toISOString().slice(0,7);
    const he=expenses.filter(e=>{if(!e['日期'])return false;try{return getMonth(e['日期'])===hm}catch{return false}});
    const ht=he.filter(e=>e['类型']==='支出').reduce((s,e)=>s+Number(e['金额']||0),0);
    if(ht>0)histStr+=hm+':'+ht.toFixed(0)+'元 ';
  }
  const weekStr=weeks.map((w,i)=>'第'+w.num+'周('+w.start+'-'+w.end+'日):'+(wo[i]||0)+'元').join(', ');
  const prompt='请分析我的预算并给出建议。\n\n【月份】'+m+'\n【月总预算】'+total+'元\n【每周预算】'+weekStr+'\n【本月已支出】'+totalOut.toFixed(0)+'元\n【支出分类】'+(catStr||'无')+'\n【历史数据】'+(histStr||'无')+'\n\n必须包含以下格式（严格遵守）：\n建议月预算：XXXX元\n第1周：XXX元\n第2周：XXX元\n第3周：XXX元\n第4周：XXX元\n\n其他分析和建议。';
  const el=document.getElementById('budgetAiResult');
  el.style.display='block';
  el.innerHTML='<div style="color:var(--muted)">AI 分析中...</div>';
  try{
    const r=await (await fetch(API_BASE + '/api/ai',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+getPin()},body:JSON.stringify({action:'budget-analyze',data:{prompt,month:m,totalBudget:total,weekBudgets:wo,expenses:expenses}})})).json();
    if(r&&(r.reply||r.data||r.ok)){
      const reply=r.data||r.reply||r.result||'';el.innerHTML='<div style="white-space:pre-wrap;line-height:1.6">'+esc(reply)+'</div>';
      const btn=document.createElement('button');
      btn.textContent='一键采用建议预算';
      btn.style.cssText='width:100%;margin-top:12px;padding:10px;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer';
      btn.onclick=function(){
        const mMatch=reply.match(/月预算[：:]\s*(\d[\d,.]*)/);
        if(mMatch){document.getElementById('budgetInput').value=parseFloat(mMatch[1].replace(/,/g,''))}
        const wMatches=[...reply.matchAll(/第(\d)周[：:]\s*(\d[\d,.]*)/g)];
        wMatches.forEach(function(wm){const idx=parseInt(wm[1])-1;const el=document.getElementById('weekBudget_'+idx);if(el)el.value=parseFloat(wm[2].replace(/,/g,''))});
        toast('已采用建议预算');
      };
      el.appendChild(btn);
    }else{el.innerHTML='<div style="color:var(--red)">分析失败</div>'}
  }catch(e){el.innerHTML='<div style="color:var(--red)">请求失败: '+e.message+'</div>'}
}





// ===== API =====
async function api(method,body,id){
  let url=API;
  const opts={method,headers:{'Content-Type':'application/json','Authorization':'Bearer '+getPin()}};
  if(method==='DELETE')url+='?id='+id;
  else if(body)opts.body=JSON.stringify(body);
  let r=await fetch(url,opts);
  if(r.status===401){
    const newToken=await refreshAccessToken();
    if(newToken){
      opts.headers['Authorization']='Bearer '+newToken;
      r=await fetch(url,opts);
    }
if(r.status===401){
      // refresh 也救不回（改密吊销 / token 作废）→ 清本地会话退回登录
      if(typeof clearTokens==='function')clearTokens();
      if(typeof setAuthLocked==='function')setAuthLocked(true);
      return{error:'会话已过期，请重新登录'}
    }
  }
  return r.json();
}
async function expenseApi(method,body,id){
  let url=EXPENSE_API;
  const opts={method,headers:{'Content-Type':'application/json','Authorization':'Bearer '+getPin()}};
  if(method==='DELETE')url+='?id='+id;
  else if(body)opts.body=JSON.stringify(body);
  let r=await fetch(url,opts);
  if(r.status===401){
    const newToken=await refreshAccessToken();
    if(newToken){
      opts.headers['Authorization']='Bearer '+newToken;
      r=await fetch(url,opts);
    }
    if(r.status===401){
      if(typeof clearTokens==='function')clearTokens();
      if(typeof setAuthLocked==='function')setAuthLocked(true);
      return{error:'会话已过期，请重新登录'}
    }
  }
  return r.json();
}

// ===== 固定支出 API =====
const RECURRING_API = API_BASE + '/api/recurring';
async function recurringApi(method, data) {
  const opts = { method, headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getPin() } };
  if (data && method !== 'GET') opts.body = JSON.stringify(data);
  let r = await fetch(RECURRING_API, opts);
  if (r.status === 401) {
    const newToken = await refreshAccessToken();
    if (newToken) { opts.headers['Authorization'] = 'Bearer ' + newToken; r = await fetch(RECURRING_API, opts); }
  }
  return r.json();
}

// ===== 固定支出自动记账 =====
async function checkRecurring() {
  try {
    const pin = getPin();
    if (!pin) return;
    const res = await fetch(RECURRING_API, { headers: { 'Authorization': 'Bearer ' + pin } });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok || !data.data || !data.data.items) return;
    const now = new Date(Date.now() + 8 * 3600000);
    const thisMonth = now.toISOString().slice(0, 7);
    let changed = false;
    for (const item of data.data.items) {
      if (!item.active) continue;
      if (item.lastGenerated >= thisMonth) continue;
      const day = String(item.dayOfMonth || 1).padStart(2, '0');
      const dateStr = thisMonth + '-' + day;
      const dateTs = new Date(dateStr + 'T12:00:00+08:00').getTime();
      const dup = expenses.find(e => e['备注'] && e['备注'].includes('[固定]') && e['备注'].includes(item.name) && getMonth(e['日期']) === thisMonth);
      if (dup) { item.lastGenerated = thisMonth; changed = true; continue; }
      await expenseApi('POST', {
        amount: item.amount, category: item.category || '其他',
        note: '[固定] ' + item.name + (item.note ? ' - ' + item.note : ''),
        date: dateStr + 'T09:00:00'
      });
      item.lastGenerated = thisMonth;
      changed = true;
    }
    if (changed) {
      await fetch(RECURRING_API, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + pin },
        body: JSON.stringify({ data: data.data })
      });
      try { var fresh = await expenseApi('GET'); if(fresh && Array.isArray(fresh)) expenses = fresh; } catch(e) {}
    }
  } catch (e) { console.error('checkRecurring error:', e); }
}

// ===== 分期自动生成 =====
// Installments tracked via items data in getPurchaseDeduction(), no expense records needed
async function checkInstallments() { /* disabled: shared budget pool model */ }
async function checkInstallments_DISABLED() {
  try {
    const pin = getPin();
    if (!pin) return;
    const now = new Date(Date.now() + 8 * 3600000);
    const thisMonth = now.toISOString().slice(0, 7);
    let changed = false;
    for (const item of items) {
      const totalPeriods = Number(item['分期期数']) || 0;
      const paid = Number(item['分期已还']) || 0;
      const startMonth = item['分期开始月'] || '';
      if (totalPeriods <= 0 || paid >= totalPeriods || !startMonth) continue;
      const sm = startMonth.split('-').map(Number);
      const tm = thisMonth.split('-').map(Number);
      const monthsDiff = (tm[0] - sm[0]) * 12 + (tm[1] - sm[1]);
      if (monthsDiff < paid || monthsDiff >= totalPeriods) continue;
      const amount = Number(item['分期金额']) || 0;
      console.log('INSTALLMENT_CHECK', { item: item['商品名称'], totalPeriods, paid, startMonth, monthsDiff, amount });
      if (amount <= 0) continue;
      const dup = expenses.find(e => e['备注'] && e['备注'].includes('[采购分期]') && e['备注'].includes(item['商品名称'] || '') && getMonth(e['日期']) === thisMonth);
      if (dup) { await api('PUT', { id: item.id, installmentPaid: monthsDiff + 1 }); item['分期已还'] = monthsDiff + 1; changed = true; continue; }
      const periodNum = monthsDiff + 1;
      const isLast = periodNum >= totalPeriods;
      const finalAmount = isLast ? (Number(item['单价'] || 0) * Number(item['数量'] || 1)) - amount * (totalPeriods - 1) : amount;
      await expenseApi('POST', {
        amount: finalAmount, type: '采购', category: item['分类'] || '其他',
        note: '[采购分期] ' + (item['商品名称'] || '') + ' (' + periodNum + '/' + totalPeriods + ')',
        date: thisMonth + '-01T09:00:00'
      });
      item['分期已还'] = periodNum;
      changed = true;
    }
    if (changed) { expenses = (await expenseApi('GET')) || expenses; }
  } catch (e) { console.error('checkInstallments error:', e); }
}

// ===== 固定支出管理 =====
let _recurringData = { items: [] };
async function loadRecurringData() {
  try {
    const pin = getPin();
    if (!pin) return;
    const res = await fetch(RECURRING_API, { headers: { 'Authorization': 'Bearer ' + pin } });
    if (res.ok) { const d = await res.json(); if (d.ok && d.data) _recurringData = d.data; }
  } catch {}
}
async function saveRecurringData() {
  try {
    const pin = getPin();
    if (!pin) return;
    await fetch(RECURRING_API, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + pin },
      body: JSON.stringify({ data: _recurringData })
    });
  } catch (e) { console.error('saveRecurring error:', e); }
}
function getFixedExpenseTotal() {
  return (_recurringData.items || []).filter(i => i.active).reduce((s, i) => s + (Number(i.amount) || 0), 0);
}


// 记账多图：currentImages = [{ref:'kv:key'|'data:...', preview:dataURL|null}]
// 单图旧变量保留给可能的外部引用，由 renderExpenseImageStrip 同步
let currentImages = [];
let currentImageData = '';
let currentImageKey = '';
function toggleDarkMode(){const isDark=document.body.classList.toggle('dark');localStorage.setItem('dark_mode',isDark?'1':'0');if(isDark){document.documentElement.classList.remove('light')}else{document.documentElement.classList.add('light')}var b=document.getElementById('darkModeBtn');if(b)b.title=isDark?'切换浅色':'暗色模式'}
(function(){if(localStorage.getItem('dark_mode')==='1'){document.body.classList.add('dark');var b=document.getElementById('darkModeBtn');if(b)b.title='切换浅色'}else if(!localStorage.getItem('dark_mode')&&window.innerWidth>768){}else if(localStorage.getItem('dark_mode')==='0'){document.documentElement.classList.add('light')}})();
function _compressToDataUrl(img){
  const canvas=document.createElement("canvas");const MAX=1600;
  let w=img.width,h=img.height;
  if(w>MAX){h=h*MAX/w;w=MAX}
  if(h>MAX){w=w*MAX/h;h=MAX}
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext("2d");ctx.drawImage(img,0,0,w,h);
  let q=0.92;let dataUrl=canvas.toDataURL("image/jpeg",q);
  while(dataUrl.length>2000000&&q>0.3){q-=0.1;dataUrl=canvas.toDataURL("image/jpeg",q)}
  return dataUrl;
}
function handleImageUpload(input){
  const files=Array.from(input.files||[]);
  if(!files.length)return;
  input.value='';
  let pending=files.length;
  const done=()=>{
    pending--;
    if(pending<=0){
      if(typeof renderExpenseImageStrip==='function')renderExpenseImageStrip();
    }
  };
  files.forEach(file=>{
    const reader=new FileReader();
    reader.onload=function(e){
      const img=new Image();
      img.onload=function(){
        try{currentImages.push({ref:_compressToDataUrl(img),preview:null});}catch(err){}
        done();
      };
      img.onerror=done;
      img.src=e.target.result;
    };
    reader.onerror=done;
    reader.readAsDataURL(file);
  });
}
function showFullscreenImg(src){document.getElementById('imgFullscreenImg').src=src;document.getElementById('imgFullscreen').classList.add('active')}

// === App.api namespace exports ===
App.api.api = api;
App.api.expenseApi = expenseApi;
App.api.recurringApi = recurringApi;
App.api.getBudgets = getBudgets;
App.api.setBudgets = setBudgets;
App.api.getBudget = getBudget;
App.api.syncBudgetToServer = syncBudgetToServer;
App.api.loadBudgetFromServer = loadBudgetFromServer;
App.api.getBudgetNum = getBudgetNum;
App.api.getMonthWeeks = getMonthWeeks;
App.api.getWeekForDate = getWeekForDate;
App.api.getWeekBudgets = getWeekBudgets;
App.api.getWeekBudget = getWeekBudget;
App.api.setWeekBudgets = setWeekBudgets;
App.api.renderWeekBudgetInputs = renderWeekBudgetInputs;
App.api.analyzeBudget = analyzeBudget;
App.api.checkRecurring = checkRecurring;
App.api.checkInstallments = checkInstallments;
App.api.loadRecurringData = loadRecurringData;
App.api.saveRecurringData = saveRecurringData;
App.api.getFixedExpenseTotal = getFixedExpenseTotal;

// 计算当月非分期采购支出（口径：orderRows + ACTIVE_BUY 白名单，与预算池一致）
function getDirectPurchaseSpend(month) {
  return orderRows().filter(function(i) {
    if (!isActiveBuy(i['状态'])) return false;
    if (getMonth(i['日期']) !== month) return false;
    return (Number(i['分期期数']) || 0) <= 1;
  }).reduce(function(s, i) {
    return s + (Number(i['单价']) || 0) * (Number(i['数量']) || 1);
  }, 0);
}

// 特殊净现金缓存：YYYY-MM → pay−refund（现金口径，与后端 summary.monthly_cash 一致）
// 特殊预算是月总预算的子预算，getBudgetPool 必须扣它，否则月底「剩余」虚高。
var specialCashByMonth = window.specialCashByMonth || {};
App.specialCashByMonth = specialCashByMonth;

function getSpecialNetCash(month) {
  if (!month) return 0;
  var v = specialCashByMonth[month];
  return Number(v) || 0;
}
App.api.getSpecialNetCash = getSpecialNetCash;
App.api.setSpecialNetCash = function (month, cash) {
  if (!month) return;
  specialCashByMonth[month] = Number(cash) || 0;
  window.specialCashByMonth = specialCashByMonth;
};

// 后台拉取某月特殊净现金（loadAll / 特殊页刷新时调用）
async function prefetchSpecialCash(month) {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return 0;
  try {
    var y = month.slice(0, 4), m = month.slice(5, 7);
    var token = typeof getPin === 'function' ? getPin() : '';
    var headers = token ? { 'Authorization': 'Bearer ' + token } : {};
    var url = API_BASE + '/api/special-budget/summary?year=' + y + '&month=' + m;
    var r = await fetch(url, { headers: headers, cache: 'no-store' });
    if (r.status === 401 && typeof refreshAccessToken === 'function') {
      var nt = await refreshAccessToken();
      if (nt) r = await fetch(url, { headers: { 'Authorization': 'Bearer ' + nt }, cache: 'no-store' });
    }
    if (!r.ok) return getSpecialNetCash(month);
    var j = await r.json();
    if (j && j.ok && j.summary) {
      App.api.setSpecialNetCash(month, j.summary.monthly_cash);
      return getSpecialNetCash(month);
    }
  } catch (e) { /* 特殊预算未开或网络失败：保持 0/缓存 */ }
  return getSpecialNetCash(month);
}
App.api.prefetchSpecialCash = prefetchSpecialCash;

// 共享预算池计算（修复：分期扣减使用getMonthInstallmentTotal处理跨月）
function getBudgetPool(month) {
  var totalBudget = getBudgetNum(month);
  var fixedDeduction = getFixedExpenseTotal();
  var installmentDeduction = typeof getMonthInstallmentTotal === "function" ? getMonthInstallmentTotal(month) : 0;
  var directPurchaseSpend = getDirectPurchaseSpend(month);
  var totalDeduction = fixedDeduction + installmentDeduction;
  var available = Math.max(totalBudget - totalDeduction, 0);
  var expenseSpend = (expenses || [])
    .filter(function(e) {
      if (e['类型'] !== '支出' || getMonth(e['日期']) !== month) return false;
      var note = e['备注'] || '';
      if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) return false;
      return true;
    })
    .reduce(function(s, e) { return s + Number(e['金额'] || 0); }, 0);
  // 特殊净现金（pay−refund）：子预算计入月总，与一般采购/记账同池只扣一次
  var specialSpend = getSpecialNetCash(month);
  var remaining = available - directPurchaseSpend - expenseSpend - specialSpend;
  var totalSpend = directPurchaseSpend + expenseSpend + specialSpend;
  return {
    totalBudget: totalBudget,
    fixedDeduction: fixedDeduction,
    installmentDeduction: installmentDeduction,
    directPurchaseSpend: directPurchaseSpend,
    totalDeduction: totalDeduction,
    available: available,
    expenseSpend: expenseSpend,
    specialSpend: specialSpend,
    totalSpend: totalSpend,
    remaining: remaining
  };
}

App.api.getDirectPurchaseSpend = getDirectPurchaseSpend;

// 计算某周的总支出（记账分摊支持）
function getWeekSpending(month, weekIndex) {
  return (expenses || []).filter(function(e) {
    if (e['类型'] !== '支出' || getMonth(e['日期']) !== month) return false;
    var note = e['备注'] || '';
    if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) return false;
    return true;
  }).reduce(function(s, e) {
    var splitWeeks = Number(e['分摊周数']) || 0;
    if (splitWeeks > 0) {
      var startWeek = Number(e['分摊开始周']) || 0;
      var offset = weekIndex - startWeek;
      if (offset < 0 || offset >= splitWeeks) return s;
      return s + Number(e['金额'] || 0) / splitWeeks;
    }
    if (getWeekForDate(e['日期'], month) !== weekIndex) return s;
    return s + Number(e['金额'] || 0);
  }, 0);
}

// 动态周预算：从当前周视角计算，所有当前+未来周共享同一额度
// 口径必须与 getBudgetPool().remaining 一致：剩余池 = 可用池 − 固定 − 分期 − 采购 − 记账。
function getDynamicWeekBudget(month, weekIndex) {
  var pool = getBudgetPool(month);
  if (pool.available <= 0) return 0;
  var weeks = getMonthWeeks(month);
  var totalWeeks = weeks.length;
  var now = new Date(Date.now() + 8*3600000);
  var today = now.toISOString().slice(0, 10);
  var thisMonth = today.slice(0, 7);

  // 过去的月份：保持原始均分，不按剩余池重算
  if (month < thisMonth) return pool.available / totalWeeks;

  var currentWeek = month === thisMonth ? getWeekForDate(today, month) : 0;
  if (currentWeek < 0) currentWeek = 0;

  // Past weeks: show original equal share
  if (weekIndex < currentWeek) {
    return pool.available / totalWeeks;
  }

  // 当前+未来周：平分「剩余池」（已扣固定/分期/采购/记账）。
  // 本周已花的钱加回额度，使「额度−本周支出」= 本周剩余，且各周剩余之和 = 总剩余。
  var remainingWeeks = totalWeeks - currentWeek;
  if (remainingWeeks <= 0) return 0;
  var poolLeft = Math.max(pool.remaining, 0);
  if (poolLeft <= 0) return 0;
  var quota = poolLeft / remainingWeeks;
  if (weekIndex === currentWeek) quota += getWeekSpending(month, currentWeek);
  return quota;
}
App.api.getWeekSpending = getWeekSpending;
App.api.getDynamicWeekBudget = getDynamicWeekBudget;
App.api.getBudgetPool = getBudgetPool;
App.api.toggleDarkMode = toggleDarkMode;
App.api.handleImageUpload = handleImageUpload;
App.api.showFullscreenImg = showFullscreenImg;
