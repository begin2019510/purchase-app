// 动态周预算纯函数测试：vm 加载 js/api.js，不依赖浏览器 DOM。
// 核心不变式（v3.2.10）：当前+未来各周「剩余」之和 == max(一般剩余, 0)。
// 一般剩余不扣特殊；特殊只进合计。失败过的场景：未来周分摊/预记被扣两次。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const API_CODE = fs.readFileSync(path.join(ROOT, 'js', 'api.js'), 'utf8');

let failed = 0;
let passed = 0;
function ok(label, cond, extra) {
  if (cond) { passed++; console.log('ok   ' + label); }
  else { failed++; console.log('FAIL ' + label + (extra === undefined ? '' : ' :: ' + extra)); }
}
function near(a, b, eps) { return Math.abs(a - b) <= (eps === undefined ? 1e-6 : eps); }
function eqNum(label, got, want) { ok(label + ' = ' + want, near(got, want), 'got ' + got); }

// 以固定北京时间构造 API 上下文；Date.now 冻结，避免测试随运行日期漂移。
function makeCtx(nowIso, opt) {
  opt = opt || {};
  const store = {};
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(nowIso); else super(...args); }
    static now() { return new RealDate(nowIso).getTime(); }
  }
  const sandbox = {
    console, JSON, Math, Number, String, Array, Object, Boolean,
    parseInt, parseFloat, isNaN, isFinite, Date: FakeDate,
    API_BASE: '', setTimeout, clearTimeout,
    localStorage: {
      getItem: k => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: k => { delete store[k]; }
    },
    document: {
      body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } },
      documentElement: { classList: { add() {}, remove() {} } },
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    getPin: () => 'test',
    refreshAccessToken: async () => null,
    toast: () => {},
    expenses: opt.expenses || [],
    needsList: [],
    getMonth: d => {
      if (!d) return null;
      try {
        const ts = typeof d === 'number' ? d : RealDate.parse(d);
        return new RealDate(ts + 8 * 3600 * 1000).toISOString().slice(0, 7);
      } catch (e) { return null; }
    },
    getThisMonth: () => nowIso.slice(0, 7),
    getMonthInstallmentTotal: opt.installmentTotal || (() => 0),
    isActiveBuy: s => ['已下单', '已到', '已归档'].indexOf(String(s || '')) >= 0,
    isSpecialOrder: o => !!o && (o['特殊预算'] === '1' || o['特殊预算'] === 1 || o['特殊预算'] === true),
    orderRows: opt.orderRows || (() => []),
    App: { api: {} },
    window: null
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(API_CODE, sandbox, { filename: 'api.js' });
  store['purchase_budgets'] = JSON.stringify(opt.budgets || {});
  vm.runInContext('_recurringData.items = ' + JSON.stringify(opt.recurring || []), sandbox);
  if (opt.special) sandbox.App.api.setSpecialNetCash(nowIso.slice(0, 7), opt.special);
  return sandbox;
}

function weekState(ctx, month) {
  const A = ctx.App.api;
  const pool = A.getBudgetPool(month);
  const today = new RealNow(ctx).iso();
  let currentWeek = A.getWeekForDate(today, month);
  if (currentWeek < 0) currentWeek = 0;
  const weeks = A.getMonthWeeks(month);
  const rows = [];
  let sumAll = 0;
  let sumCurrentFuture = 0;
  for (let i = 0; i < weeks.length; i++) {
    const quota = A.getDynamicWeekBudget(month, i);
    const spend = A.getWeekSpending(month, i);
    const remaining = Math.max(quota - spend, 0);
    rows.push({ i, quota, spend, remaining });
    sumAll += remaining;
    if (i >= currentWeek) sumCurrentFuture += remaining;
  }
  return { pool, currentWeek, rows, sumAll, sumCurrentFuture };
}
// 从上下文中取冻结的“今天”，避免测试依赖宿主 Date
class RealNow {
  constructor(ctx) { this.ctx = ctx; }
  iso() { return vm.runInContext('new Date(Date.now()+8*3600*1000).toISOString().slice(0,10)', this.ctx); }
}

function assertInvariant(label, ctx, month) {
  const st = weekState(ctx, month);
  const want = Math.max(st.pool.remaining, 0);
  eqNum(label + '：当前+未来周剩余合计', st.sumCurrentFuture, want);
  st.rows.forEach(r => {
    if (r.i >= st.currentWeek) {
      eqNum(label + '：第' + (r.i + 1) + '周剩余', r.remaining, want / (st.rows.length - st.currentWeek));
    }
  });
  return st;
}

// ---------- 0. 周切分与日期 ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {});
  const A = ctx.App.api;
  const w = A.getMonthWeeks('2026-12');
  ok('31 天按 8/8/8/7 切 4 周', w.map(x => x.end - x.start + 1).join('/') === '8/8/8/7', JSON.stringify(w));
  ok('12-06 属于第 1 周', A.getWeekForDate('2026-12-06', '2026-12') === 0);
  ok('12-09 属于第 2 周', A.getWeekForDate('2026-12-09', '2026-12') === 1);
}

