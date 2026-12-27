// savings.js - 独立「存下」页：按天记收入 · 月汇总（收入−支出）· 与记账解耦
// 存下累计起算 = 全局数据断点（utils.DATA_START）
const SAVINGS_START = (typeof DATA_START !== 'undefined' ? DATA_START : '2026-07');
const DEFAULT_INCOME_CATS = ['工资', '兼职', '理财', '红包', '退款回收', '其他'];
let savingsMonth = null; // 浏览中的 YYYY-MM，默认当前月
let incomeEditId = '';

function getIncomeCats() {
  return DEFAULT_INCOME_CATS.slice();
}

function bjTodayStr() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function bjMonthStr() {
  return bjTodayStr().slice(0, 7);
}

function shiftSavingsMonth(delta) {
  var m = savingsMonth || bjMonthStr();
  var y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
  if (delta) {
    mo += delta;
    if (mo < 1) { mo = 12; y--; }
    if (mo > 12) { mo = 1; y++; }
  }
  var next = y + '-' + String(mo).padStart(2, '0');
  if (delta && typeof monthInDataRange === 'function' && !monthInDataRange(next)) {
    dataStartToast();
    return;
  }
  savingsMonth = next;
  renderSavings();
}

function isIncomeRecord(e) {
  return e && e['类型'] === '收入';
}

// 归属月：工资算哪个月的存下。优先备注 [归属:YYYY-MM]，否则退回到账日所在月（旧数据）
var INCOME_PERIOD_RE = /\[归属:(\d{4}-\d{2})\]/;

function incomePeriod(e) {
  if (!isIncomeRecord(e)) return null;
  var m = INCOME_PERIOD_RE.exec(e['备注'] || '');
  if (m && /^\d{4}-\d{2}$/.test(m[1])) return m[1];
  try { return getMonth(e['日期']); } catch (err) { return null; }
}

function stripIncomePeriod(note) {
  return String(note || '').replace(INCOME_PERIOD_RE, '').replace(/^\s+/, '').trim();
}

function encodeIncomeNote(period, arrivalDay, userNote) {
  var body = stripIncomePeriod(userNote);
  var arr = null;
  try { arr = getMonth(arrivalDay); } catch (err) { /* ignore */ }
  if (period && arr && period !== arr) {
    return '[归属:' + period + ']' + (body ? ' ' + body : '');
  }
  return body;
}

function listIncomeOfMonth(month) {
  if (!month) return [];
  return (expenses || []).filter(function (e) {
    if (!isIncomeRecord(e)) return false;
    if (!e['日期']) return false;
    var note = e['备注'] || '';
    if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) return false;
    return incomePeriod(e) === month;
  }).sort(function (a, b) {
    return (b['日期'] || '') > (a['日期'] || '') ? 1 : -1;
  });
}

// ===== 存下口径：收入 −（日常记账 + 采购直购实付 + 分期月供 + 特批净现金）=====
function getMonthIncome(month) {
  if (!month) return 0;
  return listIncomeOfMonth(month).reduce(function (s, e) {
    return s + Number(e['金额'] || 0);
  }, 0);
}

// 存下支出拆解：日常记账 + 采购直购实付 + 分期月供 + 特批净现金（与 getMonthCashOut / 本月总支出同口径）
function getMonthCashOutParts(month) {
  var empty = { expense: 0, purchase: 0, installment: 0, special: 0, total: 0 };
  if (!month) return empty;
  if (typeof getBudgetPool !== 'function') return empty;
  var pool = getBudgetPool(month);
  if (!pool) return empty;
  var expense = Number(pool.expenseSpend || 0);
  var purchase = Number(pool.directPurchaseSpend || 0);
  var installment = Number(pool.installmentDeduction || 0);
  var special = Number(pool.specialSpend || 0);
  return { expense: expense, purchase: purchase, installment: installment, special: special, total: expense + purchase + installment + special };
}

function getMonthCashOut(month) {
  return getMonthCashOutParts(month).total;
}

function getMonthSaved(month) {
  return getMonthIncome(month) - getMonthCashOut(month);
}

