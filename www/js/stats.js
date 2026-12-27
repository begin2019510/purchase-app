// stats.js - Chart Functions & Statistics
function barChart(entries, maxVal, colorFn) {
  if (!entries.length) return '';
  const max = maxVal || Math.max(...entries.map(e => e[1]));
  return entries.map(([label, val]) => {
    const pct = max > 0 ? (val / max * 100) : 0;
    const color = colorFn ? colorFn(label) : 'var(--pri)';
    return `<div class="chart-row"><span class="chart-label">${esc(label)}</span><div class="chart-bar-bg"><div class="chart-bar-fill" style="width:${pct}%;background:${color}"></div></div><span class="chart-val">¥${val.toFixed(0)}</span></div>`;
  }).join('');
}
function donutChart(entries, size, label) {
  if (!entries.length) return '<div class="empty-chart">暂无数据</div>';
  const total = entries.reduce((s, e) => s + e[1], 0);
  const cx = size / 2, cy = size / 2;
  const t = Math.max(size * 0.14, 14);
  const r = (size - t) / 2;
  const C = 2 * Math.PI * r;
  let segs = '', cum = 0;
  entries.forEach(([l, v]) => {
    if (v <= 0) return;
    const pct = v / total;
    const L = pct * C;
    const color = catColor(l);
    segs += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${t}"
      stroke-dasharray="${L} ${C - L}" stroke-dashoffset="${-cum}"
      transform="rotate(-90 ${cx} ${cy})" class="donut-seg"/>`;
    cum += L;
  });
  return `<div class="donut-wrap"><svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="${t}"/>
    ${segs}
    <text x="${cx}" y="${cy - 5}" text-anchor="middle" font-size="${size*0.12}" font-weight="800" fill="var(--text)">¥${total.toFixed(0)}</text>
    <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="11" fill="var(--muted)">${esc(label||'总计')}</text>
  </svg></div>`;
}
function donutLegend(entries, total) {
  return `<div class="donut-legend">${entries.map(([l, v]) => {
    const pct = total ? (v / total * 100).toFixed(1) : 0;
    return `<div class="dl-item"><span class="dl-dot" style="background:${catColor(l)}"></span><span class="dl-label">${esc(l)}</span><span class="dl-bar"><span class="dl-fill" style="width:${pct}%;background:${catColor(l)}"></span></span><span class="dl-val">¥${v.toFixed(0)}</span><span class="dl-pct">${pct}%</span></div>`;
  }).join('')}</div>`;
}
function miniCards(items) {
  return `<div class="mini-grid">${items.map(([icon, label, val, color]) => 
    `<div class="mini-card"><div class="mini-icon">${icon}</div><div class="mini-val" style="color:${color||'var(--text)'}">${val}</div><div class="mini-lbl">${label}</div></div>`
  ).join('')}</div>`;
}

// ===== SVG 趋势图 =====
function lineChart(data, opts={}){
  // data: [{label, value, color?}]
  const isDesktop=typeof window!=='undefined'&&window.innerWidth>768;const W=opts.width||(isDesktop?600:340), H=opts.height||(isDesktop?280:140), pad={t:20,r:12,b:24,l:36};
  const cw=W-pad.l-pad.r, ch=H-pad.t-pad.b;
  if(!data.length)return '<div class="empty-chart">暂无数据</div>';
  const vals=data.map(d=>d.value);
  const maxV=Math.max(...vals,1);
  const minV=0;
  const range=maxV-minV||1;
  const stepX=data.length>1?cw/(data.length-1):cw;
  const color=opts.color||'var(--pri)';
  // 生成点坐标
  const pts=data.map((d,i)=>({
    x:pad.l+(data.length>1?i*stepX:cw/2),
    y:pad.t+ch-(d.value-minV)/range*ch,
    v:d.value, label:d.label, color:d.color||color
  }));
  // 折线path
  const linePath=pts.map((p,i)=>(i===0?'M':'L')+p.x+','+p.y).join(' ');
  // 面积path
  const areaPath=linePath+` L${pts[pts.length-1].x},${pad.t+ch} L${pts[0].x},${pad.t+ch} Z`;
  // 网格线
  const gridLines=4;
  let grid='';
  for(let i=0;i<=gridLines;i++){
    const y=pad.t+ch*i/gridLines;
    const v=maxV-range*i/gridLines;
    grid+=`<line x1="${pad.l}" y1="${y}" x2="${W-pad.r}" y2="${y}" class="trend-grid"/>`;
    grid+=`<text x="${pad.l-4}" y="${y+3}" class="trend-val" style="text-anchor:end;font-size:8px">¥${v>=1000?(v/1000).toFixed(1)+'k':v.toFixed(0)}</text>`;
  }
  // X轴标签（每隔几个显示）
  const labelStep=data.length<=7?1:data.length<=14?2:Math.ceil(data.length/7);
  let xLabels='';
  pts.forEach((p,i)=>{
    if(i%labelStep===0||i===pts.length-1){
      xLabels+=`<text x="${p.x}" y="${H-4}" class="trend-label">${p.label}</text>`;
    }
  });
  // 圆点
  let dots='';
  pts.forEach(p=>{
    if(p.v>0){
      dots+=`<circle cx="${p.x}" cy="${p.y}" r="3" fill="var(--card)" stroke="${p.color}" stroke-width="2" class="trend-dot"/>`;
    }
  });
  return `<div class="trend-chart"><svg class="trend-svg" viewBox="0 0 ${W} ${H}">
    ${grid}
    <path d="${areaPath}" fill="${color}" class="trend-area"/>
    <path d="${linePath}" stroke="${color}" class="trend-line"/>
    ${dots}${xLabels}
  </svg></div>`;
}

function barChartV(data, opts={}){
  // data: [{label, value, color?}]
  const isDesktop=typeof window!=='undefined'&&window.innerWidth>768;const W=opts.width||(isDesktop?600:340), H=opts.height||(isDesktop?260:130), pad={t:16,r:8,b:28,l:8};
  const cw=W-pad.l-pad.r, ch=H-pad.t-pad.b;
  if(!data.length)return '<div class="empty-chart">暂无数据</div>';
  const maxV=Math.max(...data.map(d=>d.value),1);
  const barW=Math.min(cw/data.length*0.6,36);
  const gap=cw/data.length;
  const color=opts.color||'var(--pri)';
  // 网格
  const gridLines=3;
  let grid='';
  for(let i=0;i<=gridLines;i++){
    const y=pad.t+ch*i/gridLines;
    const v=maxV-maxV*i/gridLines;
    grid+=`<line x1="${pad.l}" y1="${y}" x2="${W-pad.r}" y2="${y}" class="trend-grid"/>`;
    grid+=`<text x="${pad.l}" y="${y-3}" class="trend-val" style="font-size:8px">¥${v>=1000?(v/1000).toFixed(1)+'k':v.toFixed(0)}</text>`;
  }
  let bars='';
  data.forEach((d,i)=>{
    const x=pad.l+i*gap+(gap-barW)/2;
    const bh=Math.max(d.value/maxV*ch,2);
    const y=pad.t+ch-bh;
    const c=d.color||color;
    bars+=`<rect x="${x}" y="${y}" width="${barW}" height="${bh}" rx="3" fill="${c}" opacity="0.85">
      <animate attributeName="height" from="0" to="${bh}" dur="0.5s" fill="freeze"/>
      <animate attributeName="y" from="${pad.t+ch}" to="${y}" dur="0.5s" fill="freeze"/>
    </rect>`;
    bars+=`<text x="${x+barW/2}" y="${H-8}" class="trend-label">${d.label}</text>`;
    if(d.value>0){
      bars+=`<text x="${x+barW/2}" y="${y-4}" class="trend-tooltip">¥${d.value>=1000?(d.value/1000).toFixed(1)+'k':d.value.toFixed(0)}</text>`;
    }
  });
  return `<div class="trend-chart"><svg class="trend-svg" viewBox="0 0 ${W} ${H}">
    ${grid}${bars}
  </svg></div>`;
}

// 镜像/固定流水不进「一般记账」口径（与 getBudgetPool.expenseSpend / report exp 一致）
function isGeneralExpenseNote(e) {
  var note = String((e && e['备注']) || '');
  if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) return false;
  return true;
}

function getMonthDailyData(expenses, monthStr, type='支出'){
  // 按天聚合某月数据（排除 [固定]/[采购]/[采购分期]，与预算一般记账同口径）
  const days=new Date(parseInt(monthStr.slice(0,4)),parseInt(monthStr.slice(5,7)),0).getDate();
  const result=[];
  for(let d=1;d<=days;d++){
    const ds=monthStr+'-'+String(d).padStart(2,'0');
    const dayTotal=expenses.filter(e=>{
      if(!e['日期']||e['类型']!==type)return false;
      if(!isGeneralExpenseNote(e))return false;
      try{return e['日期'].slice(0,10)===ds}catch{return false}
    }).reduce((s,e)=>s+Number(e['金额']||0),0);
    result.push({label:d+'',value:dayTotal});
  }
  return result;
}

function getWeekData(expenses, monthStr, type='支出'){
  // 按周聚合某月数据（排除镜像/固定流水）
  const days=new Date(parseInt(monthStr.slice(0,4)),parseInt(monthStr.slice(5,7)),0).getDate();
  const weeks=[];
  let weekStart=1;
  while(weekStart<=days){
    const weekEnd=Math.min(weekStart+6,days);
    let total=0;
    for(let d=weekStart;d<=weekEnd;d++){
      const ds=monthStr+'-'+String(d).padStart(2,'0');
      total+=expenses.filter(e=>{
        if(!e['日期']||e['类型']!==type)return false;
        if(!isGeneralExpenseNote(e))return false;
        try{return e['日期'].slice(0,10)===ds}catch{return false}
      }).reduce((s,e)=>s+Number(e['金额']||0),0);
    }
    weeks.push({label:`${weekStart}-${weekEnd}`,value:total});
    weekStart=weekEnd+1;
  }
  return weeks;
}


// ===== 周视图 =====
function animateNumber(el, target, duration) {
  var start = performance.now();
  function tick(now) {
    var progress = Math.min((now - start) / duration, 1);
    var eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = '\u00a5' + Math.round(target * eased);
    if (progress < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function renderStats() { console.log('renderStats START');
  const thisMonth = getViewMonth();
  // 断点前月份：聚合一律为 0（导航已拦，兜底）
  const pool = getBudgetPool(thisMonth);
  const monthName = thisMonth.slice(5).replace(/^0/, '') + '月';

  // 数据（口径：orderRows + ACTIVE_BUY；状态分布按需求）
  const monthItems = orderRows().filter(i => isActiveBuy(i['状态']) && getMonth(i['日期']) === thisMonth && (typeof dateInDataRange !== 'function' || dateInDataRange(i['日期'])));
  const statusMap = {};
  needsList.forEach(n => { const s = n['状态'] || '对比中'; statusMap[s] = (statusMap[s] || 0) + 1; });
  const monthExpenses = expenses.filter(e => {
    if (!e['日期']) return false;
    if (typeof dateInDataRange === 'function' && !dateInDataRange(e['日期'])) return false;
    try { return getMonth(e['日期']) === thisMonth } catch { return false }
  });
  // 一般记账：排除 [固定]/[采购]/[采购分期]（与 pool.expenseSpend / report exp 一致）
  const totalOut = monthExpenses.filter(e => {
    if (e['类型'] !== '支出') return false;
    return isGeneralExpenseNote(e);
  }).reduce((s, e) => s + Number(e['金额'] || 0), 0);

  // 分类/平台按「本月实际采购消耗」汇总：分期商品只计本月分期金额，与 hero 的 直接+分期 同口径
  const pCatMap = {};
  orderRows().forEach(i => {
    if (typeof dateInDataRange === 'function' && i['日期'] && !dateInDataRange(i['日期'])) return;
    const v = getItemMonthPurchaseAmount(i, thisMonth);
    if (v > 0) { const c = i['分类'] || '其他'; pCatMap[c] = (pCatMap[c] || 0) + v; }
  });
  const pCatEntries = Object.entries(pCatMap).sort((a, b) => b[1] - a[1]);
  const pPlatMap = {};
  orderRows().forEach(i => {
    if (typeof dateInDataRange === 'function' && i['日期'] && !dateInDataRange(i['日期'])) return;
    const v = getItemMonthPurchaseAmount(i, thisMonth);
    if (v > 0) { const p = i['平台'] || '其他'; pPlatMap[p] = (pPlatMap[p] || 0) + v; }
  });
  const pPlatEntries = Object.entries(pPlatMap).sort((a, b) => b[1] - a[1]);
  const eCatMap = {};
  monthExpenses.filter(e => e['类型'] === '支出' && isGeneralExpenseNote(e)).forEach(e => { const c = e['分类'] || '其他'; eCatMap[c] = (eCatMap[c] || 0) + Number(e['金额'] || 0); });
  const eCatEntries = Object.entries(eCatMap).sort((a, b) => b[1] - a[1]);

  let html = '';
  // 最新周报/月报各一张卡片（点击进入专属界面；数据由 fetchMyReport 缓存）
  if(window._myReports===undefined){
    window._myReports={weekly:null,monthly:null};
    if(typeof fetchMyReport==='function'){fetchMyReport().then(function(){if(currentTab==='stats'){try{renderStats()}catch(e){}}});}
  }
  var _reps=[];
  if(window._myReports){ if(window._myReports.weekly)_reps.push(window._myReports.weekly); if(window._myReports.monthly)_reps.push(window._myReports.monthly); }
  if(!_reps.length&&window._myReport&&window._myReport.data)_reps.push(window._myReport); // 兼容旧缓存
  if(!_reps.length){
    html += '<div class="stats-section" style="margin-bottom:12px;opacity:.75">'
      + '<div style="font-size:13px;font-weight:600">周报 / 月报</div>'
      + '<div style="font-size:12px;color:var(--muted);margin-top:6px">每段周结束及每月1日晚8点后生成，生成后此处可查看并自动弹窗</div></div>';
  }
  _reps.forEach(function(rep){
    var _d=rep&&rep.data;
    if(!_d)return;
    var _period=_d.period==='monthly'?'monthly':'weekly';
    var _dc=_d.deltaGood===true?'var(--green)':_d.deltaGood===false?'var(--red)':'var(--muted)';
    html += '<article class="stats-section report-card" data-period="'+_period+'" role="button" tabindex="0" aria-label="查看'+(_period==='weekly'?'周报':'月报')+'详情" onclick="openReportModal(this.dataset.period)" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openReportModal(this.dataset.period)}">'
      + '<div style="display:flex;justify-content:space-between;align-items:center">'
      + '<div style="font-size:13px;font-weight:600">'+(_period==='weekly'?'周报':'月报')
      + ' <span style="font-weight:400;font-size:11px;color:var(--muted);margin-left:4px">'+esc(_d.rangeText||'')+'</span></div>'
      + '<span style="font-size:12px;color:var(--pri);font-weight:700">查看详情 ›</span></div>'
      + '<div style="display:flex;align-items:baseline;gap:10px;margin-top:8px">'
      + '<span class="a-num" style="font-size:24px;font-weight:600;letter-spacing:-.5px">¥'+Number(_d.total||0).toLocaleString('zh-CN')+'</span>'
      + '<span style="font-size:13px;font-weight:700;color:'+_dc+'">较'+esc(_d.prevLabel||'')+' '+esc(_d.deltaText||'')+'</span>'
      + '</div></article>';
  });
  const _isCur = thisMonth===getThisMonth();
  html += '<div style="display:flex;justify-content:center;align-items:center;gap:8px;margin-bottom:12px">'
    + '<button type="button" class="chip" onclick="shiftViewMonth(-1)" aria-label="上个月">‹</button>'
    + '<span class="chip active" style="min-width:100px;text-align:center">'+monthLabel(thisMonth)+'</span>'
    + '<button type="button" class="chip" onclick="shiftViewMonth(1)" aria-label="下个月"'+(_isCur?' disabled':'')+'>›</button>'
    + '</div>';

  // ===== AI 支出分析（月度报告 + 追问，挂载后由 ai-expense.js 渲染）=====
  if (typeof aixIsAdmin === 'function' && aixIsAdmin()) html += '<div id="aiExpenseMount"></div>';

  // ===== 审计入口（勾稽对账 · 差异定位 · 变更留痕）=====
  html += '<div class="pv-entry dash-entry" onclick="openAudit()" role="button" tabindex="0" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openAudit()}" aria-label="打开审计">'
    + '<div class="pv-entry-icon" aria-hidden="true">'+uiIcon('list')+'</div>'
    + '<div class="pv-entry-main"><div class="pv-entry-title">审计</div>'
    + '<div class="pv-entry-sub">勾稽对账差异为 0；差在哪逐项核对；动过什么全程留痕</div></div>'
    + '<div class="pv-entry-arrow">打开 ›</div></div>';

  // ===== 仪表盘入口（飞书式 KPI + 可自定义图卡）=====
  html += '<div class="pv-entry dash-entry" onclick="openDashboard()" role="button" tabindex="0" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openDashboard()}" aria-label="打开仪表盘">'
    + '<div class="pv-entry-icon" aria-hidden="true">'+uiIcon('chart')+'</div>'
    + '<div class="pv-entry-main"><div class="pv-entry-title">仪表盘</div>'
    + '<div class="pv-entry-sub">KPI 总览 + 可自定义图卡，一目了然</div></div>'
    + '<div class="pv-entry-arrow">打开 ›</div></div>';

  // ===== 自定义日期区间小结 =====
  (function () {
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const first = thisMonth + '-01';
    const dsDay = typeof dataStartDay === 'function' ? dataStartDay() : '2026-07-01';
    let s = (window._rangeFrom || first);
    let e = (window._rangeTo || today);
    if (s > today) s = first;
    if (e > today) e = today;
    if (s < dsDay) s = dsDay;
    if (s > e) { s = e < dsDay ? dsDay : e; if (s > e) s = e; }
    html += '<div class="stats-section" style="margin-bottom:12px">'
      + '<div style="font-size:13px;font-weight:700;margin-bottom:8px">自定义区间小结 <span style="font-weight:400;font-size:11px;color:var(--muted-2)">只计 ' + dsDay + ' 起</span></div>'
      + '<div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">'
      + '<div class="form-group" style="flex:1;min-width:120px;margin:0"><label>从</label>'
      + '<input type="date" id="rangeFrom" value="' + esc(s) + '" min="' + dsDay + '" max="' + today + '"></div>'
      + '<div class="form-group" style="flex:1;min-width:120px;margin:0"><label>到</label>'
      + '<input type="date" id="rangeTo" value="' + esc(e) + '" min="' + dsDay + '" max="' + today + '"></div>'
      + '<button class="chip active" style="padding:11px 16px;border:none;cursor:pointer;font-weight:700" onclick="openRangeSummary()">生成小结</button>'
      + '</div></div>';
  })();

  // ===== 预算池瀑布流 =====
  if (pool.totalBudget > 0) {
    // 一般预算使用率只含采购+记账；特殊特批单独成行，不混进一般已用
    const generalUsed = pool.generalUsed != null
      ? pool.generalUsed
      : (pool.directPurchaseSpend + pool.expenseSpend);
    const poolUsed = generalUsed;
    const specialSpend = pool.specialSpend || 0;
    const generalRemaining = pool.generalRemaining != null ? pool.generalRemaining : pool.remaining;
    const usagePct = pool.available > 0 ? Math.min(poolUsed / pool.available * 100, 100) : 0;
    const barColor = usagePct > 90 ? "var(--red)" : usagePct > 70 ? "var(--orange)" : "var(--green)";
    html += '<div class="budget-waterfall">';
    // Header: total budget
    html += '<div class="budget-waterfall-header">';
    html += '<div class="budget-waterfall-title">' + monthName + '预算总池'
      + '<button type="button" onclick="App.budget.openBudgetHistory()" style="margin-left:6px;padding:3px 8px;border:1px solid var(--border);border-radius:8px;background:var(--card);color:var(--pri);font-size:11px;font-weight:700;cursor:pointer">历史</button></div>';
    html += '<div class="budget-waterfall-big" data-animate-num="' + pool.totalBudget + '">\u00a50</div>';
    html += '</div>';
    // Deduction rows
    html += '<div class="budget-deductions">';
    if (pool.fixedDeduction > 0) {
      html += '<div class="budget-deduction-row"><span>固定支出</span><span style="color:var(--orange);font-weight:700">-\u00a5' + pool.fixedDeduction.toFixed(0) + '</span></div>';
    }
    if (pool.installmentDeduction > 0) {
      html += '<div class="budget-deduction-row"><span>分期还款</span><span style="color:#8b5cf6;font-weight:700">-\u00a5' + pool.installmentDeduction.toFixed(0) + '</span></div>';
    }
    html += '</div>';
    // Divider
    html += '<hr class="budget-waterfall-divider">';
    // Available pool
    html += '<div class="budget-available">';
    html += '<div class="budget-available-label">可用预算池</div>';
    html += '<div class="budget-available-num" data-animate-num="' + pool.available + '" data-animate-delay="500">\u00a50</div>';
    html += '</div>';
    // Progress bar
    const dedPct = pool.totalBudget > 0 ? Math.min((pool.fixedDeduction + pool.installmentDeduction) / pool.totalBudget * 100, 100) : 0;
    const usePct = pool.available > 0 ? Math.min(poolUsed / pool.available * 100, 100) : 0;
    html += '<div class="budget-progress-bar">';
    html += '<div class="budget-progress-fill" id="budgetPoolFill" data-width="' + usePct.toFixed(1) + '" style="background:' + barColor + '"></div>';
    html += '</div>';
    html += '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted)">';
    html += '<span>' + usePct.toFixed(0) + '% 一般已用</span>';
    html += '<span>\u00a5' + poolUsed.toFixed(0) + ' / \u00a5' + pool.available.toFixed(0) + '</span>';
    html += '</div>';
    // Detail cards：一般一组（采/记/一般剩余）；特批只单独一行进统计，不参与剩余、无「合计剩余」
    const remColor = generalRemaining >= 0 ? "var(--green)" : "var(--red)";
    html += '<div class="budget-detail-cards">';
    html += '<div class="budget-detail-card"><div style="font-size:11px;color:var(--muted)">采购</div><div style="font-size:18px;font-weight:800;margin-top:4px">¥' + pool.directPurchaseSpend.toFixed(0) + '</div></div>';
    html += '<div class="budget-detail-card"><div style="font-size:11px;color:var(--muted)">记账</div><div style="font-size:18px;font-weight:800;margin-top:4px">¥' + pool.expenseSpend.toFixed(0) + '</div></div>';
    html += '<div class="budget-detail-card"><div style="font-size:11px;color:var(--muted)">一般剩余</div><div style="font-size:18px;font-weight:800;margin-top:4px;color:' + remColor + '">¥' + generalRemaining.toFixed(0) + '</div></div>';
    html += '</div>';
    html += '<div style="font-size:10px;color:var(--muted-2);margin-top:6px;text-align:center">一般剩余 = 可用池 − 采 − 记（不扣特批）</div>';
    if (specialSpend) {
      html += '<div class="budget-detail-cards" style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">';
      html += '<div class="budget-detail-card"><div style="font-size:11px;color:var(--muted)">特批净现金</div><div style="font-size:18px;font-weight:800;margin-top:4px">¥' + specialSpend.toFixed(0) + '</div><div style="font-size:10px;color:var(--muted-2);margin-top:2px">单独统计 · 不占一般剩余</div></div>';
      html += '</div>';
    }
    // 本月总支出：直购+分期月供+记账+特批（花了多少钱；不是剩余，不与一般池混扣）
    const cashOutTotal = pool.directPurchaseSpend + pool.installmentDeduction + pool.expenseSpend + specialSpend;
    html += '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">'
      + '<div><div style="font-size:12px;font-weight:700">本月总支出</div>'
      + '<div style="font-size:10px;color:var(--muted-2);margin-top:2px">采 ¥' + pool.directPurchaseSpend.toFixed(0)
      + ' + 分期 ¥' + pool.installmentDeduction.toFixed(0)
      + ' + 记 ¥' + pool.expenseSpend.toFixed(0)
      + (specialSpend ? ' + 特批 ¥' + specialSpend.toFixed(0) : '')
      + ' · 含分期/特批现金，与「一般剩余」分开口径</div></div>'
      + '<div data-cash-out="' + cashOutTotal.toFixed(0) + '" style="font-size:22px;font-weight:800;color:var(--red)">¥' + cashOutTotal.toFixed(0) + '</div>'
      + '</div>';
    html += '</div>';
  }
  // ===== 存下（收入 − 记账 − 采购直购 − 分期月供 − 特批净现金）· 自 2026-07 =====
  if (typeof getSavingsSummary === 'function') {
    const _sav = getSavingsSummary(getThisMonth());
    const _curSaved = (typeof getMonthSaved === 'function') ? getMonthSaved(thisMonth) : null;
    const _curIn = (typeof getMonthIncome === 'function') ? getMonthIncome(thisMonth) : 0;
    const _curColor = _curSaved == null ? 'var(--text)' : (_curSaved >= 0 ? 'var(--green)' : 'var(--red)');
    const _cumColor = _sav.saved >= 0 ? 'var(--green)' : 'var(--red)';
    html += '<div class="stats-section" style="margin-bottom:12px">'
      + '<div class="stats-section-title">存下 <span style="font-weight:400;font-size:11px;color:var(--muted)">收入 − 各项支出 · 自 ' + SAVINGS_START + '</span></div>'
      + '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:8px">'
      + '<div style="flex:1;min-width:100px;text-align:center;padding:10px;background:var(--bg);border-radius:10px"><div style="font-size:11px;color:var(--muted)">本月收入</div><div style="font-size:20px;font-weight:800;margin-top:2px;color:var(--green)">¥' + _curIn.toFixed(0) + '</div></div>'
      + '<div style="flex:1;min-width:100px;text-align:center;padding:10px;background:var(--bg);border-radius:10px"><div style="font-size:11px;color:var(--muted)">本月存下</div><div style="font-size:20px;font-weight:800;margin-top:2px;color:' + _curColor + '">' + (_curSaved == null ? '—' : '¥' + _curSaved.toFixed(0)) + '</div></div>'
      + '<div style="flex:1;min-width:120px;text-align:center;padding:10px;background:var(--bg);border-radius:10px"><div style="font-size:11px;color:var(--muted)">累计存下</div><div style="font-size:20px;font-weight:800;margin-top:2px;color:' + _cumColor + '">¥' + _sav.saved.toFixed(0) + '</div><div style="font-size:10px;color:var(--muted-2);margin-top:2px">收 ¥' + _sav.income.toFixed(0) + ' · 支 ¥' + _sav.out.toFixed(0) + '</div></div>'
      + '</div>';
    if (typeof getMonthCashOutParts === 'function') {
      const _parts = getMonthCashOutParts(thisMonth);
      html += '<div style="background:var(--card);border-radius:12px;padding:10px 12px;margin-bottom:8px;box-shadow:var(--shadow-1);font-size:11px;color:var(--muted-2);line-height:1.6">'
        + '<b style="color:var(--text)">本月怎么算的</b> 收入 <b style="color:var(--green)">+¥' + _curIn.toFixed(0) + '</b> - 记账 <b>¥' + _parts.expense.toFixed(0) + '</b> - 采购 <b>¥' + _parts.purchase.toFixed(0) + '</b> - 分期 <b>¥' + _parts.installment.toFixed(0) + '</b> - 特批 <b>¥' + _parts.special.toFixed(0) + '</b> = 存下 <b style="color:' + _curColor + '">¥' + (_curSaved == null ? '—' : _curSaved.toFixed(0)) + '</b>'
        + '<br>支出合计 ¥' + _parts.total.toFixed(0) + '（记账页本月支出只是日常记账，不含采购/分期/特批）</div>';
    }
    if (_sav.rows && _sav.rows.length) {

      html += '<div style="background:var(--card);border-radius:12px;padding:4px 12px;box-shadow:var(--shadow-1)">';
      _sav.rows.slice().reverse().forEach(function (r) {
        const c = r.saved >= 0 ? 'var(--green)' : 'var(--red)';
        html += '<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid var(--border);font-size:12px">'
          + '<span style="flex:1;font-weight:700">' + r.month + '</span>'
          + '<span style="color:var(--green);min-width:64px;text-align:right">收 ¥' + r.income.toFixed(0) + '</span>'
          + '<span style="color:var(--red);min-width:64px;text-align:right">支 ¥' + r.out.toFixed(0) + '</span>'
          + '<span style="color:' + c + ';font-weight:800;min-width:72px;text-align:right">存 ¥' + r.saved.toFixed(0) + '</span>'
          + '</div>';
      });
      html += '</div>';
    }
    html += '</div>';
  }
  // Tab 切换
  html += `<div class="stats-tabs">
    <div class="stats-tab active" id="statsTabPurchase" onclick="switchStatsTab('purchase')">采购</div>
    <div class="stats-tab" id="statsTabExpense" onclick="switchStatsTab('expense')">记账</div>
  </div>`;

  // ===== 采购 =====
  html += `<div id="statsSectionPurchase">`;

  // 本月采购扣减 - hero number
  html += `<div class="stats-hero">
    <div class="stats-hero-label">${monthName}采购消耗</div>
    <div class="stats-hero-num">¥${(pool.directPurchaseSpend + pool.installmentDeduction).toFixed(0)}</div>
    <div class="stats-hero-sub">${monthItems.length}件商品${pool.directPurchaseSpend > 0 ? ' · 直接 ¥' + pool.directPurchaseSpend.toFixed(0) : ''}${pool.installmentDeduction > 0 ? ' · 分期 ¥' + pool.installmentDeduction.toFixed(0) : ''}</div>
  </div>`;

  // 分期概况：列出「本月计入消耗」的分期（含更早购买、本月仍在还款的），与分类/hero 同口径
  const installmentItems = orderRows().filter(i => getItemMonthInstallmentAmount(i, thisMonth) > 0);
  if (installmentItems.length > 0) {
    const instTotalPrice = installmentItems.reduce((s, i) => s + (Number(i['单价']) || 0) * (Number(i['数量']) || 1), 0);
    const instMonthAmt = installmentItems.reduce((s, i) => s + getItemMonthInstallmentAmount(i, thisMonth), 0);
    html += '<div class="stats-section" style="margin-bottom:12px"><div class="stats-section-title">分期采购 <span style="font-weight:400;font-size:11px;color:var(--muted)">（一般预算 · 大额特批不在此）</span></div>';
    html += '<div style="display:flex;gap:12px;margin-bottom:10px">';
    html += '<div style="flex:1;text-align:center;padding:10px;background:var(--bg);border-radius:10px"><div style="font-size:11px;color:var(--muted)">本月还款商品</div><div style="font-size:20px;font-weight:800;margin-top:4px">' + installmentItems.length + '件</div></div>';
    html += '<div style="flex:1;text-align:center;padding:10px;background:var(--bg);border-radius:10px"><div style="font-size:11px;color:var(--muted)">商品总价</div><div style="font-size:20px;font-weight:800;margin-top:4px">¥' + instTotalPrice.toFixed(0) + '</div></div>';
    html += '<div style="flex:1;text-align:center;padding:10px;background:var(--bg);border-radius:10px"><div style="font-size:11px;color:var(--muted)">本月分期</div><div style="font-size:20px;font-weight:800;margin-top:4px;color:var(--pri)">¥' + instMonthAmt.toFixed(0) + '</div></div>';
    html += '</div>';
    installmentItems.forEach(function(i) {
      var tp = Number(i['分期期数']) || 1;
      var pd = getEffectivePaid(i);
      var ia = getItemInstallmentAmount(i);
      var mo = getItemMonthInstallmentAmount(i, thisMonth);
      var sm = getItemInstallmentStartMonth(i) || '';
      var parts = sm.split('-').map(Number);
      var tm = thisMonth.split('-').map(Number);
      var k = (parts.length >= 2) ? ((tm[0] - parts[0]) * 12 + (tm[1] - parts[1]) + 1) : pd;
      var pct = tp > 0 ? (pd / tp * 100) : 0;
      html += '<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--border)">';
      html += '<div style="flex:1"><div style="font-size:13px;font-weight:600">' + esc(i['商品名称'] || '未命名') + '</div>';
      html += '<div style="font-size:11px;color:var(--muted)">第' + k + '/' + tp + '期 · 本月 ¥' + mo.toFixed(2) + ' · 期供 ¥' + ia + '</div></div>';
      html += '<div style="width:80px;height:6px;background:var(--bg);border-radius:3px;overflow:hidden"><div style="width:' + pct + '%;height:100%;background:var(--pri);border-radius:3px"></div></div>';
      html += '</div>';
    });
    html += '</div>';
  }

  // 分类 + 平台并排
  if (pCatEntries.length || pPlatEntries.length) {
    html += `<div class="stats-row">`;
    if (pCatEntries.length) {
      html += `<div class="stats-section"><div class="stats-section-title">分类</div>`;
      const maxVal = pCatEntries[0][1];
      pCatEntries.slice(0, 5).forEach(([l, v]) => {
        const pct = (v / maxVal * 100).toFixed(0);
        html += `<div class="stats-bar-row is-clickable" role="button" tabindex="0" title="查看明细" data-cat="${escAttr(l)}" data-month="${thisMonth}" onclick="openStatsCatDetail(this.dataset.cat,this.dataset.month)" onkeydown="if(event.key==='Enter')openStatsCatDetail(this.dataset.cat,this.dataset.month)"><span class="stats-bar-label">${esc(l)}</span><div class="stats-bar-track"><div class="stats-bar-fill" style="width:${pct}%;background:${catColor(l)}"></div></div><span class="stats-bar-val">¥${v>=1000?(v/1000).toFixed(1)+'k':v.toFixed(0)}</span><span class="stats-bar-go">›</span></div>`;
      });
      html += `</div>`;
    }
    if (pPlatEntries.length) {
      html += `<div class="stats-section"><div class="stats-section-title">平台</div>`;
      const maxVal = pPlatEntries[0][1];
      pPlatEntries.slice(0, 5).forEach(([l, v]) => {
        const pct = (v / maxVal * 100).toFixed(0);
        html += `<div class="stats-bar-row"><span class="stats-bar-label">${esc(l)}</span><div class="stats-bar-track"><div class="stats-bar-fill" style="width:${pct}%;background:var(--pri)"></div></div><span class="stats-bar-val">¥${v>=1000?(v/1000).toFixed(1)+'k':v.toFixed(0)}</span></div>`;
      });
      html += `</div>`;
    }
    html += `</div>`;
  }

  // 状态分布（按需求四态）
  if (needsList.length) {
    const colors = { '对比中': 'var(--blue)', '已定点': '#8b5cf6', '已完成': 'var(--green)', '已取消': '#6b7280' };
    const totalItems = needsList.length;
    html += `<div class="stats-section"><div class="stats-section-title">状态分布</div>`;
    html += `<div style="display:flex;height:10px;border-radius:5px;overflow:hidden;margin-bottom:10px">`;
    Object.entries(statusMap).forEach(([s, n]) => {
      html += `<div style="width:${(n/totalItems*100).toFixed(1)}%;background:${colors[s]||'var(--muted)'}" title="${s}: ${n}件"></div>`;
    });
    html += `</div><div style="display:flex;flex-wrap:wrap;gap:6px 14px;font-size:11px;color:var(--muted)">`;
    Object.entries(statusMap).forEach(([s, n]) => {
      html += `<span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${colors[s]||'var(--muted)'};margin-right:4px;vertical-align:middle"></span>${s} ${n}</span>`;
    });
    html += `</div></div>`;
  }
  html += '</div>';

  // ===== 记账 =====
  html += `<div id="statsSectionExpense" style="display:none">`;

  // 记账消耗 - hero number
  html += `<div class="stats-hero">
    <div class="stats-hero-label">${monthName}记账消耗</div>
    <div class="stats-hero-num">¥${pool.expenseSpend.toFixed(0)}</div>
    <div class="stats-hero-sub">可用池 ¥${pool.available.toFixed(0)} · 采购 ¥${pool.directPurchaseSpend.toFixed(0)}${pool.installmentDeduction ? ' + 分期 ¥' + pool.installmentDeduction.toFixed(0) : ''} · 记账 ¥${pool.expenseSpend.toFixed(0)} · 一般剩余 <span style="color:${pool.remaining>=0?'var(--green)':'var(--red)'}">¥${pool.remaining.toFixed(0)}</span>${pool.specialSpend ? ' · 特批净现金 ¥' + pool.specialSpend.toFixed(0) + '（单独统计，不扣一般剩余）' : ''}</div>
  </div>`;

  // 每日趋势
  const dailyData = getMonthDailyData(expenses, thisMonth, '支出');
  if (dailyData.some(d => d.value > 0)) {
    const dayMax = Math.max(...dailyData.map(d => d.value));
    const dayAvg = dailyData.reduce((s, d) => s + d.value, 0) / Math.max(dailyData.filter(d => d.value > 0).length, 1);
    html += `<div class="stats-section">
      <div class="stats-section-title">每日支出 <span style="float:right;font-weight:400;font-size:11px">最高 ¥${dayMax.toFixed(0)} · 日均 ¥${dayAvg.toFixed(0)}</span></div>
      ${lineChart(dailyData, { color: '#ef4444', height: (window.innerWidth > 768) ? 280 : 140 })}
    </div>`;
  }

  // 分类 + 每周并排
  const weekData = getWeekData(expenses, thisMonth, '支出');
  if (eCatEntries.length || weekData.some(d => d.value > 0)) {
    html += `<div class="stats-row">`;
    if (eCatEntries.length) {
      html += `<div class="stats-section"><div class="stats-section-title">支出分类</div>`;
      const maxCat = eCatEntries[0][1];
      eCatEntries.slice(0, 5).forEach(([l, v]) => {
        const pct = (v / maxCat * 100).toFixed(0);
        html += `<div class="stats-bar-row is-clickable" role="button" tabindex="0" title="查看明细" data-cat="${escAttr(l)}" data-month="${thisMonth}" onclick="openStatsCatDetail(this.dataset.cat,this.dataset.month)" onkeydown="if(event.key==='Enter')openStatsCatDetail(this.dataset.cat,this.dataset.month)"><span class="stats-bar-label">${esc(l)}</span><div class="stats-bar-track"><div class="stats-bar-fill" style="width:${pct}%;background:${catColor(l)}"></div></div><span class="stats-bar-val">¥${v>=1000?(v/1000).toFixed(1)+'k':v.toFixed(0)}</span><span class="stats-bar-go">›</span></div>`;
      });
      html += `</div>`;
    }
    if (weekData.some(d => d.value > 0)) {
      html += `<div class="stats-section"><div class="stats-section-title">每周</div>${barChartV(weekData.map((d, i) => ({ ...d, label: 'W' + (i + 1), color: `hsl(${220 + i * 30}, 70%, 60%)` })), { height: (window.innerWidth > 768) ? 260 : 120 })}</div>`;
    }
    html += `</div>`;
  }
  html += '</div>';

  document.getElementById('statsContent').innerHTML = html;
  if (typeof aixIsAdmin === 'function' && aixIsAdmin() && typeof renderAiExpenseSection === 'function') {
    try { renderAiExpenseSection(thisMonth); } catch (e) { console.error('renderAiExpenseSection', e); }
  }
  // Trigger animations
  setTimeout(function(){
    document.querySelectorAll('[data-animate-num]').forEach(function(el){
      var delay = Number(el.dataset.animateDelay) || 0;
      var duration = 800;
      if(delay > 0){
        setTimeout(function(){ animateNumber(el, Number(el.dataset.animateNum), duration); }, delay);
      } else {
        animateNumber(el, Number(el.dataset.animateNum), duration);
      }
    });
    var fill=document.getElementById('budgetPoolFill');
    if(fill){
      setTimeout(function(){ fill.style.width = fill.dataset.width + '%'; }, 800);
    }
  }, 100);
  console.log('renderStats DONE html_len='+html.length);
}

