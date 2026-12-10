// smoke-savings.mjs — v3.2.17 独立存下页冒烟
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
await new Promise((r) => server.listen(8128, '127.0.0.1', r));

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

  await page.route('**/api/expenses**', async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify([
          { id: 1, '类型': '收入', '分类': '工资', '金额': 10000, '日期': '2026-12-05T10:00', '备注': '12月工资' },
          { id: 2, '类型': '支出', '分类': '餐饮', '金额': 200, '日期': '2026-12-06T12:00', '备注': '午饭' },
          { id: 3, '类型': '支出', '分类': '交通', '金额': 100, '日期': '2026-11-06T12:00', '备注': '11月支出' },
          { id: 4, '类型': '收入', '分类': '工资', '金额': 9000, '日期': '2026-07-10T10:00', '备注': '7月工资' },
          { id: 5, '类型': '收入', '分类': '工资', '金额': 5000, '日期': '2026-08-10T10:00', '备注': '[归属:2026-07] 7月工资8月到账' },
        ]),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/budget**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ '2026-12': 3000, '2026-11': 3000, '2026-07': 3000 }) });
  });
  await page.route('**/api/special-budget/**', async (route) => {
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
  });

  await page.goto('http://127.0.0.1:8128/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(900);
  await page.evaluate(async () => {
    const r = await expenseApi('GET');
    if (Array.isArray(r)) expenses = r;
  });
  await page.waitForTimeout(200);

  const basics = await page.evaluate(() => ({
    version: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null,
    hasSavings: typeof renderSavings === 'function' && typeof openIncomeModal === 'function',
    hasHelpers: typeof getSavingsSummary === 'function' && typeof getMonthIncome === 'function',
    savingsStart: typeof SAVINGS_START !== 'undefined' ? SAVINGS_START : null,
    hasTab: !!document.getElementById('tab-savings'),
    hasNav: !!document.querySelector('.nav-item[data-tab="savings"]'),
    hasModal: !!document.getElementById('incomeOverlay'),
    eTypeTag: (document.getElementById('eType') || {}).tagName || null,
  }));
  if (basics.version === '3.2.18') pass('APP_VERSION 3.2.18', basics.version); else fail('APP_VERSION 3.2.18', JSON.stringify(basics));
  if (basics.hasSavings && basics.hasHelpers) pass('savings APIs'); else fail('savings APIs', JSON.stringify(basics));
  if (basics.savingsStart === '2026-07') pass('SAVINGS_START 2026-07'); else fail('SAVINGS_START', basics.savingsStart);
  if (basics.hasTab && basics.hasNav && basics.hasModal) pass('savings tab/nav/modal'); else fail('savings tab/nav/modal', JSON.stringify(basics));
  if (basics.eTypeTag === 'INPUT') pass('eType hidden input (记账无收入)'); else fail('eType hidden input', basics.eTypeTag);

  // switch to savings
  await page.evaluate(() => { switchTab('savings'); });
  await page.waitForTimeout(400);
  let st = await page.evaluate(() => {
    const text = document.getElementById('savingsContent')?.innerText || '';
    const tabDisp = document.getElementById('tab-savings')?.style.display;
    const expDisp = document.getElementById('tab-expense')?.style.display;
    return {
      tabDisp, expDisp,
      hasNavActive: document.querySelector('.nav-item[data-tab="savings"]')?.classList.contains('active'),
      hasMonth: text.includes('2026-12') || text.includes('12月'),
      hasCum: text.includes('累计'),
      hasJul: text.includes('2026-07'),
      hasIncomeList: text.includes('工资') || text.includes('收入明细'),
      hasRows: text.includes('存下'),
      fabVisible: document.getElementById('fabBtn')?.style.display !== 'none',
    };
  });
  if (st.tabDisp === '' && st.expDisp === 'none') pass('savings panel shown, expense hidden', JSON.stringify(st));
  else fail('savings panel shown', JSON.stringify(st));
  if (st.hasNavActive) pass('nav savings active'); else fail('nav savings active', JSON.stringify(st));
  if (st.hasCum && st.hasJul && st.hasRows) pass('summary + monthly rows', JSON.stringify(st));
  else fail('summary + monthly rows', JSON.stringify(st));
  if (st.hasIncomeList) pass('income detail list'); else fail('income detail list', JSON.stringify(st));
  if (st.fabVisible) pass('FAB visible on savings'); else fail('FAB visible', JSON.stringify(st));

  // math
  const sav = await page.evaluate(() => ({
    decIn: getMonthIncome('2026-12'),
    decSaved: getMonthSaved('2026-12'),
    julIn: getMonthIncome('2026-07'),
    sum: getSavingsSummary('2026-12'),
  }));
  if (sav.decIn === 10000) pass('Dec income 10000', sav.decIn); else fail('Dec income', sav.decIn);
  if (sav.julIn === 14000) pass('July income 14000', sav.julIn); else fail('July income', sav.julIn);
  if (sav.sum.months === 6) pass('months Jul-Dec=6', sav.sum.months); else fail('months', sav.sum.months);
  if (sav.sum.income === 24000) pass('cumulative income 24000 (incl period Jul 5000)', sav.sum.income); else fail('cum income', sav.sum.income);

  // 归属月：8/10 到账但 [归属:2026-07] → 计入 7 月，不进 8 月
  const per = await page.evaluate(() => {
    const e5 = (expenses || []).find(x => x.id === 5);
    return {
      period: incomePeriod(e5),
      julIn: getMonthIncome('2026-07'),
      augIn: getMonthIncome('2026-08'),
      sumJul: getSavingsSummary('2026-07').income,
      noteTag: encodeIncomeNote('2026-07', '2026-08-10', '7月工资'),
      noteSame: encodeIncomeNote('2026-08', '2026-08-10', '8月工资'),
      strip: stripIncomePeriod('[归属:2026-07] 7月工资8月到账'),
    };
  });
  if (per.period === '2026-07') pass('incomePeriod reads [归属:2026-07]', per.period);
  else fail('incomePeriod', JSON.stringify(per));
  if (per.julIn === 14000) pass('July income includes Aug-arrival 5000', per.julIn);
  else fail('July income with period', per.julIn);
  if (per.augIn === 0) pass('Aug income excludes period-tagged 5000', per.augIn);
  else fail('Aug income', per.augIn);
  if (per.noteTag === '[归属:2026-07] 7月工资') pass('encode cross-month note', per.noteTag);
  else fail('encode cross-month', per.noteTag);
  if (per.noteSame === '8月工资') pass('encode same-month drops tag', per.noteSame);
  else fail('encode same-month', per.noteSame);
  if (per.strip === '7月工资8月到账') pass('strip period for display', per.strip);
  else fail('strip', per.strip);

  // 归属月字段存在
  await page.evaluate(() => { switchTab('savings'); openIncomeModal(); });
  await page.waitForTimeout(150);
  st = await page.evaluate(() => {
    const el = document.getElementById('inPeriod');
    return { type: el && el.type, val: el && el.value };
  });
  if (st.type === 'month') pass('inPeriod type=month', JSON.stringify(st));
  else fail('inPeriod', JSON.stringify(st));
  await page.evaluate(() => closeIncomeModal());

  // open income modal — date is type=date day precision
  await page.evaluate(() => openIncomeModal());
  await page.waitForTimeout(200);
  st = await page.evaluate(() => {
    const d = document.getElementById('inDate');
    const ov = document.getElementById('incomeOverlay');
    return {
      open: ov?.classList.contains('active'),
      dateType: d?.type,
      dateVal: d?.value,
      catOpts: Array.from(document.getElementById('inCategory').options).map(o => o.value),
      hasAmount: !!document.getElementById('inAmount'),
    };
  });
  if (st.open && st.dateType === 'date') pass('income modal + date input type=date', JSON.stringify(st));
  else fail('income modal date', JSON.stringify(st));
  if (st.catOpts.includes('工资') && st.catOpts.includes('兼职')) pass('income categories', JSON.stringify(st.catOpts));
  else fail('income categories', JSON.stringify(st.catOpts));
  if (/^\d{4}-\d{2}-\d{2}$/.test(st.dateVal || '')) pass('default date day-only'); else fail('default date', st.dateVal);

  await page.evaluate(() => closeIncomeModal());

  // 记账 must NOT show income / savings cards
  await page.evaluate(() => {
    switchTab('expense');
    if (typeof switchExpenseView === 'function') switchExpenseView('day');
    expenseTypeFilter = 'all';
    render();
  });
  await page.waitForTimeout(300);
  st = await page.evaluate(() => {
    const chips = document.getElementById('expenseChips')?.innerText || '';
    const text = document.getElementById('expenseContent')?.innerText || '';
    const eType = document.getElementById('eType');
    return {
      noIncomeChip: !chips.includes('收入'),
      noSavingsCard: !text.includes('本月存下') && !text.includes('累计存下'),
      noIncomeEntry: !text.includes('午饭') ? true : !text.includes('工资') || !text.includes('10000') || !text.includes('+¥'),
      hasExpense: text.includes('午饭') || text.includes('餐饮'),
      noIncomeBadge: !text.includes('收入'),
      eTypeHidden: !eType || eType.tagName === 'INPUT',
    };
  });
  if (st.noIncomeChip) pass('expense chips no 收入'); else fail('expense chips', JSON.stringify(st));
  if (st.noSavingsCard) pass('expense no savings card'); else fail('expense no savings card', JSON.stringify(st));
  if (st.hasExpense) pass('expense still lists 支出'); else fail('expense lists 支出', JSON.stringify(st));
  if (st.noIncomeBadge && st.eTypeHidden) pass('no income badge / eType hidden', JSON.stringify(st));
  else fail('income residue in expense', JSON.stringify(st));

  // stats still has savings helpers section (read-only)
  await page.evaluate(() => { currentTab = 'stats'; renderStats(); });
  await page.waitForTimeout(400);
  st = await page.evaluate(() => {
    const text = document.getElementById('tab-stats')?.innerText || '';
    return { hasSav: text.includes('存下'), hasJul: text.includes('2026-07') };
  });
  if (st.hasSav && st.hasJul) pass('stats savings section kept'); else fail('stats savings', JSON.stringify(st));

  // version leftovers
  const htmlSrc = await page.content();
  if (!htmlSrc.includes('?v=3.2.17') || htmlSrc.includes('?v=3.2.16')) pass('no leftover ?v=3.2.16'); else fail('no leftover ?v=3.2.16');
  if (htmlSrc.includes('3.2.18')) pass('html has 3.2.18'); else fail('html has 3.2.18');

  if (!pageErrors.length) pass('no pageerror');
  else fail('no pageerror', pageErrors.join(' | '));
} finally {
  await browser.close();
  server.close();
}

const bad = results.filter((r) => !r.ok);
console.log('---');
console.log(bad.length === 0 ? 'ALL OK' : 'FAILED ' + bad.length + '/' + results.length);
process.exit(bad.length === 0 ? 0 : 1);