function getSavingsSummary(endMonth) {
  var end = endMonth || getThisMonth();
  if (!end || end < SAVINGS_START) return { income: 0, out: 0, saved: 0, months: 0, rows: [] };
  var y = Number(SAVINGS_START.slice(0, 4)), m = Number(SAVINGS_START.slice(5, 7));
  var ey = Number(end.slice(0, 4)), em = Number(end.slice(5, 7));
  var income = 0, out = 0, n = 0, rows = [];
  while (y < ey || (y === ey && m <= em)) {
    var mo = y + '-' + String(m).padStart(2, '0');
    var inc = getMonthIncome(mo), o = getMonthCashOut(mo);
    income += inc; out += o; n++;
    rows.push({ month: mo, income: inc, out: o, saved: inc - o });
    m++; if (m > 12) { m = 1; y++; }
    if (n > 120) break;
  }
  return { income: income, out: out, saved: income - out, months: n, rows: rows };
}

function monthLabelShort(mo) {
  return Number(mo.slice(5, 7)) + '月';
}

function renderSavings() {
  var box = document.getElementById('savingsContent');
  if (!box) return;
  if (!savingsMonth) savingsMonth = bjMonthStr();
  var thisMonth = bjMonthStr();
  var isCur = savingsMonth === thisMonth;
  var sum = getSavingsSummary(thisMonth);
  var inc = getMonthIncome(savingsMonth);
  var outParts = getMonthCashOutParts(savingsMonth);
  var out = outParts.total;
  var saved = inc - out;
  var incomes = listIncomeOfMonth(savingsMonth);
  var cumColor = sum.saved >= 0 ? 'var(--green)' : 'var(--red)';
  var savColor = saved >= 0 ? 'var(--green)' : 'var(--red)';

  var html = '';
  // 月导航
  html += '<div class="chips" style="margin-bottom:10px">'
    + '<button type="button" class="chip" onclick="shiftSavingsMonth(-1)" aria-label="上个月">‹</button>'
    + '<button type="button" class="chip active" style="min-width:88px;text-align:center" onclick="shiftSavingsMonth(0)">' + savingsMonth + (isCur ? '（本月）' : '') + '</button>'
    + '<button type="button" class="chip" onclick="shiftSavingsMonth(1)"' + (isCur ? ' disabled' : '') + ' aria-label="下个月">›</button>'
    + '</div>';

  // 三卡：本月收入 / 本月存下 / 累计
  html += '<div class="a-card" style="padding:12px 14px;margin:0 0 10px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">'
    + '<div style="flex:1;min-width:96px"><div style="font-size:11px;color:var(--muted)">💰 收入</div>'
    + '<div class="a-num" style="font-size:20px;font-weight:800;margin-top:2px;color:var(--green)">¥' + inc.toFixed(0) + '</div></div>'
    + '<div style="flex:1;min-width:96px"><div style="font-size:11px;color:var(--muted)">🏦 存下</div>'
    + '<div class="a-num" style="font-size:20px;font-weight:800;margin-top:2px;color:' + savColor + '">¥' + saved.toFixed(0) + '</div></div>'
    + '<div style="flex:1;min-width:130px"><div style="font-size:11px;color:var(--muted)">📈 累计（自 ' + SAVINGS_START + '）</div>'
    + '<div class="a-num" style="font-size:20px;font-weight:800;margin-top:2px;color:' + cumColor + '">¥' + sum.saved.toFixed(0) + '</div>'
    + '<div style="font-size:10px;color:var(--muted-2);margin-top:2px">收 ¥' + sum.income.toFixed(0) + ' · 支 ¥' + sum.out.toFixed(0) + '</div></div>'
    + '</div>';

  // 计算拆解（审计对账）：收入 − 记账 − 采购 − 分期月供 − 特批 = 存下
  html += '<div class="a-card" style="padding:12px 14px;margin:0 0 10px">'
    + '<div style="font-size:13px;font-weight:800;margin-bottom:8px">🧮 ' + savingsMonth + ' 怎么算的</div>'
    + '<div style="display:grid;grid-template-columns:1fr auto;gap:6px 12px;font-size:12px;align-items:baseline">'
    + '<span style="color:var(--muted)">收入（按所属月）</span><span style="text-align:right;font-weight:700;color:var(--green)">+¥' + inc.toFixed(0) + '</span>'
    + '<span style="color:var(--muted)">日常记账</span><span style="text-align:right;font-weight:700">−¥' + outParts.expense.toFixed(0) + '</span>'
    + '<span style="color:var(--muted)">采购实付</span><span style="text-align:right;font-weight:700">−¥' + outParts.purchase.toFixed(0) + '</span>'
    + '<span style="color:var(--muted)">分期月供</span><span style="text-align:right;font-weight:700">−¥' + outParts.installment.toFixed(0) + '</span>'
    + '<span style="color:var(--muted)">特批净现金</span><span style="text-align:right;font-weight:700">−¥' + outParts.special.toFixed(0) + '</span>'
    + '<span style="border-top:1px solid var(--border);padding-top:6px;font-weight:800">存下</span>'
    + '<span class="a-num" style="border-top:1px solid var(--border);padding-top:6px;text-align:right;font-weight:800;color:' + savColor + '">¥' + saved.toFixed(0) + '</span>'
    + '</div>'
    + '<div style="font-size:10px;color:var(--muted-2);margin-top:8px;line-height:1.5">支出合计 ¥' + out.toFixed(0) + ' = 记账 ' + outParts.expense.toFixed(0) + ' + 采购 ' + outParts.purchase.toFixed(0) + ' + 分期 ' + outParts.installment.toFixed(0) + ' + 特批 ' + outParts.special.toFixed(0) + '。记账页「本月支出」只是日常记账，不是全部支出。</div>'
    + '</div>';

  // 口径说明
  html += '<div class="a-card" style="padding:10px 12px;margin:0 0 10px;font-size:11px;color:var(--muted-2);line-height:1.5">'
    + '存下 = 所属月收入 −（日常记账 + 采购实付 + 分期月供 + 特批净现金）。按「所属月」计入：7 月工资 8 月到账 → 所属月=7 月、到账日=8 月某天；到账日只记哪天进账。'
    + '</div>';

  // 月汇总表（自 SAVINGS_START）
  html += '<div class="a-card" style="padding:12px 14px;margin:0 0 10px">'
    + '<div style="font-size:13px;font-weight:800;margin-bottom:8px">📋 各月存下</div>'
    + '<div style="display:grid;grid-template-columns:1.1fr 1fr 1fr 1fr;gap:6px;font-size:11px;color:var(--muted);padding-bottom:6px;border-bottom:1px solid var(--border)">'
    + '<span>月份</span><span style="text-align:right">收入</span><span style="text-align:right">支出</span><span style="text-align:right">存下</span></div>';
  var rows = sum.rows.slice().reverse();
  if (!rows.length) {
    html += '<div class="a-empty" style="padding:16px 0"><div class="a-empty-title">暂无数据</div></div>';
  } else {
    rows.forEach(function (r) {
      var active = r.month === savingsMonth;
      var rc = r.saved >= 0 ? 'var(--green)' : 'var(--red)';
      var rp = typeof getMonthCashOutParts === 'function' ? getMonthCashOutParts(r.month) : { expense: 0, purchase: 0, installment: 0, special: 0 };
      html += '<div onclick="savingsMonth=\'' + r.month + '\';renderSavings();" style="display:grid;grid-template-columns:1.1fr 1fr 1fr 1fr;gap:6px;font-size:12px;padding:8px 0;border-bottom:1px solid var(--border);cursor:pointer'
        + (active ? ';background:var(--pri-light);border-radius:8px;margin:0 -6px;padding-left:6px;padding-right:6px' : '') + '">'
        + '<span style="font-weight:' + (active ? '800' : '600') + '">' + r.month + '</span>'
        + '<span style="text-align:right;color:var(--green)">¥' + r.income.toFixed(0) + '</span>'
        + '<span style="text-align:right">¥' + r.out.toFixed(0) + '<div style="font-size:9px;color:var(--muted-2);font-weight:400">记' + rp.expense.toFixed(0) + ' 采' + rp.purchase.toFixed(0) + ' 分' + rp.installment.toFixed(0) + ' 特' + rp.special.toFixed(0) + '</div></span>'
        + '<span style="text-align:right;font-weight:700;color:' + rc + '">¥' + r.saved.toFixed(0) + '</span>'
        + '</div>';
    });
  }
  html += '</div>';

  // 当月收入明细（按天）
  html += '<div class="a-card" style="padding:12px 14px;margin:0 0 10px">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">'
    + '<div style="font-size:13px;font-weight:800">🧾 ' + savingsMonth + ' 收入明细</div>'
    + '<button type="button" class="a-btn" style="min-height:32px;padding:0 12px;font-size:12px" onclick="openIncomeModal()">＋ 记收入</button>'
    + '</div>';
  if (!incomes.length) {
    html += '<div class="a-empty" style="padding:18px 0">'
      + '<div class="a-empty-icon">🏦</div>'
      + '<div class="a-empty-title">本月还没有收入</div>'
      + '<div class="a-empty-sub">点「记收入」：选所属月 + 到账日</div></div>';
  } else {
    // 按日分组
    var byDay = {};
    incomes.forEach(function (e) {
      var d = (e['日期'] || '').slice(0, 10) || '未知';
      if (!byDay[d]) byDay[d] = [];
      byDay[d].push(e);
    });
    Object.keys(byDay).sort().reverse().forEach(function (day) {
      var list = byDay[day];
      var daySum = list.reduce(function (s, e) { return s + Number(e['金额'] || 0); }, 0);
      var dayLabel = day;
      try {
        var dt = new Date(day + 'T00:00:00+08:00');
        dayLabel = (dt.getMonth() + 1) + '月' + dt.getDate() + '日 周' + WEEKDAYS[dt.getDay()];
      } catch (err) { /* keep raw */ }
      html += '<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0 4px;font-size:12px;color:var(--muted);border-bottom:1px solid var(--border)">'
        + '<span>' + dayLabel + '</span><span style="color:var(--green);font-weight:700">+¥' + daySum.toFixed(2) + '</span></div>';
      list.forEach(function (e) {
        var amt = Number(e['金额'] || 0);
        var per = incomePeriod(e);
        var arrDay = (e['日期'] || '').slice(0, 10);
        var userNote = stripIncomePeriod(e['备注'] || '');
        var meta = arrDay;
        if (per && arrDay.slice(0, 7) !== per) {
          meta = '<span style="color:var(--pri);font-weight:700">归属 ' + per + '</span> · 到账 ' + esc(arrDay);
        } else {
          meta = esc(arrDay);
        }
        html += '<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--border)">'
          + '<div style="flex:1;min-width:0">'
          + '<div style="font-size:14px;font-weight:700">' + esc(e['分类'] || '其他') + (userNote ? ' <span style="font-weight:400;color:var(--muted);font-size:12px">' + esc(userNote) + '</span>' : '') + '</div>'
          + '<div style="font-size:11px;color:var(--muted-2);margin-top:2px">' + meta + '</div>'
          + '</div>'
          + '<div style="font-size:16px;font-weight:800;color:var(--green);white-space:nowrap">+¥' + amt.toFixed(2) + '</div>'
          + '<button type="button" class="chip" style="min-height:30px;padding:4px 8px;font-size:12px" onclick="openIncomeModal(\'' + e.id + '\')">编辑</button>'
          + '<button type="button" class="chip" style="min-height:30px;padding:4px 8px;font-size:12px;color:var(--red)" onclick="delIncome(\'' + e.id + '\')">删</button>'
          + '</div>';
      });
    });
  }
  html += '</div>';

  box.innerHTML = html;
}