function switchStatsTab(tab) {
  document.getElementById('statsSectionPurchase').style.display = tab === 'purchase' ? '' : 'none';
  document.getElementById('statsSectionExpense').style.display = tab === 'expense' ? '' : 'none';
  document.getElementById('statsTabPurchase').className = tab === 'purchase' ? 'stats-tab active' : 'stats-tab';
  document.getElementById('statsTabExpense').className = tab === 'expense' ? 'stats-tab active' : 'stats-tab';
}


// 分类下钻：本月该门类「花了哪些、怎么花的」——采购（直接/分期第N期）+ 记账逐笔
function openStatsCatDetail(cat, monthStr) {
  try {
    cat = String(cat || '其他');
    const ym = String(monthStr || getViewMonth() || getThisMonth());
    const rows = [];
    let buySum = 0, expSum = 0;
    orderRows().forEach(function(i) {
      const v = getItemMonthPurchaseAmount(i, ym);
      if (!(v > 0)) return;
      if ((i['分类'] || '其他') !== cat) return;
      buySum += v;
      const tp = Number(i['分期期数']) || 0;
      let how, howSub;
      if (tp > 1) {
        const sm = getItemInstallmentStartMonth(i) || '';
        const parts = sm.split('-').map(Number);
        const tm = ym.split('-').map(Number);
        const k = (parts.length >= 2) ? ((tm[0] - parts[0]) * 12 + (tm[1] - parts[1]) + 1) : 1;
        const ia = getItemInstallmentAmount(i);
        how = '分期 · 第' + k + '/' + tp + '期';
        howSub = '期供 ¥' + ia.toFixed(2) + ' · 全价 ¥' + ((Number(i['单价']) || 0) * (Number(i['数量']) || 1)).toFixed(2) + (i['平台'] ? ' · ' + i['平台'] : '');
      } else {
        how = '直接购买';
        howSub = '¥' + (Number(i['单价']) || 0).toFixed(2) + ' × ' + (Number(i['数量']) || 1) + (i['平台'] ? ' · ' + i['平台'] : '') + (i['状态'] ? ' · ' + i['状态'] : '');
      }
      rows.push({ kind: 'buy', name: i['商品名称'] || '未命名', amount: v, how: how, howSub: howSub, when: (function (d) {
        if (d == null) return '';
        const dt = new Date(typeof d === 'number' ? d + 8 * 3600000 : d);
        if (isNaN(dt.getTime())) return String(d).slice(0, 10);
        return (dt.getUTCMonth() + 1) + '月' + dt.getUTCDate() + '日';
      })(i['日期']) });
    });
    (expenses || []).forEach(function(e) {
      if ((e['类型'] || '支出') !== '支出') return;
      if ((e['分类'] || '其他') !== cat) return;
      let dstr = '';
      try { dstr = getMonth(e['日期']); } catch (x) { dstr = ''; }
      if (dstr !== ym) return;
      const note = String(e['备注'] || '');
      if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) return;
      const amt = Number(e['金额']) || 0;
      if (!(amt > 0)) return;
      expSum += amt;
      const isFix = note.includes('[固定]');
      const dd = (function () {
        const s = e['日期'];
        if (!s) return '';
        try {
          const dt = new Date(String(s).length > 10 ? s : (s + 'T12:00:00'));
          if (isNaN(dt.getTime())) return String(s).slice(5, 10);
          return (dt.getMonth() + 1) + '月' + dt.getDate() + '日';
        } catch (x) { return ''; }
      })();
      rows.push({ kind: 'exp', name: note.replace(/\[固定\]/g, '').trim() || (cat + '支出'), amount: amt, how: isFix ? '固定支出' : '记账', howSub: (dd ? dd + ' · ' : '') + cat, when: dd });
    });
    rows.sort(function (a, b) { return b.amount - a.amount; });
    const total = buySum + expSum;
    const ymLabel = ym.slice(5).replace(/^0/, '') + '月';
    let html = '';
    html += '<div style="text-align:center;padding:14px 0 4px">';
    html += '<div style="font-size:13px;font-weight:700;color:var(--muted);letter-spacing:1px">' + ymLabel + ' · ' + esc(cat) + ' 明细</div>';
    html += '<div class="report-hero-num" style="margin-top:8px;font-size:40px">¥' + total.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '</div>';
    html += '<div style="font-size:12px;color:var(--muted);margin-top:6px">采购 ¥' + buySum.toFixed(2) + ' · 记账 ¥' + expSum.toFixed(2) + ' · ' + rows.length + ' 笔</div>';
    html += '</div>';
    if (!rows.length) {
      html += '<div style="text-align:center;color:var(--muted);padding:24px 0;font-size:13px">本月该门类没有计入消耗的流水</div>';
    } else {
      html += '<div style="background:var(--card);border-radius:14px;padding:4px 14px;box-shadow:var(--shadow-1);margin:8px 0 12px">';
      rows.forEach(function(r) {
        const badge = r.kind === 'buy'
          ? (r.how.indexOf('分期') === 0 ? '<span class="a-badge a-badge-purple" style="margin-left:6px">分期</span>' : '<span class="a-badge a-badge-green" style="margin-left:6px">采购</span>')
          : '<span class="a-badge a-badge-orange" style="margin-left:6px">记账</span>';
        html += '<div style="display:flex;gap:10px;align-items:flex-start;padding:11px 0;border-bottom:1px solid var(--border)">';
        html += '<div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:700;word-break:break-all">' + esc(r.name) + badge + '</div>';
        html += '<div style="font-size:11px;color:var(--muted);margin-top:3px">' + esc(r.how) + '</div>';
        if (r.howSub) html += '<div style="font-size:11px;color:var(--muted);opacity:.85">' + esc(r.howSub) + '</div>';
        html += '</div>';
        html += '<div style="text-align:right;flex-shrink:0"><div style="font-size:14px;font-weight:800">¥' + r.amount.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + '</div>';
        if (r.when) html += '<div style="font-size:10px;color:var(--muted);margin-top:2px">' + esc(r.when) + '</div>';
        html += '</div></div>';
      });
      html += '</div>';
      if (buySum > 0) {
        html += '<div style="font-size:11px;color:var(--muted);line-height:1.5;padding:0 4px 8px">说明：分期商品只计「本月该还的期供」，不按全价整笔计入；更早月份买的分期，若本月仍在还款也会出现在这里。</div>';
      }
    }
    html += '<button class="a-btn a-btn-primary a-btn-block" style="min-height:48px;font-size:16px;margin-top:4px" onclick="closeStatsCatDetail()">返回</button>';
    const box = document.getElementById('reportBody');
    if (!box) return;
    box.innerHTML = html;
    const ov = document.getElementById('reportOverlay');
    if (ov) ov.classList.add('active');
  } catch (e) {
    console.error('openStatsCatDetail', e);
    if (typeof toast === 'function') toast('打开明细失败');
  }
}
function closeStatsCatDetail() {
  if (typeof closeReportModal === 'function') closeReportModal();
  else {
    const ov = document.getElementById('reportOverlay');
    if (ov) ov.classList.remove('active');
  }
}