// ---------- 1. 未来周的记账支出不应被重复扣（主修复） ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    recurring: [{ active: true, amount: 1000 }],
    orderRows: () => [{ '单价': 500, '数量': 1, '状态': '已到', '日期': '2026-12-04' }],
    expenses: [
      { '类型': '支出', '金额': 200, '日期': '2026-12-03', '备注': '餐' },
      { '类型': '支出', '金额': 100, '日期': '2026-12-10', '备注': '预记' }
    ],
    special: 230
  });
  const st = assertInvariant('预记未来支出', ctx, '2026-12');
  eqNum('可用池 = 5000−1000', st.pool.available, 4000);
  eqNum('采购支出 500', st.pool.directPurchaseSpend, 500);
  eqNum('记账支出 300', st.pool.expenseSpend, 300);
  eqNum('特殊净现金 230', st.pool.specialSpend, 230);
  // 一般剩余不扣特殊；合计剩余才扣
  eqNum('一般剩余 = 4000−500−300', st.pool.remaining, 3200);
  eqNum('合计剩余 = 一般−特殊 2970', st.pool.totalRemaining, 2970);
  eqNum('第 2 周额度含该周预记 100', st.rows[1].quota, 3200 / 4 + 100);
  eqNum('第 2 周剩余仍为一般剩余 1/4', st.rows[1].remaining, 3200 / 4);
}

// ---------- 2. 月内推进到第 2/3 周，当前+未来剩余仍等于剩余池 ----------
['2026-12-10T12:00:00+08:00', '2026-12-20T12:00:00+08:00'].forEach(now => {
  const ctx = makeCtx(now, {
    budgets: { '2026-12': { total: 5000 } },
    recurring: [{ active: true, amount: 1000 }],
    orderRows: () => [{ '单价': 500, '数量': 1, '状态': '已到', '日期': '2026-12-04' }],
    expenses: [
      { '类型': '支出', '金额': 200, '日期': '2026-12-03' },
      { '类型': '支出', '金额': 100, '日期': '2026-12-10' }
    ],
    special: 230
  });
  const st = assertInvariant('月份推进 ' + now.slice(0, 10), ctx, '2026-12');
  ok('过去周按可用池均分（历史展示）', near(st.rows[0].quota, 4000 / 4), String(st.rows[0].quota));
});

// ---------- 3. 跨多周分摊：每一周的分摊都要加回 ----------
{
  const split = [{ '类型': '支出', '金额': 4000, '日期': '2026-12-01', '备注': '房租', '分摊周数': 4, '分摊开始周': 0 }];
  [['2026-12-06T12:00:00+08:00', 0], ['2026-12-10T12:00:00+08:00', 1], ['2026-12-20T12:00:00+08:00', 2]].forEach(([now, cw]) => {
    const ctx = makeCtx(now, { budgets: { '2026-12': { total: 5000 } }, expenses: split });
    const st = assertInvariant('4 周分摊 ' + now.slice(0, 10), ctx, '2026-12');
    ok('当前周序号 = ' + cw, st.currentWeek === cw, String(st.currentWeek));
    eqNum('分摊总支出', st.pool.expenseSpend, 4000);
    eqNum('剩余池', st.pool.remaining, 1000);
    eqNum('每期分摊', st.rows[0].spend, 1000);
  });
}

// ---------- 4. 普通未来日期支出（非分摊） ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    expenses: [
      { '类型': '支出', '金额': 200, '日期': '2026-12-03' },
      { '类型': '支出', '金额': 400, '日期': '2026-12-28' }
    ]
  });
  const st = assertInvariant('未来日期支出 400', ctx, '2026-12');
  eqNum('剩余池', st.pool.remaining, 4400);
  eqNum('第 4 周剩余', st.rows[3].remaining, 1100);
}

// ---------- 5. 只有采购 / 只有特殊 / 分期 / 固定 ----------
{
  let ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    orderRows: () => [{ '单价': 2000, '数量': 1, '状态': '已到', '日期': '2026-12-04' }]
  });
  let st = assertInvariant('仅采购 2000', ctx, '2026-12');
  eqNum('采购后剩余池', st.pool.remaining, 3000);

  ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } }, special: 1000
  });
  st = assertInvariant('仅特殊净现金 1000', ctx, '2026-12');
  // 特殊不进一般剩余/周额度
  eqNum('仅特殊时一般剩余仍 5000', st.pool.remaining, 5000);
  eqNum('仅特殊时合计剩余 4000', st.pool.totalRemaining, 4000);

  ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    recurring: [{ active: true, amount: 1000 }, { active: false, amount: 5000 }],
    installmentTotal: () => 800
  });
  st = assertInvariant('固定+分期', ctx, '2026-12');
  eqNum('固定只算 active', st.pool.fixedDeduction, 1000);
  eqNum('可用池 = 5000−1000−800', st.pool.available, 3200);
  eqNum('剩余池', st.pool.remaining, 3200);
}

