// smoke-data-start.mjs — v3.2.19 全局数据断点 2026-07 冒烟
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/root/.bun/install/cache/playwright@1.61.1@@registry.npmmirror.com@@@1');

const ROOT = '/root/purchase-app';
const results = [];
function pass(name, extra) { results.push({ ok: true, name, extra }); console.log('PASS', name, extra || ''); }
function fail(name, extra) { results.push({ ok: false, name, extra }); console.log('FAIL', name, extra || ''); }

const server = http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('nf'); return;
  }
  const ext = path.extname(file);
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(8131, '127.0.0.1', r));

const browser = await chromium.launch({
  headless: true,
  executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        register: async () => ({ update: async () => {}, unregister: async () => true, addEventListener: () => {}, removeEventListener: () => {} }),
        getRegistrations: async () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });
    Location.prototype.replace = function () {};
    Location.prototype.assign = function () {};
  });

  // 断点前 6 月 + 断点后 7/12 月夹具
  await page.route('**/api/expenses**', async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify([
          { id: 1, '类型': '支出', '分类': '餐饮', '金额': 500, '日期': '2026-06-10T12:00', '备注': '6月断点前' },
          { id: 2, '类型': '支出', '分类': '餐饮', '金额': 200, '日期': '2026-07-10T12:00', '备注': '7月断点后' },
          { id: 3, '类型': '支出', '分类': '交通', '金额': 100, '日期': '2026-12-06T12:00', '备注': '12月' },
          { id: 4, '类型': '收入', '分类': '工资', '金额': 9000, '日期': '2026-07-10T10:00', '备注': '7月工资' },
        ]),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/items**', async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([
        { id: 'i1', '状态': '已到', '商品名称': '6月相机', '分类': '数码', '平台': '京东', '单价': 800, '数量': 1, '日期': '2026-06-05', '分期期数': 1 },
        { id: 'i2', '状态': '已到', '商品名称': '7月耳机', '分类': '数码', '平台': '京东', '单价': 300, '数量': 1, '日期': '2026-07-05', '分期期数': 1 },
      ]),
    });
  });
  await page.route('**/api/budget**', async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ '2026-06': 3000, '2026-07': 3000, '2026-12': 3000 }),
    });
  });
  await page.route('**/api/special-budget/**', async (route) => {
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
  });
  // orderRows 走 needsList：6 月 + 7 月各一单直购
  await page.route('**/api/needs**', async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([
        {
          id: 'n6', '名称': '6月相机', '分类': '数码', '状态': '已定点', '创建时间': '2026-06-01 10:00',
          suppliers: [{ id: 'ps6', '谁': '京东', '平台': '京东', '报价': 800, '打分': {} }],
          orders: [{ id: 'po6', supplierId: 'ps6', role: 'formal', '状态': '已到', '实付': 800, '数量': 1, '日期': '2026-06-05 10:00', '分期期数': 1 }],
        },
        {
          id: 'n7', '名称': '7月耳机', '分类': '数码', '状态': '已定点', '创建时间': '2026-07-01 10:00',
          suppliers: [{ id: 'ps7', '谁': '京东', '平台': '京东', '报价': 300, '打分': {} }],
          orders: [{ id: 'po7', supplierId: 'ps7', role: 'formal', '状态': '已到', '实付': 300, '数量': 1, '日期': '2026-07-05 10:00', '分期期数': 1 }],
        },
      ]),
    });
  });
  await page.route('**/api/auth**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, user: { id: 1, name: 'smoke' } }) });
  });

  await page.goto('http://127.0.0.1:8131/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(800);
  await page.evaluate(async () => {
    try {
      const r = await expenseApi('GET');
      if (Array.isArray(r)) expenses = r;
    } catch (e) { /* ignore */ }
    try {
      const nd = await needsApi('GET', '/needs');
      if (Array.isArray(nd)) needsList = nd;
    } catch (e) { /* ignore */ }
    try {
      const it = await api('GET');
      if (Array.isArray(it)) items = it;
    } catch (e) { /* ignore */ }
  });
  await page.waitForTimeout(400);

  const r = await page.evaluate(() => {
    const out = {};
    out.version = typeof APP_VERSION !== 'undefined' ? APP_VERSION : null;
    out.dataStart = typeof DATA_START !== 'undefined' ? DATA_START : null;
    out.savingsStart = typeof SAVINGS_START !== 'undefined' ? SAVINGS_START : null;

    // 断点前预算池 / 采购 / 周支出 = 0
    const poolJun = getBudgetPool('2026-06');
    out.poolJunExpense = poolJun.expenseSpend;
    out.poolJunBuy = poolJun.directPurchaseSpend;
    out.poolJunTotal = poolJun.totalSpend;
    const poolJul = getBudgetPool('2026-07');
    out.poolJulExpense = poolJul.expenseSpend;
    out.poolJulBuy = poolJul.directPurchaseSpend;

    out.buyJun = getDirectPurchaseSpend('2026-06');
    out.buyJul = getDirectPurchaseSpend('2026-07');
    out.weekJun = getWeekSpending('2026-06', 1);
    out.purchaseMonthJun = getMonthPurchaseTotal('2026-06');
    out.purchaseMonthJul = getMonthPurchaseTotal('2026-07');
    out.installmentJun = getMonthInstallmentTotal('2026-06');

    // 区间小结：从 1 月起 → 钳到 7 月
    const sum = computeRangeSummary('2026-01-01', '2026-12-31');
    out.rangeFrom = sum && sum.from;
    out.rangeBuy = sum && sum.buySum;
    out.rangeExp = sum && sum.expSum;
    // 6 月直购 800 不应进；7 月 300 + 12 月记账 100+200 应进
    out.rangeRows = sum && sum.rows.map(x => x.name);

    // pivot 全部 bounds
    const b = App.pivot._rangeBounds({ range: '全部' });
    out.boundsStartDay = b.start ? new Date(b.start + 8 * 3600000).toISOString().slice(0, 10) : null;
    const bYear = App.pivot._rangeBounds({ range: '今年' });
    out.boundsYearStartDay = bYear.start ? new Date(bYear.start + 8 * 3600000).toISOString().slice(0, 10) : null;
    const bCustom = App.pivot._rangeBounds({ range: '自定义', from: '2026-01-01', to: '2026-12-31' });
    out.boundsCustomStartDay = bCustom.start ? new Date(bCustom.start + 8 * 3600000).toISOString().slice(0, 10) : null;

    // 月份导航：从 7 月再往前应被拦
    viewMonth = '2026-07';
    shiftViewMonth(-1);
    out.afterBackFromJuly = getViewMonth();
    viewMonth = '2026-06';
    out.sanitizeJune = getViewMonth();

    // 区间小结 open 路径的钳制逻辑（直接调 compute）
    const sum2 = computeRangeSummary('2026-03-01', '2026-08-15');
    out.range2From = sum2 && sum2.from;

    // 存下摘要仍从 7 月
    const sav = getSavingsSummary('2026-12');
    out.savMonths = sav.months;
    out.savIncome = sav.income;

    // 仪表盘 filterRange 排除 6 月
    if (typeof App !== 'undefined' && App.dashboard && typeof App.dashboard.filterRange === 'function') {
      out.dashFilter = 'has-api';
    }

    return out;
  });

  if (r.version === '3.2.23') pass('APP_VERSION 3.2.23', r.version); else fail('APP_VERSION 3.2.23', r.version);
  if (r.dataStart === '2026-07') pass('DATA_START 2026-07', r.dataStart); else fail('DATA_START', r.dataStart);
  if (r.savingsStart === '2026-07') pass('SAVINGS_START 2026-07', r.savingsStart); else fail('SAVINGS_START', r.savingsStart);

  if (r.poolJunExpense === 0 && r.poolJunBuy === 0 && r.poolJunTotal === 0) pass('getBudgetPool(6月)=0', JSON.stringify(r.poolJun));
  else fail('getBudgetPool(6月)=0', JSON.stringify(r.poolJun));

  if (r.poolJulExpense === 200 && r.poolJulBuy === 300) pass('getBudgetPool(7月) counts post-cutover', `exp=${r.poolJulExpense} buy=${r.poolJulBuy}`);
  else fail('getBudgetPool(7月)', JSON.stringify(r.poolJul));

  if (r.buyJun === 0) pass('getDirectPurchaseSpend(6月)=0', r.buyJun); else fail('buyJun', r.buyJun);
  if (r.buyJul === 300) pass('getDirectPurchaseSpend(7月)=300', r.buyJul); else fail('buyJul', r.buyJul);
  if (r.weekJun === 0) pass('getWeekSpending(6月)=0', r.weekJun); else fail('weekJun', r.weekJun);
  if (r.purchaseMonthJun === 0) pass('getMonthPurchaseTotal(6月)=0', r.purchaseMonthJun); else fail('purchaseMonthJun', r.purchaseMonthJun);
  if (r.purchaseMonthJul === 300) pass('getMonthPurchaseTotal(7月)=300', r.purchaseMonthJul); else fail('purchaseMonthJul', r.purchaseMonthJul);
  if (r.installmentJun === 0) pass('getMonthInstallmentTotal(6月)=0', r.installmentJun); else fail('installmentJun', r.installmentJun);

  if (r.rangeFrom === '2026-07-01') pass('range summary clamps from to 2026-07-01', r.rangeFrom); else fail('rangeFrom', r.rangeFrom);
  // 6月直购 800 不进；7月直购 300 + 记账 200 + 12月记账 100 = buy 300 exp 300
  if (r.rangeBuy === 300 && r.rangeExp === 300) pass('range excludes pre-July', `buy=${r.rangeBuy} exp=${r.rangeExp}`);
  else fail('range excludes pre-July', JSON.stringify({ buy: r.rangeBuy, exp: r.rangeExp, rows: r.rangeRows }));
  if (r.range2From === '2026-07-01') pass('range2 clamps from', r.range2From); else fail('range2From', r.range2From);

  if (r.boundsStartDay === '2026-07-01') pass('pivot 全部 starts 2026-07-01', r.boundsStartDay); else fail('bounds全部', r.boundsStartDay);
  if (r.boundsYearStartDay === '2026-07-01') pass('pivot 今年 clamps to 2026-07-01', r.boundsYearStartDay); else fail('bounds今年', r.boundsYearStartDay);
  if (r.boundsCustomStartDay === '2026-07-01') pass('pivot 自定义 clamps from', r.boundsCustomStartDay); else fail('bounds自定义', r.boundsCustomStartDay);

  if (r.afterBackFromJuly === '2026-07') pass('shiftViewMonth blocked before July', r.afterBackFromJuly); else fail('afterBackFromJuly', r.afterBackFromJuly);
  if (r.sanitizeJune === getThisMonthSafe(r)) pass('getViewMonth sanitizes pre-July viewMonth', r.sanitizeJune); else fail('sanitizeJune', r.sanitizeJune);

  if (r.savMonths === 6) pass('savings summary months from July (6 months to Dec)', r.savMonths); else fail('savMonths', r.savMonths);
  if (r.savIncome === 9000) pass('savings income only post-July (9000)', r.savIncome); else fail('savIncome', r.savIncome);

  // index / sw / help version strings
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  if (html.includes('3.2.23') && !html.includes('?v=3.2.22')) pass('index 3.2.23 no ?v=3.2.22'); else fail('index versions', `23=${html.includes('3.2.23')} v22=${html.includes('?v=3.2.22')}`);
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  if (sw.includes('purchase-cache-v217')) pass('sw cache v217'); else fail('sw cache', sw.match(/purchase-cache-v\d+/)?.[0]);
  const help = fs.readFileSync(path.join(ROOT, 'help.html'), 'utf8');
  if (help.includes('changelog-ver">v3.2.23') && help.includes('changelog-ver">v3.2.22')) pass('help changelog 3.2.23+3.2.22');
  else fail('help changelog');

  if (pageErrors.length === 0) pass('no pageerror');
  else fail('no pageerror', pageErrors.join(' | '));
} catch (e) {
  fail('exception', String(e));
} finally {
  await browser.close();
  server.close();
}

function getThisMonthSafe(r) {
  // mirror app: current month from system
  const d = new Date(Date.now() + 8 * 3600000);
  return d.toISOString().slice(0, 7);
}

const bad = results.filter((x) => !x.ok);
console.log('---');
console.log(bad.length ? `SMOKE FAIL ${bad.length}/${results.length}` : `SMOKE OK ${results.length}/${results.length}`);
process.exit(bad.length ? 1 : 0);