// ===== 自定义日期区间小结（口径对齐 report.js：直接采购 + 分期事件；支出排除 [固定]/[采购]/[采购分期]）=====
const RANGE_ACTIVE_BUY = ['已下单', '已到', '已归档'];

function rangeDayStartMs(dayStr) {
  // dayStr: YYYY-MM-DD（北京日）
  const p = String(dayStr || '').split('-').map(Number);
  if (p.length < 3 || !p[0] || !p[1] || !p[2]) return 0;
  return Date.UTC(p[0], p[1] - 1, p[2]) - 8 * 3600000;
}

function rangeItemDayMs(d) {
  if (typeof d === 'number' && isFinite(d)) return d;
  const s = String(d || '');
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return rangeDayStartMs(s.slice(0, 10));
  const t = Date.parse(d);
  return isFinite(t) ? t : 0;
}

function rangeExpDayMs(d) {
  // expenses['日期'] = 'YYYY-MM-DDTHH:mm'
  const s = String(d || '');
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return rangeDayStartMs(s.slice(0, 10));
  const t = Date.parse(d);
  return isFinite(t) ? t : 0;
}

// 分期事件：只产出 [start,end) 内的月供（与服务端 installmentEvents 同口径）
function rangeInstallmentEvents(start, end) {
  const out = [];
  const nowBj = new Date(Date.now() + 8 * 3600000);
  const nowIdx = nowBj.getUTCFullYear() * 12 + nowBj.getUTCMonth();
  const endBj = new Date(end - 1 + 8 * 3600000); // 区间最后一天所在月
  // 枚举区间覆盖到的所有年月
  const sBj = new Date(start + 8 * 3600000);
  const y0 = sBj.getUTCFullYear(), m0 = sBj.getUTCMonth();
  const y1 = endBj.getUTCFullYear(), m1 = endBj.getUTCMonth();
  for (const i of orderRows()) {
    const tp = Number(i['分期期数']) || 0;
    if (tp <= 1) continue;
    if (!RANGE_ACTIVE_BUY.includes(i['状态'] || '')) continue;
    const dateMs = rangeItemDayMs(i['日期']);
    if (!dateMs) continue;
    const pd = new Date(dateMs + 8 * 3600000);
    let sm = String(i['分期开始月'] || '');
    if (!/^\d{4}-\d{2}$/.test(sm)) sm = pd.getUTCFullYear() + '-' + String(pd.getUTCMonth() + 1).padStart(2, '0');
    const parts = sm.split('-').map(Number);
    const sy = parts[0], sMo = parts[1];
    if (!sy || !sMo || sMo < 1 || sMo > 12) continue;
    const amount = getItemInstallmentAmount(i);
    if (!(amount > 0)) continue;
    const payDay = pd.getUTCDate() || 1;
    const cat = i['分类'] || '其他';
    const name = i['商品名称'] || '分期';
    for (let k = 0; k < tp; k++) {
      const yy = sy + Math.floor((sMo - 1 + k) / 12);
      const mm0 = (sMo - 1 + k) % 12;
      const idx = yy * 12 + mm0;
      if (idx > nowIdx) continue;
      // 只关心落在区间内的月
      if (idx < y0 * 12 + m0 || idx > y1 * 12 + m1) continue;
      const dim = new Date(Date.UTC(yy, mm0 + 1, 0)).getUTCDate();
      const evTs = Date.UTC(yy, mm0, Math.min(payDay, dim)) - 8 * 3600000;
      if (evTs < start || evTs >= end) continue;
      out.push({
        kind: 'buy', name, amount, cat, ts: evTs,
        how: '分期 · 第' + (k + 1) + '/' + tp + '期',
        howSub: '期供 ¥' + amount + (i['平台'] ? ' · ' + i['平台'] : ''),
      });
    }
  }
  return out;
}