function openIncomeModal(id) {
  incomeEditId = '';
  var title = document.getElementById('incomeModalTitle');
  var amount = document.getElementById('inAmount');
  var cat = document.getElementById('inCategory');
  var period = document.getElementById('inPeriod');
  var date = document.getElementById('inDate');
  var note = document.getElementById('inNote');
  if (!amount) return;
  // 分类
  var cats = getIncomeCats();
  cat.innerHTML = cats.map(function (c) {
    return '<option value="' + escAttr(c) + '">' + esc(c) + '</option>';
  }).join('');
  if (id) {
    var e = (expenses || []).find(function (x) { return x.id === id; });
    if (!e || e['类型'] !== '收入') { toast('未找到该收入'); return; }
    incomeEditId = id;
    if (title) title.textContent = '✏️ 编辑收入';
    amount.value = Number(e['金额'] || 0);
    var c = e['分类'] || '工资';
    if (!cats.includes(c)) cat.innerHTML += '<option value="' + escAttr(c) + '">' + esc(c) + '</option>';
    cat.value = c;
    if (period) period.value = incomePeriod(e) || bjMonthStr();
    date.value = (e['日期'] || '').slice(0, 10) || bjTodayStr();
    note.value = stripIncomePeriod(e['备注'] || '');
  } else {
    if (title) title.textContent = '🏦 记一笔收入';
    amount.value = '';
    cat.value = '工资';
    // 正在浏览某月时，默认所属月=浏览月（在 7 月页记 7 月工资）
    if (period) period.value = savingsMonth || bjMonthStr();
    date.value = bjTodayStr();
    note.value = '';
  }
  document.getElementById('incomeOverlay').classList.add('active');
  setTimeout(function () { amount.focus(); }, 60);
}

