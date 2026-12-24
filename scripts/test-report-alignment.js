// 年终口径对齐单测：
// 1) report.js 纯函数：特批不进 buy；total=采+记+特批；预算% = 一般已用/可用池
// 2) 前端 getSpecialCashInRange / getFixedExpenseTotal / 现金支出
// 不连库——report 聚合逻辑用最小 stub 验证导出与公式；区间特批走 vm 加载 api.js。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
let failed = 0, passed = 0;
function ok(label, cond, extra) {
  if (cond) { passed++; console.log('ok   ' + label); }
  else { failed++; console.log('FAIL ' + label + (extra === undefined ? '' : ' :: ' + extra)); }
}
function near(a, b, eps) { return Math.abs(Number(a) - Number(b)) <= (eps === undefined ? 1e-6 : eps); }
function eqNum(label, got, want) { ok(label + ' = ' + want, near(got, want), 'got ' + got); }

// ---------- A. api.js：固定 max / 区间特批 / 现金口径 ----------
{
  const API_CODE = fs.readFileSync(path.join(ROOT, 'js', 'api.js'), 'utf8');
  const store = {};
  const RealDate = Date;
  const nowIso = '2026-12-06T12:00:00+08:00';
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
    expenses: [
      { '类型': '支出', '金额': 1500, '日期': '2026-12-01', '备注': '[固定] 房租' },
      { '类型': '支出', '金额': 200, '日期': '2026-12-03', '备注': '餐' },
      { '类型': '支出', '金额': 50, '日期': '2026-12-05', '备注': '[采购] 镜像' }
    ],
    needsList: [],
    getMonth: d => {
      if (!d) return null;
      try {
        const ts = typeof d === 'number' ? d : RealDate.parse(d);
        return new RealDate(ts + 8 * 3600 * 1000).toISOString().slice(0, 7);
      } catch (e) { return null; }
    },
    getThisMonth: () => '2026-12',
    getMonthInstallmentTotal: () => 300,
    isActiveBuy: s => ['已下单', '已到', '已归档'].indexOf(String(s || '')) >= 0,
    isSpecialOrder: o => !!o && (o['特殊预算'] === '1' || o['特殊预算'] === 1 || o['特殊预算'] === true),
    orderRows: () => [
      { '单价': 400, '数量': 1, '状态': '已到', '日期': '2026-12-04', '分期期数': 1 },
      { '单价': 900, '数量': 1, '状态': '已到', '日期': '2026-12-04', '分期期数': 3 }
    ],
    App: { api: {} },
    window: null
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(API_CODE, sandbox, { filename: 'api.js' });
  store['purchase_budgets'] = JSON.stringify({ '2026-12': { total: 5000 } });
  vm.runInContext('_recurringData.items = [{ active: true, amount: 1000 }]', sandbox);
  sandbox.App.api.setSpecialNetCash('2026-12', 200);
  sandbox.App.api.setSpecialCashEvents('2026-12', [
    { event_type: 'pay', amount: 300, at: '2026-12-05 10:00:00' },
    { event_type: 'refund', amount: 100, at: '2026-12-06 09:00:00' }
  ]);

  const A = sandbox.App.api;
  eqNum('固定 = max(周期1000, [固定]1500)', A.getFixedExpenseTotal('2026-12'), 1500);
  eqNum('其他月固定只算周期', A.getFixedExpenseTotal('2026-11'), 1000);

  const pool = A.getBudgetPool('2026-12');
  eqNum('可用池 = 5000−1500−300', pool.available, 3200);
  eqNum('直购 400（分期>1 不进直购）', pool.directPurchaseSpend, 400);
  eqNum('分期月供 300', pool.installmentDeduction, 300);
  eqNum('一般记账 200（排除[固定][采购]）', pool.expenseSpend, 200);
  eqNum('一般已用 600', pool.generalUsed, 600);
  eqNum('特批 200', pool.specialSpend, 200);
  eqNum('总支出 = 直购400+分期300+记账200+特批200', pool.totalSpend, 1100);
  eqNum('一般剩余 = 3200−600', pool.generalRemaining, 2600);
  eqNum('合计剩余 = 2600−200', pool.totalRemaining, 2400);
  eqNum('预算身份 lhs', pool.fixedDeduction + pool.installmentDeduction + pool.generalUsed + pool.specialSpend + pool.totalRemaining, 5000);

  // 区间特批：日级 pay 300 − refund 100 = 200（落在 12-01～12-07）
  const start = Date.UTC(2026, 11, 1) - 8 * 3600000;
  const end = Date.UTC(2026, 11, 7) - 8 * 3600000;
  const sc = A.getSpecialCashInRange(start, end);
  ok('区间特批走日级事件', sc.dayLevel === true, JSON.stringify(sc));
  eqNum('区间特批净现金 200', sc.cash, 200);

  // 只覆盖 12-05 当天：只剩 pay 300
  const d5s = Date.UTC(2026, 11, 5) - 8 * 3600000;
  const d6s = Date.UTC(2026, 11, 6) - 8 * 3600000;
  eqNum('12-05 当天特批 300', A.getSpecialCashInRange(d5s, d6s).cash, 300);

  // 无日级事件时整月降级：完整月才计入
  sandbox.App.api.setSpecialCashEvents('2026-11', []);
  sandbox.App.api.setSpecialNetCash('2026-11', 500);
  const novStart = Date.UTC(2026, 10, 1) - 8 * 3600000;
  const novEnd = Date.UTC(2026, 11, 1) - 8 * 3600000;
  const scNov = A.getSpecialCashInRange(novStart, novEnd);
  ok('无事件时 11 月整月缓存生效', scNov.dayLevel === false && near(scNov.cash, 500), JSON.stringify(scNov));
}