function computeRangeSummary(fromStr, toStr) {
  // 断点钳制：起始不早于 2026-07-01
  const dsDay = typeof dataStartDay === 'function' ? dataStartDay() : '2026-07-01';
  if (fromStr && fromStr < dsDay) fromStr = dsDay;
  const start = rangeDayStartMs(fromStr);
  const end = rangeDayStartMs(toStr) + 86400000; // 含 toStr 当天
  if (!start || !end || end <= start) return null;

  const rows = [];
  let buySum = 0, buyN = 0, expSum = 0, expN = 0;
  const catMap = {};

  for (const i of orderRows()) {
    if (!RANGE_ACTIVE_BUY.includes(i['状态'] || '')) continue;
    const tp = Number(i['分期期数']) || 0;
    if (tp > 1) continue; // 分期走事件
    const ts = rangeItemDayMs(i['日期']);
    if (ts < start || ts >= end) continue;
    const amt = (Number(i['单价']) || 0) * (Number(i['数量']) || 1);
    if (!(amt > 0)) continue;
    buySum += amt; buyN++;
    const cat = i['分类'] || '其他';
    catMap[cat] = (catMap[cat] || 0) + amt;
    const when = new Date(ts + 8 * 3600000);
    const whenStr = (when.getUTCMonth() + 1) + '月' + when.getUTCDate() + '日';
    rows.push({
      kind: 'buy', name: i['商品名称'] || '未命名', amount: amt, cat, ts,
      how: '直接购买',
      howSub: '¥' + (Number(i['单价']) || 0) + ' × ' + (Number(i['数量']) || 1) + (i['平台'] ? ' · ' + i['平台'] : '') + (i['状态'] ? ' · ' + i['状态'] : ''),
      when: whenStr,
    });
  }

  for (const ev of rangeInstallmentEvents(start, end)) {
    buySum += ev.amount; buyN++;
    catMap[ev.cat] = (catMap[ev.cat] || 0) + ev.amount;
    const when = new Date(ev.ts + 8 * 3600000);
    ev.when = (when.getUTCMonth() + 1) + '月' + when.getUTCDate() + '日';
    rows.push(ev);
  }

  for (const e of (expenses || [])) {
    if ((e['类型'] || '支出') !== '支出') continue;
    const note = String(e['备注'] || '');
    if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) continue;
    const ts = rangeExpDayMs(e['日期']);
    if (ts < start || ts >= end) continue;
    const amt = Number(e['金额']) || 0;
    if (!(amt > 0)) continue;
    expSum += amt; expN++;
    const cat = e['分类'] || '其他';
    catMap[cat] = (catMap[cat] || 0) + amt;
    const when = new Date(ts + 8 * 3600000);
    const whenStr = (when.getUTCMonth() + 1) + '月' + when.getUTCDate() + '日';
    rows.push({
      kind: 'exp', name: note.trim() || (cat + '支出'), amount: amt, cat, ts,
      how: '记账', howSub: whenStr + ' · ' + cat, when: whenStr,
    });
  }

  // 特批净现金（日级事件优先；与 report.js specialCashIn / pool.specialSpend 同口径）
  let specialSum = 0, specialN = 0;
  try {
    if (typeof App !== 'undefined' && App.api && typeof App.api.getSpecialCashInRange === 'function') {
      const sc = App.api.getSpecialCashInRange(start, end);
      specialSum = Number(sc && sc.cash) || 0;
      specialN = Number(sc && sc.n) || 0;
      if (specialSum && Math.abs(specialSum) > 0.004) {
        catMap['特殊预算'] = (catMap['特殊预算'] || 0) + specialSum;
        rows.push({
          kind: 'special', name: '特批净现金', amount: specialSum, cat: '特殊预算',
          ts: end - 1,
          how: '特批', howSub: 'pay − refund · 不占一般预算',
          when: '',
        });
      }
    }
  } catch (e) { /* 特殊预算未开 */ }

  rows.sort((a, b) => b.ts - a.ts || b.amount - a.amount);
  const topCats = Object.entries(catMap).sort((a, b) => b[1] - a[1]).slice(0, 5);
  return {
    from: fromStr, to: toStr,
    total: buySum + expSum + specialSum,
    buySum, buyN, expSum, expN,
    specialSum,
    count: buyN + expN + specialN,
    rows, topCats,
  };
}