function closeIncomeModal() {
  var el = document.getElementById('incomeOverlay');
  if (el) el.classList.remove('active');
  incomeEditId = '';
}

async function saveIncome() {
  var amount = parseFloat(document.getElementById('inAmount').value);
  if (!amount || amount <= 0) { alert('请输入金额'); return; }
  var periodEl = document.getElementById('inPeriod');
  var period = (periodEl && periodEl.value) || '';
  if (!/^\d{4}-\d{2}$/.test(period)) { alert('请选择所属月（算进哪个月）'); return; }
  var day = document.getElementById('inDate').value;
  if (!day) { alert('请选择到账日（到天）'); return; }
  var userNote = document.getElementById('inNote').value.trim();
  var data = {
    type: '收入',
    category: document.getElementById('inCategory').value || '工资',
    amount: amount,
    date: day, // 到账日 YYYY-MM-DD，服务端按北京时间 00:00 解析
    note: encodeIncomeNote(period, day, userNote),
  };
  var r;
  try {
    if (incomeEditId) r = await expenseApi('PUT', data, incomeEditId);
    else r = await expenseApi('POST', data);
  } catch (err) {
    alert('保存失败'); return;
  }
  if (r && r.error) { alert(r.error); return; }
  try {
    var fresh = await expenseApi('GET');
    if (Array.isArray(fresh)) expenses = fresh;
  } catch (err2) { /* keep old list */ }
  closeIncomeModal();
  // 跳到所属月（不是到账月）
  savingsMonth = period;
  renderSavings();
  toast((incomeEditId ? '收入已更新 · ' : '收入已记入 ') + period + (day.slice(0, 7) !== period ? '（到账 ' + day.slice(5) + '）' : ''));
}

