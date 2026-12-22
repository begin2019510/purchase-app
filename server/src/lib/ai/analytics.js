'use strict';
// 只读支出分析数据层：与前端统计 / report.js 同口径，按用户隔离，不写任何业务表。
const crypto = require('crypto');
const db = require('../../db');

const MS = 86400000;
const TZ = 8 * 3600000;
const DATA_START = '2026-07';
const ACTIVE_BUY = ['已下单', '已到', '已归档'];
const EXPENSE_MARKERS = ['[固定]', '[采购]', '[采购分期]'];
const INCOME_PERIOD_RE = /\[归属:(\d{4}-\d{2})\]/;

class AnalyticsError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'AnalyticsError';
    this.status = status || 400;
    this.code = code || 'ANALYTICS_BAD_REQUEST';
    this.expose = true;
  }
}

const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
const round1 = n => Math.round((Number(n) || 0) * 10) / 10;
const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function currentMonth(nowMs) {
  return new Date((nowMs || Date.now()) + TZ).toISOString().slice(0, 7);
}

function isValidMonthStr(ym) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(ym || ''));
}

function monthRange(ym) {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  if (!y || !m) throw new AnalyticsError('月份格式应为 YYYY-MM', 400, 'BAD_MONTH');
  return {
    start: Date.UTC(y, m - 1, 1) - TZ,
    end: Date.UTC(y, m, 1) - TZ,
  };
}

function addMonths(ym, delta) {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - 1 + delta;
  const ny = y + Math.floor(m / 12);
  const nm = ((m % 12) + 12) % 12 + 1;
  return ny + '-' + String(nm).padStart(2, '0');
}

function normalizeMonth(value, opts) {
  const o = opts || {};
  const now = o.nowMs || Date.now();
  const cur = currentMonth(now);
  let ym = String(value == null ? '' : value).trim();
  if (!ym || ym === 'current' || ym === '本月' || ym === '这个月') ym = o.month || cur;
  if (!isValidMonthStr(ym)) throw new AnalyticsError('月份格式应为 YYYY-MM', 400, 'BAD_MONTH');
  if (ym < DATA_START) throw new AnalyticsError('数据从 ' + DATA_START + ' 开始统计', 400, 'BEFORE_DATA_START');
  if (!o.allowFuture && ym > cur) throw new AnalyticsError('不能查询未来月份（当前 ' + cur + '）', 400, 'FUTURE_MONTH');
  return ym;
}

function bjDate(ts) {
  if (!Number.isFinite(ts)) return '';
  return new Date(ts + TZ).toISOString().slice(0, 10);
}

function bjMonth(ts) {
  if (!Number.isFinite(ts)) return '';
  return new Date(ts + TZ).toISOString().slice(0, 7);
}