function openRangeSummary() {
  try {
    const fromEl = document.getElementById('rangeFrom');
    const toEl = document.getElementById('rangeTo');
    const fromStr = fromEl && fromEl.value;
    const toStr = toEl && toEl.value;
    if (!fromStr || !toStr) { if (typeof toast === 'function') toast('请选择起止日期'); return; }
    if (fromStr > toStr) { if (typeof toast === 'function') toast('起始日期不能晚于结束日期'); return; }
    const dsDay = typeof dataStartDay === 'function' ? dataStartDay() : '2026-07-01';
    if (fromStr < dsDay) {
      if (typeof toast === 'function') toast('断点前不累计：起始已改为 ' + dsDay);
      fromStr = dsDay;
      if (fromEl) fromEl.value = fromStr;
      if (fromStr > toStr) { if (typeof toast === 'function') toast('区间完全早于断点，无数据'); return; }
    }
    window._rangeFrom = fromStr;
    window._rangeTo = toStr;
    const d = computeRangeSummary(fromStr, toStr);
    if (!d) { if (typeof toast === 'function') toast('日期区间无效'); return; }

    const box = document.getElementById('reportBody');
    if (!box) return;
    const yuan = n => '¥' + Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
    let html = '';
    html += '<div style="text-align:center;padding:14px 0 4px">';
    html += '<div style="font-size:13px;font-weight:700;color:var(--muted);letter-spacing:2px">区间小结</div>';
    html += '<div style="font-size:13px;color:var(--muted);margin-top:6px">' + esc(d.from) + ' ~ ' + esc(d.to) + '</div>';
    html += '<div style="font-size:14px;color:var(--muted);margin-top:16px">总支出</div>';
    html += '<div class="report-hero-num" style="margin-top:4px">' + yuan(d.total) + '</div>';
    html += '</div>';
    const hasSpecial = Math.abs(Number(d.specialSum) || 0) > 0.004;
    html += '<div class="report-cells" style="margin:14px 0' + (hasSpecial ? ';grid-template-columns:repeat(4,1fr)' : '') + '">';
    html += '<div class="report-cell"><div style="font-size:11px;color:var(--muted)">采购</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">' + yuan(d.buySum) + '</div><div style="font-size:11px;color:var(--muted);margin-top:2px">' + d.buyN + ' 笔</div></div>';
    html += '<div class="report-cell"><div style="font-size:11px;color:var(--muted)">日常记账</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">' + yuan(d.expSum) + '</div><div style="font-size:11px;color:var(--muted);margin-top:2px">' + d.expN + ' 笔</div></div>';
    if (hasSpecial) {
      html += '<div class="report-cell"><div style="font-size:11px;color:var(--muted)">特批</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">' + yuan(d.specialSum) + '</div><div style="font-size:11px;color:var(--muted);margin-top:2px">净现金</div></div>';
    }
    html += '<div class="report-cell"><div style="font-size:11px;color:var(--muted)">合计</div><div class="a-num" style="font-size:18px;font-weight:800;margin-top:2px">' + d.count + '</div><div style="font-size:11px;color:var(--muted);margin-top:2px">含采购 ' + d.buyN + ' 笔</div></div>';
    html += '</div>';

    if (d.topCats.length) {
      const maxCat = Math.max.apply(null, d.topCats.map(c => c[1]).concat([1]));
      html += '<div style="background:var(--card);border-radius:14px;padding:14px;box-shadow:var(--shadow-1);margin-bottom:12px">';
      html += '<div style="font-size:13px;color:var(--muted);margin-bottom:10px">分类构成</div>';
      d.topCats.forEach(function (c) {
        const w = Math.max(Math.round(c[1] / maxCat * 100), 4);
        html += '<div class="report-cat-row"><span class="report-cat-name">' + esc(c[0]) + '</span><div class="report-cat-track"><div class="report-cat-fill" style="width:' + w + '%"></div></div><span class="report-cat-val">' + yuan(c[1]) + '</span></div>';
      });
      html += '</div>';
    }

    html += '<div style="font-size:13px;color:var(--muted);margin:4px 0 8px">花钱明细 · ' + d.rows.length + ' 条</div>';
    if (!d.rows.length) {
      html += '<div style="text-align:center;color:var(--muted);padding:24px 0;font-size:13px">该区间没有计入消耗的流水</div>';
    } else {
      html += '<div style="background:var(--card);border-radius:14px;padding:4px 14px;box-shadow:var(--shadow-1);margin-bottom:12px">';
      d.rows.forEach(function (r) {
        const badge = r.kind === 'buy'
          ? (String(r.how).indexOf('分期') === 0 ? '<span class="a-badge a-badge-purple" style="margin-left:6px">分期</span>' : '<span class="a-badge a-badge-green" style="margin-left:6px">采购</span>')
          : r.kind === 'special'
            ? '<span class="a-badge a-badge-red" style="margin-left:6px">特批</span>'
            : '<span class="a-badge a-badge-orange" style="margin-left:6px">记账</span>';
        html += '<div style="display:flex;gap:10px;align-items:flex-start;padding:11px 0;border-bottom:1px solid var(--border)">';
        html += '<div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:700;word-break:break-all">' + esc(r.name) + badge + '</div>';
        html += '<div style="font-size:11px;color:var(--muted);margin-top:3px">' + esc(r.how) + '</div>';
        if (r.howSub) html += '<div style="font-size:11px;color:var(--muted);opacity:.85">' + esc(r.howSub) + '</div>';
        html += '</div>';
        html += '<div style="text-align:right;flex-shrink:0"><div style="font-size:14px;font-weight:800">' + yuan(r.amount) + '</div>';
        if (r.when) html += '<div style="font-size:10px;color:var(--muted);margin-top:2px">' + esc(r.when) + '</div>';
        html += '</div></div>';
      });
      html += '</div>';
      html += '<div style="font-size:11px;color:var(--muted);line-height:1.5;padding:0 4px 8px">口径：采购含直接购买与区间内到期的分期期供；日常记账不含 [固定]/[采购]/[采购分期] 标记；特批净现金单独统计、不进一般采购、不从一般剩余里扣。</div>';
    }
    html += '<button class="a-btn a-btn-primary a-btn-block" style="min-height:48px;font-size:16px;margin-top:4px" onclick="closeStatsCatDetail()">返回</button>';
    box.innerHTML = html;
    const ov = document.getElementById('reportOverlay');
    if (ov) ov.classList.add('active');
  } catch (e) {
    console.error('openRangeSummary', e);
    if (typeof toast === 'function') toast('生成小结失败');
  }
}

// === App.stats namespace exports ===
App.stats.barChart = barChart;
App.stats.donutChart = donutChart;
App.stats.donutLegend = donutLegend;
App.stats.miniCards = miniCards;
App.stats.lineChart = lineChart;
App.stats.barChartV = barChartV;
App.stats.getMonthDailyData = getMonthDailyData;
App.stats.getWeekData = getWeekData;
App.stats.renderStats = renderStats;
App.stats.switchStatsTab = switchStatsTab;
App.stats.openStatsCatDetail = openStatsCatDetail;
App.stats.closeStatsCatDetail = closeStatsCatDetail;
App.stats.openRangeSummary = openRangeSummary;
App.stats.computeRangeSummary = computeRangeSummary;
App.stats.isGeneralExpenseNote = isGeneralExpenseNote;
// onclick 内联需要全局
if (typeof window !== 'undefined') {
  window.openRangeSummary = openRangeSummary;
  window.openStatsCatDetail = openStatsCatDetail;
  window.closeStatsCatDetail = closeStatsCatDetail;
}