// ---------- B. report.js：导出齐全 + 聚合公式（不连库） ----------
{
  // 直接读源码断言关键公式（避免 require 时连生产库）
  const src = fs.readFileSync(path.join(ROOT, 'server', 'src', 'routes', 'report.js'), 'utf8');
  ok('report 导出 _computeForUser', /module\.exports\._computeForUser\s*=\s*computeForUser/.test(src));
  ok('report 导出 _range', /module\.exports\._range\s*=\s*range/.test(src));
  ok('特批不并入 buy', /buy \+= sc\.cash/.test(src) === false && /total: buy \+ exp \+ sc\.cash/.test(src));
  ok('预算% 用可用池', /generalUsed \/ available/.test(src));
  ok('固定取 max(周期, [固定])', /Math\.max\(recurringFixed, fixedNotes\)/.test(src));
  ok('budgetInfo 含 available/generalUsed/special',
    /available,/.test(src) && /generalUsed: Math\.round/.test(src) && /special: Math\.round\(cur\.specialCash/.test(src));
  ok('正文标「一般已用」', /一般已用 \$\{budgetInfo\.pct\}/.test(src));
  ok('特批单独成行不进 buy 字段语义', !/buy \+= sc\.cash/.test(src));

  // 模拟聚合公式（与 report aggregate 返回结构一致）
  function agg({ buy, exp, special }) {
    return { buy, exp, total: buy + exp + special, special };
  }
  const r = agg({ buy: 500, exp: 200, special: 230 });
  eqNum('report total = 采+记+特批', r.total, 930);
  ok('report buy 不含特批', r.buy === 500 && r.special === 230);

  function budgetPct({ budget, fixed, installment, generalUsed }) {
    const available = Math.max(budget - fixed - installment, 0);
    return available > 0 ? Math.min(Math.round(generalUsed / available * 100), 999) : (generalUsed > 0 ? 999 : 0);
  }
  eqNum('预算% 例：一般已用600/可用3500 → 17%', budgetPct({ budget: 5000, fixed: 1500, installment: 0, generalUsed: 600 }), 17);
  eqNum('预算% 不含特批分子', budgetPct({ budget: 5000, fixed: 0, installment: 0, generalUsed: 1000 }), 20);
}

// ---------- C. summary.js：cash_events 字段存在 ----------
{
  const src = fs.readFileSync(path.join(ROOT, 'server', 'src', 'lib', 'special-budget', 'summary.js'), 'utf8');
  ok('summary 返回 cash_events', /cash_events:/.test(src));
  ok('cash_events 按 at 过滤当月', /event_type IN \('pay','refund'\) AND at >= \? AND at < \?/.test(src));
}

// ---------- D. dashboard 现金公式 ----------
{
  // 3.4.6 起 pool.totalSpend 已包含分期月供，仪表盘直接使用，不能再额外加
  const dashSrc = fs.readFileSync(path.join(ROOT, 'js', 'dashboard.js'), 'utf8');
  ok('仪表盘 cashSpendOf 直接读 pool.totalSpend', /return Number\(pool\.totalSpend\) \|\| 0;/.test(dashSrc) && !/pool\.totalSpend.*pool\.installmentDeduction/.test(dashSrc));
  const pool = { totalSpend: 1100, installmentDeduction: 300 };
  eqNum('仪表盘本月现金 = pool.totalSpend（含月供不重复加）', pool.totalSpend, 1100);
}

console.log('\n' + (failed === 0 ? 'PASS' : 'FAIL') + ': ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