function parseSpecialAt(raw) {
  if (raw instanceof Date) return raw.getTime();
  const s = String(raw == null ? '' : raw);
  if (!s) return NaN;
  if (s.includes('T') || /[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return Date.parse(s);
  return Date.parse(s.replace(' ', 'T') + '+08:00');
}

function parseJsonData(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}

function isGeneralExpenseNote(note) {
  const s = String(note || '');
  return !EXPENSE_MARKERS.some(m => s.includes(m));
}

function incomePeriodOf(exp) {
  if ((exp.type || '') !== '收入') return null;
  const note = String(exp.note || '');
  if (!isGeneralExpenseNote(note)) return null;
  const m = INCOME_PERIOD_RE.exec(note);
  if (m && isValidMonthStr(m[1])) return m[1];
  return bjMonth(Number(exp.ts));
}

function buildInstallmentPlans(orders, nowMs) {
  const now = nowMs || Date.now();
  const nowIdx = (() => {
    const d = new Date(now + TZ);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  })();
  const plans = [];
  for (const r of orders) {
    if (r.budget_type === 'special') continue;
    const tp = Number(r.installments) || 0;
    if (tp <= 1 || !ACTIVE_BUY.includes(r.status)) continue;
    const dateMs = Number(r.date_ms) || 0;
    if (!dateMs) continue;
    const pd = new Date(dateMs + TZ);
    let start = String(r.installment_start || '');
    if (!isValidMonthStr(start)) start = pd.getUTCFullYear() + '-' + String(pd.getUTCMonth() + 1).padStart(2, '0');
    const sy = Number(start.slice(0, 4));
    const sm = Number(start.slice(5, 7));
    if (!sy || !sm) continue;
    const amount = round2(Number(r.installment_amount) || Math.round(((Number(r.price_paid) || 0) * (Number(r.qty) || 1)) / tp));
    if (!(amount > 0)) continue;
    const payDay = pd.getUTCDate() || 1;
    const events = [];
    for (let k = 0; k < tp; k++) {
      const idx = sy * 12 + (sm - 1) + k;
      const y = Math.floor(idx / 12);
      const m0 = idx % 12;
      const dim = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
      const day = Math.min(payDay, dim);
      const ts = Date.UTC(y, m0, day) - TZ;
      const month = y + '-' + String(m0 + 1).padStart(2, '0');
      events.push({
        ts,
        date: bjDate(ts),
        month,
        period: k + 1,
        totalPeriods: tp,
        amount,
        orderId: r.id,
        name: r.name || '未命名采购',
        category: r.category || '其他',
        status: r.status,
      });
    }
    const paidPeriods = clampNum(Number(r.installment_paid) || 0, 0, tp);
    const totalAmount = round2((Number(r.price_paid) || 0) * (Number(r.qty) || 1));
    plans.push({
      orderId: r.id,
      name: r.name || '未命名采购',
      category: r.category || '其他',
      status: r.status,
      amount,
      totalAmount,
      totalPeriods: tp,
      paidPeriods,
      startMonth: start,
      payDay,
      endMonth: addMonths(start, tp - 1),
      events: events.filter(ev => {
        const yy = Number(ev.month.slice(0, 4));
        const mm = Number(ev.month.slice(5, 7));
        return yy * 12 + (mm - 1) <= nowIdx; // 不把未来月份计入统计
      }),
      _allEventCount: tp,
    });
  }
  return plans;
}

function flattenInstallmentEvents(plans) {
  const out = [];
  for (const p of plans) {
    for (const ev of p.events) out.push(ev);
  }
  out.sort((a, b) => a.ts - b.ts || a.orderId - b.orderId);
  return out;
}

async function loadUserContext(user) {
  if (!user || !user.id) throw new AnalyticsError('用户不存在', 401, 'NO_USER');
  const [orderRows, expenseRows, specialRows, bRow, recRow] = await Promise.all([
    db.query(
      `SELECT o.id, o.status, o.qty, o.price_paid, o.installments, o.installment_amount,
              o.installment_start, o.installment_paid, o.date_ms, o.note, o.budget_type,
              n.name, n.category, s.name AS supplier_name, s.platform AS supplier_platform
         FROM purchase_orders o
         JOIN purchase_needs n ON n.id = o.need_id
         LEFT JOIN purchase_suppliers s ON s.id = o.supplier_id
        WHERE o.user_id = ? AND o.budget_type <> 'special'
        ORDER BY o.id ASC`, [user.id]),
    db.query(
      `SELECT id, type, amount, category, date_ms, note
         FROM expenses WHERE user_id = ?
        ORDER BY id ASC`, [user.id]),
    db.query(
      `SELECT e.event_type, e.amount, e.at, e.id
         FROM special_budget_events e
         JOIN special_budget_approvals a ON a.id = e.approval_id
        WHERE a.username = ? AND e.event_type IN ('pay', 'refund')
        ORDER BY e.at ASC, e.id ASC`, [user.username]),
    db.one('SELECT data FROM budgets WHERE user_id = ?', [user.id]),
    db.one('SELECT data FROM recurring WHERE user_id = ?', [user.id]),
  ]);
  const orders = orderRows.map(r => ({
    id: Number(r.id),
    status: r.status || '',
    qty: Number(r.qty) || 1,
    price_paid: Number(r.price_paid) || 0,
    installments: Number(r.installments) || 0,
    installment_amount: r.installment_amount == null ? null : Number(r.installment_amount),
    installment_start: r.installment_start || '',
    installment_paid: Number(r.installment_paid) || 0,
    date_ms: Number(r.date_ms) || 0,
    note: r.note || '',
    budget_type: r.budget_type || 'general',
    name: r.name || '',
    category: r.category || '其他',
    supplier_name: r.supplier_name || '',
    supplier_platform: r.supplier_platform || '',
  }));
  const expenses = expenseRows.map(r => ({
    id: Number(r.id),
    type: r.type || '支出',
    amount: Number(r.amount) || 0,
    category: r.category || '其他',
    date_ms: Number(r.date_ms) || 0,
    ts: Number(r.date_ms) || 0,
    note: r.note || '',
  }));
  const specialEvents = specialRows.map((r, i) => ({
    id: Number(r.id) || i,
    type: r.event_type,
    amount: Number(r.amount) || 0,
    ts: parseSpecialAt(r.at),
  })).filter(ev => Number.isFinite(ev.ts));
  const nowMs = Date.now();
  const plans = buildInstallmentPlans(orders, nowMs);
  const ctx = {
    user: { id: user.id, username: user.username },
    nowMs,
    orders,
    expenses,
    specialEvents,
    budgets: parseJsonData(bRow && bRow.data),
    recurring: parseJsonData(recRow && recRow.data),
    plans,
    instEvents: flattenInstallmentEvents(plans),
  };
  ctx._monthCache = new Map();
  ctx._itemsCache = null;
  return ctx;
}

function requireCtx(ctx) {
  if (!ctx || !Array.isArray(ctx.orders) || !Array.isArray(ctx.expenses)) {
    throw new AnalyticsError('分析上下文无效', 500, 'BAD_CTX');
  }
}

function installmentForMonth(ctx, ym) {
  return (ctx.instEvents || []).filter(ev => ev.month === ym);
}

function fixedNotesForMonth(ctx, ym) {
  const { start, end } = monthRange(ym);
  let total = 0;
  for (const e of ctx.expenses) {
    if ((e.type || '支出') !== '支出') continue;
    if (!String(e.note || '').includes('[固定]')) continue;
    if (!(e.ts >= start && e.ts < end)) continue;
    total += Number(e.amount) || 0;
  }
  return round2(total);
}

function recurringActiveItems(ctx) {
  const items = ctx.recurring && Array.isArray(ctx.recurring.items) ? ctx.recurring.items : [];
  return items.filter(i => i && i.active).map(i => ({
    name: String(i.name || '未命名').slice(0, 40),
    amount: round2(i.amount),
    category: String(i.category || '其他').slice(0, 20),
  }));
}

function monthData(ctx, ym) {
  requireCtx(ctx);
  if (!ctx._monthCache) ctx._monthCache = new Map();
  if (ctx._monthCache.has(ym)) return ctx._monthCache.get(ym);
  const { start, end } = monthRange(ym);
  const direct = [];
  const exp = [];
  const incomes = [];
  const installments = [];
  const specials = [];
  let directBuy = 0, expense = 0, income = 0, special = 0;
  let count = 0;
  const catMap = new Map();
  const days = new Map();
  function addCat(cat, field, amt) {
    if (!catMap.has(cat)) catMap.set(cat, { name: cat, amount: 0, buy: 0, expense: 0, special: 0 });
    const c = catMap.get(cat);
    c[field] += amt;
    if (field === 'buy') c.amount += amt;
    else c.amount += amt;
  }
  for (const r of ctx.orders) {
    if (r.budget_type === 'special') continue;
    if (!ACTIVE_BUY.includes(r.status)) continue;
    if ((Number(r.installments) || 0) > 1) continue;
    const ts = Number(r.date_ms) || 0;
    if (!(ts >= start && ts < end)) continue;
    const amt = (Number(r.price_paid) || 0) * (Number(r.qty) || 1);
    if (!(amt > 0)) continue;
    const cat = r.category || '其他';
    directBuy += amt;
    count += 1;
    addCat(cat, 'buy', amt);
    const date = bjDate(ts);
    days.set(date, (days.get(date) || 0) + amt);
    direct.push({
      kind: 'purchase',
      id: r.id,
      ts,
      date,
      month: ym,
      title: r.name || '未命名采购',
      category: cat,
      amount: round2(amt),
      note: r.note || '',
      status: r.status,
      supplier: r.supplier_name || r.supplier_platform || '',
    });
  }
  for (const ev of installmentForMonth(ctx, ym)) {
    const amt = ev.amount;
    if (!(amt > 0)) continue;
    installments.push({
      kind: 'installment',
      id: ev.orderId,
      ts: ev.ts,
      date: ev.date,
      month: ym,
      title: ev.name,
      category: ev.category,
      amount: round2(amt),
      period: ev.period,
      totalPeriods: ev.totalPeriods,
      status: ev.status,
      note: '第' + ev.period + '/' + ev.totalPeriods + '期',
    });
    count += 1;
    addCat(ev.category, 'buy', amt);
    days.set(ev.date, (days.get(ev.date) || 0) + amt);
  }
  for (const e of ctx.expenses) {
    if ((e.type || '支出') !== '支出') continue;
    if (!isGeneralExpenseNote(e.note)) continue;
    const ts = Number(e.ts) || 0;
    if (!(ts >= start && ts < end)) continue;
    const amt = Number(e.amount) || 0;
    if (!(amt > 0)) continue;
    const cat = e.category || '其他';
    expense += amt;
    count += 1;
    addCat(cat, 'expense', amt);
    const date = bjDate(ts);
    days.set(date, (days.get(date) || 0) + amt);
    exp.push({
      kind: 'expense',
      id: e.id,
      ts,
      date,
      month: ym,
      title: e.note ? String(e.note).slice(0, 120) : cat,
      category: cat,
      amount: round2(amt),
      note: e.note || '',
    });
  }
  for (const e of ctx.expenses) {
    if ((e.type || '') !== '收入') continue;
    if (!isGeneralExpenseNote(e.note)) continue;
    if (incomePeriodOf(e) !== ym) continue;
    const ts = Number(e.ts) || 0;
    const amt = Number(e.amount) || 0;
    if (!(amt > 0)) continue;
    income += amt;
    incomes.push({
      kind: 'income',
      id: e.id,
      ts,
      date: bjDate(ts),
      month: ym,
      title: e.note ? String(e.note).replace(INCOME_PERIOD_RE, '').trim().slice(0, 80) || '收入' : '收入',
      category: e.category || '其他',
      amount: round2(amt),
      note: e.note || '',
    });
  }
  for (const ev of ctx.specialEvents) {
    if (!(ev.ts >= start && ev.ts < end)) continue;
    const amt = ev.type === 'pay' ? ev.amount : -ev.amount;
    special += amt;
    count += 1;
    addCat('特殊预算', 'special', amt);
    const date = bjDate(ev.ts);
    days.set(date, (days.get(date) || 0) + amt);
    specials.push({
      kind: 'special',
      ts: ev.ts,
      date,
      month: ym,
      title: '特殊预算' + (ev.type === 'pay' ? '付款' : '退款'),
      category: '特殊预算',
      amount: round2(amt),
      note: ev.type === 'pay' ? '付款' : '退款',
    });
  }
  special = round2(special);
  const buy = round2(directBuy + sumInstallments(installments));
  const categories = Array.from(catMap.values()).map(c => ({
    name: c.name,
    amount: round2(c.amount),
    buy: round2(c.buy),
    expense: round2(c.expense),
    special: round2(c.special),
  })).filter(c => Math.abs(c.amount) > 0.004)
    .sort((a, b) => b.amount - a.amount);
  let topDay = null;
  for (const [date, amount] of days.entries()) {
    if (!topDay || amount > topDay.amount) topDay = { date, amount: round2(amount) };
  }
  const total = round2(buy + expense + special);
  const cashOutNoInstallment = round2(directBuy + expense + special);
  const md = {
    month: ym,
    start,
    end,
    direct,
    exp,
    incomes,
    installments,
    specials,
    directBuy: round2(directBuy),
    installment: round2(sumInstallments(installments)),
    buy,
    expense: round2(expense),
    special,
    income: round2(income),
    total,
    count,
    cashOutNoInstallment,
    saved: round2(income - cashOutNoInstallment),
    categories,
    topDay,
    days,
  };
  ctx._monthCache.set(ym, md);
  return md;
}

function sumInstallments(events) {
  return events.reduce((s, e) => s + (Number(e.amount) || 0), 0);
}

function budgetForMonth(ctx, ym, md) {
  const mdata = md || monthData(ctx, ym);
  const rawBudget = ctx.budgets ? ctx.budgets[ym] : null;
  let budget = 0;
  if (typeof rawBudget === 'number') budget = rawBudget;
  else if (rawBudget && typeof rawBudget === 'object') budget = Number(rawBudget.total) || 0;
  const recItems = recurringActiveItems(ctx);
  const recurringFixed = round2(recItems.reduce((s, i) => s + i.amount, 0));
  const fixedNotes = fixedNotesForMonth(ctx, ym);
  const fixed = round2(Math.max(recurringFixed, fixedNotes));
  const installmentDeduction = round2(mdata.installment);
  const available = round2(Math.max(budget - fixed - installmentDeduction, 0));
  const generalUsed = round2(mdata.directBuy + mdata.expense);
  const generalRemaining = round2(available - generalUsed);
  const usagePct = budget > 0
    ? (available > 0
      ? Math.min(Math.round(generalUsed / available * 100), 999)
      : (generalUsed > 0 ? 999 : 0))
    : null;
  return {
    month: ym,
    hasBudget: budget > 0,
    budgetTotal: round2(budget),
    recurringFixed,
    fixedNotes,
    fixed,
    installmentDeduction,
    available,
    directBuy: mdata.directBuy,
    expense: mdata.expense,
    generalUsed,
    generalRemaining,
    special: mdata.special,
    totalRemaining: round2(generalRemaining - mdata.special),
    usagePct,
    recurringItems: recItems.slice(0, 20),
  };
}

function summaryForMonth(ctx, ym, opts) {
  const o = opts || {};
  const md = monthData(ctx, ym);
  const budget = budgetForMonth(ctx, ym, md);
  const catLimit = clampNum(Number(o.catLimit) || 8, 1, 50);
  const topCategories = md.categories.slice(0, catLimit).map(c => ({
    name: c.name,
    amount: round2(c.amount),
    sharePct: md.total > 0 ? round1(c.amount / md.total * 100) : 0,
    buy: c.buy,
    expense: c.expense,
    special: c.special,
  }));
  let vsPrev = null;
  const prevMonth = addMonths(ym, -1);
  if (prevMonth >= DATA_START) {
    const pmd = monthData(ctx, prevMonth);
    vsPrev = {
      month: prevMonth,
      total: pmd.total,
      delta: round2(md.total - pmd.total),
      deltaPct: pmd.total > 0 ? round1((md.total - pmd.total) / pmd.total * 100) : null,
    };
  }
  return {
    month: ym,
    total: md.total,
    directBuy: md.directBuy,
    installment: md.installment,
    buy: md.buy,
    expense: md.expense,
    special: md.special,
    count: md.count,
    income: md.income,
    saved: md.saved,
    topCategories,
    topDay: md.topDay,
    budget: o.budgetBrief === false ? undefined : {
      hasBudget: budget.hasBudget,
      budgetTotal: budget.budgetTotal,
      fixed: budget.fixed,
      installmentDeduction: budget.installmentDeduction,
      available: budget.available,
      generalUsed: budget.generalUsed,
      generalRemaining: budget.generalRemaining,
      special: budget.special,
      totalRemaining: budget.totalRemaining,
      usagePct: budget.usagePct,
    },
    vsPrev,
  };
}

function allItems(ctx) {
  requireCtx(ctx);
  if (ctx._itemsCache) return ctx._itemsCache;
  const startTs = monthRange(DATA_START).start;
  const now = Date.now();
  const items = [];
  for (const r of ctx.orders) {
    if (r.budget_type === 'special') continue;
    if (!ACTIVE_BUY.includes(r.status)) continue;
    if ((Number(r.installments) || 0) > 1) continue;
    const ts = Number(r.date_ms) || 0;
    if (ts < startTs) continue;
    const amt = (Number(r.price_paid) || 0) * (Number(r.qty) || 1);
    if (!(amt > 0)) continue;
    items.push({
      kind: 'purchase',
      id: 'order-' + r.id,
      ts,
      date: bjDate(ts),
      month: bjMonth(ts),
      title: r.name || '未命名采购',
      category: r.category || '其他',
      amount: round2(amt),
      note: r.note || '',
      status: r.status,
      supplier: r.supplier_name || r.supplier_platform || '',
    });
  }
  for (const ev of ctx.instEvents || []) {
    if (ev.ts < startTs) continue; // 只保留已到月份的应还事件（与月统计一致）
    items.push({
      kind: 'installment',
      id: 'plan-' + ev.orderId,
      ts: ev.ts,
      date: ev.date,
      month: ev.month,
      title: ev.name,
      category: ev.category || '其他',
      amount: round2(ev.amount),
      note: '第' + ev.period + '/' + ev.totalPeriods + '期',
      period: ev.period,
      totalPeriods: ev.totalPeriods,
      status: ev.status,
    });
  }
  for (const e of ctx.expenses) {
    const ts = Number(e.ts) || 0;
    if (ts < startTs) continue;
    const amt = Number(e.amount) || 0;
    if (!(amt > 0)) continue;
    if ((e.type || '支出') === '支出') {
      if (!isGeneralExpenseNote(e.note)) continue;
      items.push({
        kind: 'expense',
        id: 'expense-' + e.id,
        ts,
        date: bjDate(ts),
        month: bjMonth(ts),
        title: e.note ? String(e.note).replace(INCOME_PERIOD_RE, '').trim().slice(0, 120) || (e.category || '其他') : (e.category || '其他'),
        category: e.category || '其他',
        amount: round2(amt),
        note: e.note || '',
      });
    } else if (e.type === '收入') {
      if (!isGeneralExpenseNote(e.note)) continue;
      const bm = incomePeriodOf(e);
      if (!bm || bm < DATA_START) continue;
      items.push({
        kind: 'income',
        id: 'income-' + e.id,
        ts,
        date: bjDate(ts),
        month: bm,
        title: e.note ? String(e.note).replace(INCOME_PERIOD_RE, '').trim().slice(0, 120) || '收入' : '收入',
        category: e.category || '其他',
        amount: round2(amt),
        note: e.note || '',
      });
    }
  }
  for (const ev of ctx.specialEvents) {
    if (ev.ts < startTs) continue;
    const amt = ev.type === 'pay' ? ev.amount : -ev.amount;
    if (!Math.abs(amt)) continue;
    items.push({
      kind: 'special',
      ts: ev.ts,
      date: bjDate(ev.ts),
      month: bjMonth(ev.ts),
      title: '特殊预算' + (ev.type === 'pay' ? '付款' : '退款'),
      category: '特殊预算',
      amount: round2(amt),
      note: ev.type === 'pay' ? '付款' : '退款',
    });
  }
  items.sort((a, b) => b.ts - a.ts || String(a.id || '').localeCompare(String(b.id || '')));
  ctx._itemsCache = items;
  return items;
}

const TYPE_ALIASES = {
  all: 'all',
  '全部': 'all',
  expense: 'expense',
  '支出': 'expense',
  '记账': 'expense',
  purchase: 'purchase',
  '采购': 'purchase',
  installment: 'installment',
  '分期': 'installment',
  income: 'income',
  '收入': 'income',
  special: 'special',
  '特批': 'special',
  '特殊预算': 'special',
};

function matchType(item, type) {
  if (!type || type === 'all') return true;
  if (type === 'purchase') return item.kind === 'purchase' || item.kind === 'installment';
  if (type === 'installment') return item.kind === 'installment';
  return item.kind === type;
}

function compactItem(it) {
  const out = {
    date: it.date,
    kind: it.kind,
    title: String(it.title || '').slice(0, 120),
    category: it.category || '其他',
    amount: it.amount,
  };
  if (it.period) out.period = it.period + '/' + it.totalPeriods;
  if (it.status) out.status = it.status;
  if (it.supplier) out.supplier = it.supplier;
  if (it.note && it.note !== it.title) out.note = String(it.note).slice(0, 100);
  return out;
}

function listMonthItems(ctx, ym, opts) {
  const o = opts || {};
  const month = normalizeMonth(ym, o);
  const type = TYPE_ALIASES[String(o.type || 'all').toLowerCase()] || null;
  if (o.type && !type) throw new AnalyticsError('--type 仅支持 all|expense|purchase|installment|income|special', 400, 'BAD_TYPE');
  const limit = clampNum(Number(o.limit) || 20, 1, 50);
  const category = String(o.category || '').trim().toLowerCase();
  let matched = allItems(ctx).filter(it => it.month === month && matchType(it, type || 'all'));
  if (category) matched = matched.filter(it => String(it.category || '').toLowerCase().includes(category));
  return {
    month,
    type: type || 'all',
    totalMatched: matched.length,
    returned: Math.min(matched.length, limit),
    items: matched.slice(0, limit).map(compactItem),
  };
}

function searchItems(ctx, opts) {
  const o = opts || {};
  const keyword = String(o.keyword || '').trim();
  if (!keyword) throw new AnalyticsError('search 需要关键词，例如 search 牛肉面 --month 2026-10', 400, 'MISSING_KEYWORD');
  if (keyword.length > 80) throw new AnalyticsError('搜索关键词过长', 400, 'KEYWORD_TOO_LONG');
  const typeKey = String(o.type || 'all').toLowerCase();
  const type = TYPE_ALIASES[typeKey];
  if (!type) throw new AnalyticsError('--type 仅支持 all|expense|purchase|installment|income|special', 400, 'BAD_TYPE');
  let month = null;
  if (o.month) month = normalizeMonth(o.month, o);
  const limit = clampNum(Number(o.limit) || 10, 1, 30);
  const terms = keyword.toLowerCase().split(/\s+/).filter(Boolean);
  const matched = allItems(ctx).filter(it => {
    if (month && it.month !== month) return false;
    if (!matchType(it, type)) return false;
    const hay = [it.title, it.category, it.note, it.status, it.supplier, it.kind]
      .filter(Boolean).join(' ').toLowerCase();
    return terms.every(t => hay.includes(t));
  });
  return {
    keyword,
    month: month || 'all',
    type,
    totalMatched: matched.length,
    returned: Math.min(matched.length, limit),
    items: matched.slice(0, limit).map(compactItem),
  };
}

function topItems(ctx, ym, limitOpt) {
  const month = normalizeMonth(ym, ctx);
  const limit = clampNum(Number(limitOpt) || 5, 1, 15);
  const all = allItems(ctx).filter(it => it.month === month && it.kind !== 'income' && it.amount > 0);
  const sorted = all.slice().sort((a, b) => b.amount - a.amount);
  return {
    month,
    totalSpendItems: all.length,
    returned: Math.min(sorted.length, limit),
    items: sorted.slice(0, limit).map(compactItem),
    topExpenses: all.filter(it => it.kind === 'expense').sort((a, b) => b.amount - a.amount).slice(0, limit).map(compactItem),
    topPurchases: all.filter(it => it.kind === 'purchase' || it.kind === 'installment').sort((a, b) => b.amount - a.amount).slice(0, limit).map(compactItem),
  };
}

function categoriesForMonth(ctx, ym, limitOpt) {
  const month = normalizeMonth(ym, ctx);
  const md = monthData(ctx, month);
  const limit = clampNum(Number(limitOpt) || 15, 1, 30);
  return {
    month,
    total: md.total,
    returned: Math.min(md.categories.length, limit),
    categories: md.categories.slice(0, limit).map(c => ({
      name: c.name,
      amount: c.amount,
      sharePct: md.total > 0 ? round1(c.amount / md.total * 100) : 0,
      buy: c.buy,
      expense: c.expense,
      special: c.special,
    })),
  };
}

function trend(ctx, nOpt) {
  const now = Date.now();
  const cur = currentMonth(now);
  const n = clampNum(Number(nOpt) || 6, 1, 24);
  const rows = [];
  let m = addMonths(cur, -(n - 1));
  if (m < DATA_START) m = DATA_START;
  while (m <= cur) {
    const md = monthData(ctx, m);
    const b = budgetForMonth(ctx, m, md);
    rows.push({
      month: m,
      total: md.total,
      directBuy: md.directBuy,
      installment: md.installment,
      expense: md.expense,
      special: md.special,
      income: md.income,
      saved: md.saved,
      budgetTotal: b.budgetTotal,
      available: b.available,
      usagePct: b.usagePct,
    });
    m = addMonths(m, 1);
  }
  return { months: rows.length, rows };
}

function compareMonths(ctx, mA, mB) {
  const a = normalizeMonth(mA, ctx);
  const b = normalizeMonth(mB, ctx);
  const sa = summaryForMonth(ctx, a, { catLimit: 50 });
  const sb = summaryForMonth(ctx, b, { catLimit: 50 });
  const mapA = new Map(monthData(ctx, a).categories.map(c => [c.name, c]));
  const mapB = new Map(monthData(ctx, b).categories.map(c => [c.name, c]));
  const names = new Set([...mapA.keys(), ...mapB.keys()]);
  const categoryChanges = [];
  for (const name of names) {
    const ca = mapA.get(name) || { amount: 0 };
    const cb = mapB.get(name) || { amount: 0 };
    const diff = round2(cb.amount - ca.amount);
    if (Math.abs(diff) > 0.004) categoryChanges.push({ name, [a]: round2(ca.amount), [b]: round2(cb.amount), diff });
  }
  categoryChanges.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
  const strip = s => ({
    month: s.month, total: s.total, directBuy: s.directBuy, installment: s.installment,
    buy: s.buy, expense: s.expense, special: s.special, count: s.count,
    income: s.income, saved: s.saved, budget: s.budget,
  });
  return {
    from: a,
    to: b,
    totals: {
      totalDelta: round2(sb.total - sa.total),
      totalDeltaPct: sa.total > 0 ? round1((sb.total - sa.total) / sa.total * 100) : null,
      expenseDelta: round2(sb.expense - sa.expense),
      directBuyDelta: round2(sb.directBuy - sa.directBuy),
      installmentDelta: round2(sb.installment - sa.installment),
      specialDelta: round2(sb.special - sa.special),
      savedDelta: round2(sb.saved - sa.saved),
    },
    summaries: { [a]: strip(sa), [b]: strip(sb) },
    categoryChanges: categoryChanges.slice(0, 10),
  };
}

function budgetDetail(ctx, ym) {
  const month = normalizeMonth(ym, ctx);
  const md = monthData(ctx, month);
  const b = budgetForMonth(ctx, month, md);
  return {
    month,
    ...b,
    note: b.hasBudget ? '一般预算使用率=(直购+一般记账)/(预算-固定-分期)；特殊预算单独统计' : '该月未设置预算，以下仅列固定/分期与已支出参考',
  };
}

function installmentsDetail(ctx, ym) {
  const month = normalizeMonth(ym, ctx);
  const due = installmentForMonth(ctx, month).map(ev => ({
    date: ev.date,
    title: ev.name,
    category: ev.category,
    amount: round2(ev.amount),
    period: ev.period + '/' + ev.totalPeriods,
  }));
  const plans = (ctx.plans || []).map(p => ({
    title: p.name,
    category: p.category,
    status: p.status,
    monthly: p.amount,
    totalAmount: p.totalAmount,
    totalPeriods: p.totalPeriods,
    paidPeriods: p.paidPeriods,
    remainingPeriods: Math.max(p.totalPeriods - p.paidPeriods, 0),
    startMonth: p.startMonth,
    endMonth: p.endMonth,
  })).slice(0, 30);
  return {
    month,
    dueTotal: round2(due.reduce((s, e) => s + e.amount, 0)),
    due: due.slice(0, 30),
    activePlanCount: plans.length,
    plans,
  };
}

function savingsDetail(ctx, ym) {
  const month = normalizeMonth(ym, ctx);
  const md = monthData(ctx, month);
  let cumIncome = 0, cumOut = 0;
  let m = DATA_START;
  while (m <= month) {
    const x = monthData(ctx, m);
    cumIncome += x.income;
    cumOut += x.cashOutNoInstallment;
    m = addMonths(m, 1);
  }
  return {
    month,
    income: md.income,
    expense: md.expense,
    directBuy: md.directBuy,
    special: md.special,
    cashOut: md.cashOutNoInstallment,
    saved: md.saved,
    note: '存下口径=收入-(直购+一般记账+特批净现金)，不含分期月供；与前端存下页一致',
    cumulativeFrom: DATA_START,
    cumulative: {
      income: round2(cumIncome),
      cashOut: round2(cumOut),
      saved: round2(cumIncome - cumOut),
    },
  };
}

function monthsList(ctx) {
  const cur = currentMonth(Date.now());
  const rows = [];
  let m = DATA_START;
  while (m <= cur) {
    const md = monthData(ctx, m);
    rows.push({ month: m, total: md.total, expense: md.expense, directBuy: md.directBuy, installment: md.installment, special: md.special, count: md.count });
    m = addMonths(m, 1);
  }
  return { dataStart: DATA_START, currentMonth: cur, months: rows };
}

function overview(ctx) {
  const cur = currentMonth(Date.now());
  const activePlans = ctx.plans || [];
  const monthlyInstallment = round2(activePlans.reduce((s, p) => s + p.amount, 0));
  let expensesCount = 0, incomeCount = 0;
  const startTs = monthRange(DATA_START).start;
  for (const e of ctx.expenses) {
    if ((Number(e.ts) || 0) < startTs) continue;
    if ((e.type || '支出') === '支出' && isGeneralExpenseNote(e.note)) expensesCount++;
    else if (e.type === '收入' && isGeneralExpenseNote(e.note)) incomeCount++;
  }
  let purchaseCount = 0;
  for (const r of ctx.orders) {
    if (!ACTIVE_BUY.includes(r.status)) continue;
    if ((Number(r.date_ms) || 0) < startTs) continue;
    purchaseCount++;
  }
  const budgetMonths = Object.keys(ctx.budgets || {})
    .filter(k => isValidMonthStr(k) && k >= DATA_START && k <= cur)
    .sort();
  return {
    dataStart: DATA_START,
    currentMonth: cur,
    nowBj: new Date(Date.now() + TZ).toISOString().slice(0, 16).replace('T', ' '),
    purchaseOrders: purchaseCount,
    generalExpenses: expensesCount,
    incomeRecords: incomeCount,
    activeInstallmentPlans: activePlans.length,
    monthlyInstallmentTotal: monthlyInstallment,
    budgetMonths,
  };
}

function buildSnapshot(ctx, monthOpt) {
  const month = normalizeMonth(monthOpt || currentMonth(Date.now()), ctx);
  const summary = summaryForMonth(ctx, month, { catLimit: 6 });
  const recent = trend(ctx, 6).rows;
  const plans = (ctx.plans || []).slice(0, 4).map(p => ({
    title: p.name,
    category: p.category,
    monthly: p.amount,
    remainingPeriods: Math.max(p.totalPeriods - p.paidPeriods, 0),
    endMonth: p.endMonth,
  }));
  return JSON.stringify({
    v: 1,
    dataStart: DATA_START,
    currentMonth: currentMonth(Date.now()),
    selectedMonth: month,
    summary,
    recentMonths: recent,
    activeInstallmentPlans: plans,
    definitions: {
      total: '总支出=直购+分期月供(installment)+一般记账+特批净现金',
      budgetUsage: '一般预算使用率=(直购+一般记账)/(预算-固定-分期月供)',
      saved: '存下=收入-(直购+一般记账+特批净现金)，不含分期月供',
      special: '特批净现金单独统计，不并入一般采购，不扣一般剩余',
    },
  });
}

function fingerprintContext(ctx, extra) {
  const payload = {
    orders: (ctx.orders || []).map(r => [r.id, r.status, r.qty, r.price_paid, r.installments, r.installment_amount, r.installment_start, r.installment_paid, r.date_ms, r.note, r.name, r.category]),
    expenses: (ctx.expenses || []).map(e => [e.id, e.type, e.amount, e.category, e.date_ms, e.note]),
    special: (ctx.specialEvents || []).map(e => [e.id, e.type, e.amount, e.ts]),
    budgets: ctx.budgets || {},
    recurring: ctx.recurring || {},
    extra: extra || {},
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

module.exports = {
  DATA_START,
  ACTIVE_BUY,
  AnalyticsError,
  currentMonth,
  isValidMonthStr,
  monthRange,
  addMonths,
  normalizeMonth,
  loadUserContext,
  monthData,
  budgetForMonth,
  summaryForMonth,
  listMonthItems,
  searchItems,
  topItems,
  categoriesForMonth,
  trend,
  compareMonths,
  budgetDetail,
  installmentsDetail,
  savingsDetail,
  monthsList,
  overview,
  buildSnapshot,
  fingerprintContext,
  buildInstallmentPlans,
  _parseSpecialAt: parseSpecialAt,
};
