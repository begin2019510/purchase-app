// smoke-income.mjs — v3.2.16 收入/存下冒烟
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
await new Promise((r) => server.listen(8127, '127.0.0.1', r));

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

  // stub expenses API with income + expense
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

  await page.goto('http://127.0.0.1:8127/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(900);
  // 未登录时初始加载不会拉 expenses；手动灌入夹具
  await page.evaluate(async () => {
    const r = await expenseApi('GET');
    if (Array.isArray(r)) expenses = r;
  });
  await page.waitForTimeout(200);

  // basics
  const basics = await page.evaluate(() => ({
    version: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null,
    hasIncomeHelpers: typeof getMonthIncome === 'function' && typeof getSavingsSummary === 'function',
    hasTypeChange: typeof onExpenseTypeChange === 'function',
    savingsStart: typeof SAVINGS_START !== 'undefined' ? SAVINGS_START : null,
  }));
  if (basics.version === '3.2.16') pass('APP_VERSION 3.2.16', basics.version); else fail('APP_VERSION 3.2.16', JSON.stringify(basics));
  if (basics.hasIncomeHelpers) pass('savings helpers'); else fail('savings helpers', JSON.stringify(basics));
  if (basics.savingsStart === '2026-07') pass('SAVINGS_START 2026-07'); else fail('SAVINGS_START 2026-07', basics.savingsStart);

  // eType select visible
  await page.evaluate(() => { if (typeof openExpenseModal === 'function') openExpenseModal(); });
  await page.waitForTimeout(200);
  let st = await page.evaluate(() => {
    const el = document.getElementById('eType');
    return {
      tag: el ? el.tagName : null,
      hidden: el ? el.type === 'hidden' : null,
      val: el ? el.value : null,
      opts: el ? Array.from(el.options).map(o => o.value) : [],
      catOpts: Array.from(document.getElementById('eCategory').options).map(o => o.value),
    };
  });
  if (st.tag === 'SELECT' && st.opts.includes('收入') && st.opts.includes('支出')) pass('eType is select with 收入', JSON.stringify(st));
  else fail('eType is select with 收入', JSON.stringify(st));
  if (st.catOpts.includes('餐饮') && !st.catOpts.includes('工资')) pass('default expense cats'); else fail('default expense cats', JSON.stringify(st.catOpts));

  // switch to income
  await page.evaluate(() => {
    document.getElementById('eType').value = '收入';
    onExpenseTypeChange();
  });
  await page.waitForTimeout(100);
  st = await page.evaluate(() => ({
    catOpts: Array.from(document.getElementById('eCategory').options).map(o => o.value),
    catVal: document.getElementById('eCategory').value,
  }));
  if (st.catOpts.includes('工资') && st.catOpts.includes('兼职') && !st.catOpts.includes('餐饮')) pass('income cats on type=收入', JSON.stringify(st));
  else fail('income cats on type=收入', JSON.stringify(st));

  await page.evaluate(() => closeExpenseModal());

  // default week view savings card
  await page.evaluate(() => {
    if (typeof switchTab === 'function') switchTab('expense');
    if (typeof switchExpenseView === 'function') switchExpenseView('week');
    expenseTypeFilter = 'all';
    render();
  });
  await page.waitForTimeout(250);
  st = await page.evaluate(() => {
    const text = document.getElementById('expenseContent')?.innerText || '';
    return { hasSav: text.includes('本月存下'), hasCum: text.includes('累计存下'), hasJul: text.includes('2026-07') };
  });
  if (st.hasSav && st.hasCum) pass('week view savings card', JSON.stringify(st));
  else fail('week view savings card', JSON.stringify(st));

  // savings math
  const sav = await page.evaluate(() => {
    const dec = getMonthIncome('2026-12');
    const out = getMonthCashOut('2026-12');
    const saved = getMonthSaved('2026-12');
    const sum = getSavingsSummary('2026-12');
    return { dec, out, saved, sum, july: getMonthIncome('2026-07') };
  });
  // income 10000, expense 200 → cash out at least 200 (pool may add purchase 0)
  if (sav.dec === 10000) pass('Dec income 10000', sav.dec); else fail('Dec income 10000', sav.dec);
  if (sav.july === 9000) pass('July income 9000', sav.july); else fail('July income 9000', sav.july);
  if (sav.saved === sav.dec - sav.out && Math.abs(sav.saved - (10000 - sav.out)) < 0.001) pass('Dec saved = in - out', JSON.stringify(sav));
  else fail('Dec saved = in - out', JSON.stringify(sav));
  if (sav.sum.months === 6) pass('summary months Jul-Dec = 6', sav.sum.months); else fail('summary months Jul-Dec = 6', sav.sum.months);
  // cumulative income = 9000 + 10000 = 19000 (Nov has only expense)
  if (sav.sum.income === 19000) pass('cumulative income 19000', sav.sum.income); else fail('cumulative income 19000', sav.sum.income);

  // filter chip + list（日视图才有筛选 chips）
  await page.evaluate(() => {
    if (typeof switchTab === 'function') switchTab('expense');
    else currentTab = 'expense';
    if (typeof switchExpenseView === 'function') switchExpenseView('day');
    expenseTypeFilter = '收入';
    if (typeof render === 'function') render();
  });
  await page.waitForTimeout(300);
  st = await page.evaluate(() => {
    const chips = document.getElementById('expenseChips')?.innerHTML || '';
    const html = document.getElementById('expenseContent')?.innerHTML || '';
    const text = document.getElementById('expenseContent')?.innerText || '';
    const chipsText = document.getElementById('expenseChips')?.innerText || '';
    return {
      hasIncomeChip: chipsText.includes('收入') || chips.includes('收入'),
      hasIncomeEntry: text.includes('工资') || text.includes('10000') || text.includes('10,000') || text.includes('+¥10000') || text.includes('+¥10,000'),
      hasSavings: text.includes('本月存下') || text.includes('累计存下'),
      noExpenseLunch: !text.includes('午饭'),
      chipsLen: chips.length,
      contentLen: html.length,
    };
  });
  if (st.hasIncomeChip) pass('income filter chip'); else fail('income filter chip', JSON.stringify(st));
  if (st.hasIncomeEntry) pass('income entry listed'); else fail('income entry listed', JSON.stringify(st));
  if (st.hasSavings) pass('savings card visible'); else fail('savings card visible', JSON.stringify(st));
  if (st.noExpenseLunch) pass('filter excludes expenses'); else fail('filter excludes expenses', JSON.stringify(st));

  // all filter shows savings with both
  await page.evaluate(() => { expenseTypeFilter = 'all'; render(); });
  await page.waitForTimeout(200);

  // stats savings section
  await page.evaluate(() => {
    if (typeof currentTab !== 'undefined') currentTab = 'stats';
    if (typeof renderStats === 'function') renderStats();
  });
  await page.waitForTimeout(400);
  st = await page.evaluate(() => {
    const text = document.getElementById('tab-stats')?.innerText || '';
    return {
      hasSavSection: text.includes('存下'),
      hasCum: text.includes('累计存下') || text.includes('累计'),
      hasJul: text.includes('2026-07'),
      hasMonthRow: text.includes('2026-12') && text.includes('2026-07'),
    };
  });
  if (st.hasSavSection) pass('stats savings section'); else fail('stats savings section', JSON.stringify(st));
  if (st.hasMonthRow) pass('stats monthly rows Jul-Dec'); else fail('stats monthly rows Jul-Dec', JSON.stringify(st));

  // version leftovers
  const htmlSrc = await page.content();
  if (!htmlSrc.includes('?v=3.2.15')) pass('no leftover ?v=3.2.15'); else fail('no leftover ?v=3.2.15');
  if (htmlSrc.includes('3.2.16')) pass('html has 3.2.16'); else fail('html has 3.2.16');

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