async function delIncome(id) {
  var e = (expenses || []).find(function (x) { return x.id === id; });
  if (!e || e['类型'] !== '收入') return;
  var label = (e['分类'] || '收入') + ' ¥' + Number(e['金额'] || 0) + ' @所属' + (incomePeriod(e) || '?') + ' 到账' + (e['日期'] || '').slice(0, 10);
  if (!confirm('删除收入「' + label + '」？')) return;
  var r = await expenseApi('DELETE', null, id);
  if (r && r.error) { alert(r.error); return; }
  try {
    var fresh = await expenseApi('GET');
    if (Array.isArray(fresh)) expenses = fresh;
  } catch (err) { /* ignore */ }
  renderSavings();
  toast('已删除');
}

// 导出
if (typeof App !== 'undefined' && App) {
  App.savings = App.savings || {};
  App.savings.renderSavings = renderSavings;
  App.savings.getSavingsSummary = getSavingsSummary;
  App.savings.getMonthIncome = getMonthIncome;
  App.savings.getMonthCashOut = getMonthCashOut;
  App.savings.getMonthCashOutParts = getMonthCashOutParts;
  App.savings.getMonthSaved = getMonthSaved;
  App.savings.openIncomeModal = openIncomeModal;
}
window.renderSavings = renderSavings;
window.getSavingsSummary = getSavingsSummary;
window.getMonthIncome = getMonthIncome;
window.getMonthCashOut = getMonthCashOut;
window.getMonthCashOutParts = getMonthCashOutParts;
window.getMonthSaved = getMonthSaved;
window.openIncomeModal = openIncomeModal;
window.closeIncomeModal = closeIncomeModal;
window.saveIncome = saveIncome;
window.delIncome = delIncome;
window.shiftSavingsMonth = shiftSavingsMonth;
window.SAVINGS_START = SAVINGS_START;
window.incomePeriod = incomePeriod;
window.encodeIncomeNote = encodeIncomeNote;
window.stripIncomePeriod = stripIncomePeriod;
