// globalsearch.js - 搜索范围：普通（当前页/当前月）与全局（全部月份 记账 + 采购）
var searchScope = 'normal'; // 'normal' | 'global'

function syncSearchScopeUI() {
  var isGlobal = searchScope === 'global';
  document.querySelectorAll('.search-mode-btn').forEach(function (btn) {
    var on = btn.getAttribute('data-search-scope') === searchScope;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  var pe = document.getElementById('expenseSearch');
  var pp = document.getElementById('searchInput');
  if (pe) pe.placeholder = isGlobal ? '全局搜索：记账 + 采购（全部月份）' : '搜索本月备注...';
  if (pp) pp.placeholder = isGlobal ? '全局搜索：记账 + 采购（全部月份）' : '搜索需求、供应商...';
  var expTab = document.getElementById('tab-expense');
  if (expTab) {
    var vt = expTab.querySelector('.ex-view-toggle');
    if (vt) vt.style.display = isGlobal ? 'none' : '';
    var ab = document.getElementById('aiBar');
    if (ab) ab.style.display = isGlobal ? 'none' : '';
  }
}

function setSearchScope(scope) {
  scope = scope === 'global' ? 'global' : 'normal';
  var pe = document.getElementById('expenseSearch');
  var pp = document.getElementById('searchInput');
  if (scope === 'global' && pe && pp) {
    // 全局搜索两个 tab 共用同一关键词
    if (typeof currentTab !== 'undefined' && currentTab === 'expense') pp.value = pe.value;
    else pe.value = pp.value;
  }
  searchScope = scope;
  if (typeof viewMonth !== 'undefined' && searchScope === 'normal') {
    // 保留当前月份，不改动
  }
  syncSearchScopeUI();
  if (typeof render === 'function') render();
}

function onSearchInput(el) {
  if (searchScope === 'global' && el) {
    var other = document.getElementById(el.id === 'searchInput' ? 'expenseSearch' : 'searchInput');
    if (other) other.value = el.value;
  }
  if (typeof render === 'function') render();
}

function getGlobalSearchQuery() {
  var el = document.getElementById(typeof currentTab !== 'undefined' && currentTab === 'expense' ? 'expenseSearch' : 'searchInput');
  return el ? String(el.value || '').trim() : '';
}

function _gsQNum(q) {
  return /^\d+(\.\d+)?$/.test(q) ? Number(q) : null;
}

function _gsDateOnly(d) {
  var s = String(d || '');
  return s ? s.slice(0, 10) : '未设置日期';
}

function _gsNeedDate(n) {
  var best = '';
  (n.orders || []).forEach(function (o) {
    var d = String(o['日期'] || '');
    if (d && d > best) best = d;
  });
  if (!best) best = String(n['创建时间'] || '');
  return best;
}

function _gsNeedMatches(n, q, qNum) {
  var supText = (n.suppliers || []).map(function (s) {
    return String(s['谁'] || '') + ' ' + String(s['平台'] || '');
  }).join(' ');
  var orderText = (n.orders || []).map(function (o) {
    return String(o['备注'] || '');
  }).join(' ');
  var hay = [n['名称'], n['分类'], n['状态'], supText, orderText].join(' ').toLowerCase();
  if (hay.indexOf(q) >= 0) return true;
  if (qNum !== null && (n.orders || []).some(function (o) {
    return Number(o['实付'] || 0) === qNum;
  })) return true;
  return false;
}

function _gsCollectMatches(q) {
  var ql = q.toLowerCase();
  var qNum = _gsQNum(ql);
  var out = [];
  // 记账：排除自动生成的固定/采购回写行，避免与采购需求重复；含收入
  (typeof expenses !== 'undefined' && expenses ? expenses : []).forEach(function (e) {
    if (!e['日期']) return;
    if (typeof dateInDataRange === 'function' && !dateInDataRange(e['日期'])) return;
    var note = String(e['备注'] || '');
    if (note.indexOf('[固定]') >= 0 || note.indexOf('[采购]') >= 0 || note.indexOf('[采购分期]') >= 0) return;
    var hay = [note, e['分类'], e['类型']].join(' ').toLowerCase();
    var hit = hay.indexOf(ql) >= 0;
    if (!hit && qNum !== null && Number(e['金额'] || 0) === qNum) hit = true;
    if (!hit) return;
    out.push({
      kind: 'expense',
      id: e.id,
      name: note || String(e['分类'] || '未命名'),
      category: String(e['分类'] || '其他'),
      sub: _gsDateOnly(e['日期']) + ' · ' + String(e['分类'] || '其他') + (e['类型'] && e['类型'] !== '支出' ? ' · ' + e['类型'] : ''),
      amount: Number(e['金额'] || 0),
      income: e['类型'] === '收入',
      dateKey: String(e['日期'] || '')
    });
  });
  // 采购：全部月份需求（名称/分类/状态/供应商/子单备注；金额精确匹配）
  (typeof needsList !== 'undefined' && needsList ? needsList : []).forEach(function (n) {
    if (!_gsNeedMatches(n, ql, qNum)) return;
    var spend = typeof needSpend === 'function' ? needSpend(n) : 0;
    var budgetTxt = typeof needBudgetText === 'function' ? needBudgetText(n) : '';
    var date = _gsNeedDate(n);
    var sup = '';
    (n.suppliers || []).some(function (s) {
      sup = String(s['谁'] || '') + (s['平台'] ? '·' + s['平台'] : '');
      return !!sup;
    });
    out.push({
      kind: 'need',
      id: n.id,
      name: String(n['名称'] || '未命名需求'),
      category: String(n['分类'] || '其他'),
      sub: _gsDateOnly(date) + ' · ' + String(n['分类'] || '其他') + ' · ' + String(n['状态'] || '对比中') + (sup ? ' · ' + sup : ''),
      amount: spend > 0 ? spend : null,
      amountText: spend > 0 ? '' : budgetTxt,
      dateKey: date
    });
  });
  out.sort(function (a, b) { return String(b.dateKey).localeCompare(String(a.dateKey)); });
  return out;
}

function buildGlobalSearchHtml(q) {
  var head = '<div class="gs-head"><div class="gs-title">🌐 全局搜索</div><div class="gs-sub">跨全部月份 · 记账 + 采购</div></div>';
  if (!q) {
    return '<div class="gs-wrap">' + head +
      '<div class="gs-empty"><div class="gs-empty-ico">🔎</div>输入关键词搜索所有月份（自 ' +
      (typeof DATA_START !== 'undefined' ? esc(DATA_START) : '2026-07') +
      '）的记账与采购<br><span>支持备注、分类、商家/供应商、状态，或直接输入金额</span></div></div>';
  }
  var rows = _gsCollectMatches(q);
  if (!rows.length) {
    return '<div class="gs-wrap">' + head +
      '<div class="gs-empty"><div class="gs-empty-ico">📭</div>没有找到「' + esc(q) + '」相关的记账或采购<br><span>可换个关键词，或试试金额/商家名</span></div></div>';
  }
  var nExp = rows.filter(function (r) { return r.kind === 'expense'; }).length;
  var nNeed = rows.length - nExp;
  var list = rows.map(function (r) {
    if (r.kind === 'expense') {
      var cc = typeof catColor === 'function' ? catColor(r.category) : '#64748b';
      var ic = typeof catIcon === 'function' ? catIcon(r.category) : '💸';
      var amtCls = r.income ? 'gs-amt gs-amt-in' : 'gs-amt gs-amt-out';
      return '<button type="button" class="gs-row" data-gs-expense-id="' + escAttr(r.id) + '" aria-label="' + escAttr(r.name) + '">' +
        '<span class="gs-ico" style="background:' + escAttr(cc) + '22;color:' + escAttr(cc) + '">' + ic + '</span>' +
        '<span class="gs-main"><span class="gs-line1"><span class="gs-name">' + esc(r.name) + '</span><span class="gs-kind gs-kind-expense">记账</span></span>' +
        '<span class="gs-line2">' + esc(r.sub) + '</span></span>' +
        '<span class="' + amtCls + '">' + (r.income ? '+' : '-') + '¥' + r.amount.toFixed(2) + '</span>' +
        '</button>';
    }
    var amtHtml = r.amount !== null ? '¥' + r.amount.toFixed(2) : esc(r.amountText || '—');
    return '<button type="button" class="gs-row" data-gs-need-id="' + escAttr(r.id) + '" aria-label="' + escAttr(r.name) + '">' +
      '<span class="gs-ico" style="background:#64748b22;color:#64748b">📦</span>' +
      '<span class="gs-main"><span class="gs-line1"><span class="gs-name">' + esc(r.name) + '</span><span class="gs-kind gs-kind-need">采购</span></span>' +
      '<span class="gs-line2">' + esc(r.sub) + '</span></span>' +
      '<span class="gs-amt gs-amt-need">' + amtHtml + '</span>' +
      '</button>';
  }).join('');
  return '<div class="gs-wrap">' + head +
    '<div class="gs-summary">找到 <b>' + rows.length + '</b> 条 · 记账 ' + nExp + ' · 采购 ' + nNeed +
    '<span class="gs-tip">点记账跳到当月，点采购看详情</span></div>' +
    '<div class="gs-list">' + list + '</div></div>';
}

function renderGlobalSearch(tab) {
  if (searchScope !== 'global') return false;
  syncSearchScopeUI();
  var isExpense = tab === 'expense';
  var chips = document.getElementById(isExpense ? 'expenseChips' : 'statusChips');
  if (chips) chips.innerHTML = '';
  var host = document.getElementById(isExpense ? 'expenseContent' : 'list');
  if (host) host.innerHTML = buildGlobalSearchHtml(getGlobalSearchQuery());
  return true;
}

function locateExpenseFromSearch(id) {
  var found = null;
  (typeof expenses !== 'undefined' && expenses ? expenses : []).forEach(function (e) {
    if (String(e.id) === String(id)) found = e;
  });
  if (!found) { if (typeof toast === 'function') toast('未找到该记录'); return; }
  var m = typeof getMonth === 'function' ? getMonth(found['日期']) : String(found['日期'] || '').slice(0, 7);
  searchScope = 'normal';
  if (typeof viewMonth !== 'undefined') viewMonth = (m === getThisMonth()) ? null : m;
  if (typeof expenseViewMode !== 'undefined') expenseViewMode = 'day';
  if (typeof currentWeekFilter !== 'undefined') currentWeekFilter = -1;
  if (typeof expenseTypeFilter !== 'undefined') expenseTypeFilter = 'all';
  var wb = document.getElementById('viewWeekBtn');
  var lb = document.getElementById('viewListBtn');
  var cb = document.getElementById('viewCalBtn');
  if (wb) wb.classList.remove('active');
  if (lb) lb.classList.add('active');
  if (cb) cb.classList.remove('active');
  syncSearchScopeUI();
  if (typeof currentTab !== 'undefined' && currentTab !== 'expense') {
    if (typeof switchTab === 'function') switchTab('expense');
  } else if (typeof render === 'function') {
    render();
  }
}

document.addEventListener('click', function (e) {
  var er = e.target.closest ? e.target.closest('[data-gs-expense-id]') : null;
  if (er) { locateExpenseFromSearch(er.getAttribute('data-gs-expense-id')); return; }
  var nr = e.target.closest ? e.target.closest('[data-gs-need-id]') : null;
  if (nr && typeof openDetailModal === 'function') {
    openDetailModal(nr.getAttribute('data-gs-need-id'));
  }
});

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncSearchScopeUI);
  else syncSearchScopeUI();
}
