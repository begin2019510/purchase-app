// smoke-budget-split.mjs — 统计页一般剩余不扣特批（口径防回归）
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
await new Promise((r) => server.listen(8133, '127.0.0.1', r));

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
    localStorage.removeItem('purchase_budgets');
    localStorage.removeItem('auth_token');
  });

  // 夹具：预算 30000；一般直购 5000 + 分期 800 + 记 8000；特批 3600 → 可用 29200 / 一般剩余 16200 / 总支出 17400
  await page.route('**/api/expenses**', async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify([
          { id: 1, '类型': '收入', '分类': '工资', '金额': 30000, '日期': '2026-12-05T10:00', '备注': '12月工资' },
          { id: 2, '类型': '支出', '分类': '餐饮', '金额': 8000, '日期': '2026-12-06T12:00', '备注': '日常' },
        ]),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/items**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.route('**/api/budgets**', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data: { '2026-12': 30000 } }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/special-budget/**', async (route) => {
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
  });
  await page.route('**/api/needs**', async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([
        {
          id: 'n12', '名称': '一般大件', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-01 10:00',
          suppliers: [{ id: 'ps12', '谁': '京东', '平台': '京东', '报价': 5000, '打分': {} }],
          orders: [{ id: 'po12', supplierId: 'ps12', role: 'formal', '状态': '已到', '实付': 5000, '数量': 1, '日期': '2026-12-03 10:00', '分期期数': 0, '特殊预算': '' }],
        },
        {
          id: 'n13', '名称': '特殊大件', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-02 10:00',
          suppliers: [{ id: 'ps13', '谁': '京东', '平台': '京东', '报价': 3600, '打分': {} }],
          orders: [{ id: 'po13', supplierId: 'ps13', role: 'formal', '状态': '已到', '实付': 3600, '数量': 1, '日期': '2026-12-04 10:00', '分期期数': 0, '特殊预算': '1' }],
        },
        {
          id: 'n14', '名称': '一般分期', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-01 11:00',
          suppliers: [{ id: 'ps14', '谁': '京东', '平台': '京东', '报价': 2400, '打分': {} }],
          orders: [{ id: 'po14', supplierId: 'ps14', role: 'formal', '状态': '已到', '实付': 2400, '数量': 1, '日期': '2026-12-02 10:00', '分期开始月': '2026-12', '分期期数': 3, '分期金额': 800, '特殊预算': '' }],
        },
      ]),
    });
  });
  await page.route('**/api/auth**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, user: { id: 1, 'name': 'smoke' } }) });
  });

  await page.goto('http://127.0.0.1:8133/index.html', { waitUntil: 'load' });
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
    if (typeof setBudgets === 'function') setBudgets({ '2026-12': 30000 });
    if (typeof App !== 'undefined' && App.api && typeof App.api.setSpecialNetCash === 'function') {
      App.api.setSpecialNetCash('2026-12', 3600);
    }
  });
  await page.waitForTimeout(300);

  const r = await page.evaluate(() => {
    const out = {};
    out.version = typeof APP_VERSION !== 'undefined' ? APP_VERSION : null;
    const pool = getBudgetPool('2026-12');
    out.pool = {
      totalBudget: pool.totalBudget,
      available: pool.available,
      fixed: pool.fixedDeduction,
      installment: pool.installmentDeduction,
      purchase: pool.directPurchaseSpend,
      expense: pool.expenseSpend,
      special: pool.specialSpend,
      generalUsed: pool.generalUsed,
      generalRemaining: pool.generalRemaining,
      totalRemaining: pool.totalRemaining,
      totalSpend: pool.totalSpend,
      remaining: pool.remaining,
    };
    out.checks = (typeof App !== 'undefined' && App.audit && typeof App.audit.poolChecks === 'function') ? App.audit.poolChecks('2026-12') : null;
    // 恒等式（与绝对数无关，防回归）
    out.idUsed = pool.generalUsed === pool.directPurchaseSpend + pool.expenseSpend;
    out.idGenRem = pool.generalRemaining === pool.available - pool.generalUsed;
    out.idTotRem = pool.totalRemaining === pool.generalRemaining - pool.specialSpend;
    out.idNoSpecialInGen = pool.specialSpend > 0 && pool.generalRemaining === pool.available - pool.generalUsed
      && pool.generalRemaining !== pool.available - pool.generalUsed - pool.specialSpend;
    out.idRemAlias = pool.remaining === pool.generalRemaining;
    out.idBuyNoSpecial = pool.directPurchaseSpend === 5000;
    out.idTotalSpend = pool.totalSpend === pool.generalUsed + pool.installmentDeduction + pool.specialSpend;

    if (typeof renderStats === 'function') {
      try { renderStats(); } catch (e) { out.renderErr = String(e); }
      const sc = document.getElementById('statsContent');
      out.statsHtml = sc ? sc.innerHTML : '';
      out.hasGenCard = out.statsHtml.includes('一般剩余');
      out.hasTotCard = out.statsHtml.includes('合计剩余'); // 3.2.22 应为 false
      out.hasSpecCard = out.statsHtml.includes('特批净现金') || out.statsHtml.includes('特殊特批');
      out.hasFormula = out.statsHtml.includes('不扣特批');
      out.hasGroupSep = out.statsHtml.includes('border-top:1px dashed');
      out.hasNotOccupy = out.statsHtml.includes('不占一般剩余');
      out.hasCashOut = out.statsHtml.includes('本月总支出') && out.statsHtml.includes('data-cash-out=');
      out.statsInst = /分期[\s\S]{0,80}?800/.test(out.statsHtml);
      const mCash = out.statsHtml.match(/data-cash-out="(-?\d+)"/);
      out.cashOutAmt = mCash ? Number(mCash[1]) : null;
      const mGen = out.statsHtml.match(/一般剩余<\/div><div[^>]*>¥(-?\d+)/) || out.statsHtml.match(/一般剩余[\s\S]{0,160}?¥(-?\d+)/);
      const mTot = out.statsHtml.match(/合计剩余<\/div><div[^>]*>¥(-?\d+)/) || out.statsHtml.match(/合计剩余[\s\S]{0,160}?¥(-?\d+)/);
      out.genCardAmt = mGen ? Number(mGen[1]) : null;
      out.totCardAmt = mTot ? Number(mTot[1]) : null;
      out.barRight = (out.statsHtml.match(/¥(\d+)\s*\/\s*¥(\d+)/) || []).slice(1).join('/');
      // 特批卡不得排在一般剩余之前（只看预算瀑布区，忽略页面上方 AI 口径说明等文本）
      const iWf = out.statsHtml.indexOf('budget-waterfall');
      const wfHtml = iWf >= 0 ? out.statsHtml.slice(iWf) : out.statsHtml;
      const iGen = wfHtml.indexOf('一般剩余');
      const iSpec = wfHtml.indexOf('特批净现金') >= 0 ? wfHtml.indexOf('特批净现金') : wfHtml.indexOf('特殊特批');
      out.specAfterGen = iSpec < 0 || iGen >= 0 && iSpec > iGen;
    }
    return out;
  });

  if (r.version === '3.4.6') pass('APP_VERSION 3.4.6', r.version); else fail('APP_VERSION 3.4.6', r.version);

  const p = r.pool || {};
  if (p.totalBudget === 30000 && p.available === 29200 && p.fixed === 0 && p.installment === 800) {
    pass('夹具预算可用池 29200（扣分期 800）', JSON.stringify({ t: p.totalBudget, a: p.available, f: p.fixed, i: p.installment }));
  } else fail('夹具预算', JSON.stringify(p));

  if (p.purchase === 5000 && p.expense === 8000 && p.special === 3600) {
    pass('入池 直购5000 记8000 特3600', JSON.stringify({ purchase: p.purchase, expense: p.expense, special: p.special }));
  } else fail('入池', JSON.stringify(p));

  if (p.generalUsed === 13000) pass('generalUsed=13000 不含特批', p.generalUsed); else fail('generalUsed', p.generalUsed);
  if (p.generalRemaining === 16200) pass('generalRemaining=16200=29200-13000 不扣特批', p.generalRemaining); else fail('generalRemaining', p.generalRemaining);
  if (p.totalRemaining === 12600) pass('totalRemaining=12600=16200-3600', p.totalRemaining); else fail('totalRemaining', p.totalRemaining);
  if (p.totalSpend === 17400) pass('totalSpend=17400=13000+800+3600', p.totalSpend); else fail('totalSpend', p.totalSpend);
  if (p.remaining === 16200) pass('remaining alias=一般剩余', p.remaining); else fail('remaining', p.remaining);

  if (r.idUsed && r.idGenRem && r.idTotRem && r.idRemAlias) pass('恒等式 采+记 / 可用−已用 / 一般−特批');
  else fail('恒等式', JSON.stringify({ used: r.idUsed, gen: r.idGenRem, tot: r.idTotRem, alias: r.idRemAlias }));
  if (r.idTotalSpend) pass('总支出恒等式 = 直购+分期+记账+特批'); else fail('总支出恒等式', JSON.stringify(p));
  if (r.idNoSpecialInGen) pass('一般剩余公式不含 special'); else fail('一般剩余公式', JSON.stringify(p));
  if (r.idBuyNoSpecial) pass('特殊单不进 directPurchaseSpend'); else fail('特殊单进了一般采购', p.purchase);

  if (r.checks && r.checks.allPass && r.checks.rows.length === 4) pass('审计池检查 4 项全过（含总支出恒等式）');
  else fail('审计池检查', JSON.stringify(r.checks && { allPass: r.checks.allPass, rows: r.checks.rows }));
  const totalRow = r.checks && r.checks.rows.find(x => String(x.name).indexOf('总支出') === 0);
  if (totalRow && totalRow.actual === 17400 && totalRow.expect === 17400) pass('审计总支出行 actual=expect=17400', JSON.stringify(totalRow));
  else fail('审计总支出行', JSON.stringify(totalRow));

  if (r.hasGenCard && r.hasSpecCard && !r.hasTotCard) pass('统计页：有一般剩余+特批、无合计剩余');
  else fail('统计页卡', JSON.stringify({ gen: r.hasGenCard, tot: r.hasTotCard, sp: r.hasSpecCard }));
  if (r.hasCashOut && r.cashOutAmt === 17400) pass('本月总支出=17400=5000+800+8000+3600', r.cashOutAmt);
  else fail('本月总支出', JSON.stringify({ has: r.hasCashOut, amt: r.cashOutAmt }));
  if (r.statsInst) pass('统计页总支出拆分含分期 800'); else fail('统计页分期拆分', '');
  if (r.hasFormula) pass('公式注释「不扣特批」'); else fail('公式注释', '');
  if (r.hasGroupSep) pass('特批虚线分组'); else fail('分组分隔', '');
  if (r.hasNotOccupy) pass('特批标注「不占一般剩余」'); else fail('特批标注', '');
  if (r.specAfterGen) pass('特批卡排在一般剩余之后'); else fail('特批卡顺序', '');

  if (r.genCardAmt === 16200) pass('页面一般剩余卡=16200', r.genCardAmt); else fail('页面一般剩余卡', r.genCardAmt);
  if (r.totCardAmt == null) pass('页面无合计剩余卡'); else fail('页面仍有合计剩余卡', r.totCardAmt);
  if (r.barRight === '13000/29200') pass('进度条 13000/29200 不含特批', r.barRight); else fail('进度条', r.barRight);

  if (!pageErrors.length) pass('无 pageerror'); else fail('pageerror', pageErrors.join(' | '));
  if (r.renderErr) fail('renderStats', r.renderErr);
} finally {
  await browser.close();
  server.close();
}

const bad = results.filter((x) => !x.ok);
console.log('---');
console.log(bad.length === 0 ? `ALL PASS (${results.length})` : `FAIL ${bad.length}/${results.length}`);
process.exit(bad.length === 0 ? 0 : 1);