// ---------- 5b. 固定扣减 = max(周期, 当月[固定]流水) ----------
{
  // 周期未生成但已有 [固定] 流水：孤儿流水不能从预算身份里消失
  let ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    expenses: [{ '类型': '支出', '金额': 1500, '日期': '2026-12-01', '备注': '[固定] 房租' }]
  });
  let st = assertInvariant('孤儿[固定]流水', ctx, '2026-12');
  eqNum('固定 = max(0, 1500)', st.pool.fixedDeduction, 1500);
  eqNum('可用池 = 5000−1500', st.pool.available, 3500);
  eqNum('剩余池不把[固定]再记一遍', st.pool.remaining, 3500);

  // 周期 > 当月已生成流水：仍按周期承诺扣
  ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    recurring: [{ active: true, amount: 2000 }],
    expenses: [{ '类型': '支出', '金额': 800, '日期': '2026-12-01', '备注': '[固定] 网费' }]
  });
  st = assertInvariant('周期>流水', ctx, '2026-12');
  eqNum('固定 = max(2000, 800)', st.pool.fixedDeduction, 2000);

  // 一般已用不含 [固定]（避免与固定扣减双计）
  eqNum('一般记账不含[固定]', st.pool.expenseSpend, 0);
}

// ---------- 5c. 预算身份：固定+分期+一般已用+特批+合计剩余 = 一般预算 ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } },
    recurring: [{ active: true, amount: 1000 }],
    orderRows: () => [{ '单价': 400, '数量': 1, '状态': '已到', '日期': '2026-12-04' }],
    expenses: [
      { '类型': '支出', '金额': 200, '日期': '2026-12-03', '备注': '餐' },
      { '类型': '支出', '金额': 50, '日期': '2026-12-02', '备注': '[固定] 可选流水' }
    ],
    installmentTotal: () => 300,
    special: 230
  });
  const st = assertInvariant('完整身份', ctx, '2026-12');
  const p = st.pool;
  // 固定 = max(1000, 50) = 1000；[固定] 流水不进 expenseSpend
  eqNum('身份-固定', p.fixedDeduction, 1000);
  eqNum('身份-分期', p.installmentDeduction, 300);
  eqNum('身份-一般已用', p.generalUsed, 600); // 400 采 + 200 记
  eqNum('身份-特批', p.specialSpend, 230);
  eqNum('身份-总支出 = 直购400+分期300+记账200+特批230', p.totalSpend, 1130);
  const lhs = p.fixedDeduction + p.installmentDeduction + p.generalUsed + p.specialSpend + p.totalRemaining;
  eqNum('固定+分期+一般已用+特批+合计剩余 = 一般预算', lhs, 5000);
}

// ---------- 6. 超支：剩余池为负时周额度归零 ----------
{
  const ctx = makeCtx('2026-12-10T12:00:00+08:00', {
    budgets: { '2026-12': { total: 1000 } },
    expenses: [{ '类型': '支出', '金额': 2000, '日期': '2026-12-03' }]
  });
  const st = weekState(ctx, '2026-12');
  eqNum('超支剩余池', st.pool.remaining, -1000);
  ok('超支时当前+未来周剩余合计为 0', st.sumCurrentFuture === 0, String(st.sumCurrentFuture));
  ok('超支时当前+未来周额度均为 0', st.rows.slice(st.currentWeek).every(r => r.quota === 0));
}

// ---------- 7. 未设预算 ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    expenses: [{ '类型': '支出', '金额': 100, '日期': '2026-12-03' }]
  });
  const A = ctx.App.api;
  ok('未设预算周额度为 0', [0, 1, 2, 3].every(i => A.getDynamicWeekBudget('2026-12', i) === 0));
}

// ---------- 8. 历史月份按可用池均分（不计入当前剩余池） ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-11': { total: 5000 }, '2026-12': { total: 5000 } },
    expenses: [{ '类型': '支出', '金额': 1000, '日期': '2026-11-15' }]
  });
  const A = ctx.App.api;
  const q = [0, 1, 2, 3].map(i => A.getDynamicWeekBudget('2026-11', i));
  ok('历史月每周额度 = 可用池/4', q.every(v => near(v, 1250)), JSON.stringify(q));
}

// ---------- 9. 特殊净现金为负数（退款多于付款） ----------
{
  const ctx = makeCtx('2026-12-06T12:00:00+08:00', {
    budgets: { '2026-12': { total: 5000 } }, special: -200
  });
  const st = assertInvariant('特殊净现金为负', ctx, '2026-12');
  eqNum('退款后一般剩余仍 5000', st.pool.remaining, 5000);
  eqNum('退款后合计剩余 5200', st.pool.totalRemaining, 5200);
}

console.log('\n' + (failed === 0 ? 'PASS' : 'FAIL') + ': ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
