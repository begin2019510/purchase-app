// smoke-cashout-parts.mjs — v3.2.20 存下逐项拆解（收/记/采/特/存下）冒烟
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
await new Promise((r) => server.listen(8132, '127.0.0.1', r));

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

  // 审计口径夹具：收 24000 · 日常记账 12000 · 采购直购 10000 · 分期月供 1000 · 特批净现金 3600 → 总支出 26600 / 存下 -2600
  await page.route('**/api/expenses**', async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify([
          { id: 1, '类型': '收入', '分类': '工资', '金额': 24000, '日期': '2026-12-05T10:00', '备注': '12月工资' },
          { id: 2, '类型': '支出', '分类': '餐饮', '金额': 7000, '日期': '2026-12-06T12:00', '备注': '日常' },
          { id: 3, '类型': '支出', '分类': '交通', '金额': 5000, '日期': '2026-12-15T12:00', '备注': '日常2' },
        ]),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/items**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.route('**/api/budget**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ '2026-12': 30000 }) });
  });
  await page.route('**/api/special-budget/**', async (route) => {
    await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
  });
  await page.route('**/api/needs**', async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify([
        {
          id: 'n12', '名称': '12月大件', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-01 10:00',
          suppliers: [{ id: 'ps12', '谁': '京东', '平台': '京东', '报价': 10000, '打分': {} }],
          orders: [{ id: 'po12', supplierId: 'ps12', role: 'formal', '状态': '已到', '实付': 10000, '数量': 1, '日期': '2026-12-03 10:00', '分期期数': 1 }],
        },
        {
          id: 'n13', '名称': '分期手机', '分类': '数码', '状态': '已定点', '创建时间': '2026-11-01 10:00',
          suppliers: [{ id: 'ps13', '谁': '京东', '平台': '京东', '报价': 3000, '打分': {} }],
          orders: [{ id: 'po13', supplierId: 'ps13', role: 'formal', '状态': '已到', '实付': 3000, '数量': 1, '日期': '2026-11-02 10:00', '分期开始月': '2026-11', '分期期数': 3, '分期金额': 1000, '特殊预算': '' }],
        },
      ]),
    });
  });
  await page.route('**/api/auth**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, user: { id: 1, name: 'smoke' } }) });
  });

  await page.goto('http://127.0.0.1:8132/index.html', { waitUntil: 'load' });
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
    if (typeof App !== 'undefined' && App.api && typeof App.api.setSpecialNetCash === 'function') {
      App.api.setSpecialNetCash('2026-12', 3600);
    }
    _budgetCache = { '2026-12': 30000 };
    localStorage.setItem('purchase_budgets', JSON.stringify(_budgetCache));
  });
  await page.waitForTimeout(300);

  const r = await page.evaluate(() => {
    const out = {};
    out.version = typeof APP_VERSION !== 'undefined' ? APP_VERSION : null;
    out.parts = getMonthCashOutParts('2026-12');
    out.inc = getMonthIncome('2026-12');
    out.saved = getMonthSaved('2026-12');
    out.cashOut = getMonthCashOut('2026-12');
    out.novParts = getMonthCashOutParts('2026-11');
    out.novOut = getMonthCashOut('2026-11');
    out.novSaved = getMonthSaved('2026-11');
    out.sum = getSavingsSummary('2026-12');
    out.novRow = (out.sum.rows || []).find(x => x.month === '2026-11') || null;

    savingsMonth = '2026-12';
    renderSavings();
    const box = document.getElementById('savingsContent');
    out.html = box ? box.innerHTML : '';
    out.hasCard = out.html.includes('怎么算的');
    out.hasIncRow = out.html.includes('收入（按所属月）');
    out.hasExpRow = out.html.includes('日常记账');
    out.hasBuyRow = out.html.includes('采购实付');
    out.hasInstRow = out.html.includes('分期月供');
    out.hasSpRow = out.html.includes('特批净现金');
    out.hasEqNote = out.html.includes('记账页「本月支出」只是日常记账');
    out.hasSubLine = /记12000\s+采10000\s+分1000\s+特3600/.test(out.html.replace(/\s+/g, ' '));
    out.hasSavedMinus = out.html.includes('¥-2600') || out.html.includes('-¥2600');

    // stats 卡
    if (typeof renderStats === 'function') {
      try { renderStats(); } catch (e) { /* ignore */ }
      const sc = document.getElementById('statsContent');
      out.statsHtml = sc ? sc.innerHTML : '';
      out.statsCard = out.statsHtml.includes('本月怎么算的');
      out.statsEq = out.statsHtml.includes('记账 12000') || /记账\s*¥?12000/.test(out.statsHtml);
      out.statsInst = /分期[\s\S]{0,60}?1000/.test(out.statsHtml);
      out.statsCashOut = /data-cash-out="26600"/.test(out.statsHtml);
    }

    return out;
  });

  if (r.version === '3.4.6') pass('APP_VERSION 3.4.6', r.version); else fail('APP_VERSION 3.4.6', r.version);

  const p = r.parts || {};
  if (p.expense === 12000 && p.purchase === 10000 && p.installment === 1000 && p.special === 3600 && p.total === 26600) {
    pass('getMonthCashOutParts 拆解含分期月供', JSON.stringify(p));
  } else fail('getMonthCashOutParts', JSON.stringify(p));

  if (r.inc === 24000) pass('收入 24000', r.inc); else fail('收入', r.inc);
  if (r.cashOut === 26600) pass('现金流出 26600 含分期 1000', r.cashOut); else fail('cashOut', r.cashOut);
  if (r.saved === -2600) pass('存下 -2600 = 24000-12000-10000-1000-3600', r.saved); else fail('存下', r.saved);

  const np = r.novParts || {};
  if (np.installment === 1000 && np.total === 1000 && r.novOut === 1000 && r.novSaved === -1000) {
    pass('历史月 2026-11 分期月供 1000 计入总支出/存下', JSON.stringify({ parts: np, saved: r.novSaved }));
  } else fail('历史月分期', JSON.stringify({ parts: np, out: r.novOut, saved: r.novSaved }));
  if (r.novRow && r.novRow.out === 1000 && r.novRow.saved === -1000 && r.sum && r.sum.out === 27600) {
    pass('各月存下表/累计含 11 月分期', JSON.stringify({ row: r.novRow, sumOut: r.sum.out }));
  } else fail('各月存下表', JSON.stringify({ row: r.novRow, sum: r.sum && r.sum.out }));

  if (r.hasCard) pass('存下页「怎么算的」卡'); else fail('存下页卡', '');
  if (r.hasIncRow && r.hasExpRow && r.hasBuyRow && r.hasInstRow && r.hasSpRow) pass('五行拆解齐全（含分期月供）');
  else fail('五行拆解', JSON.stringify({ inc: r.hasIncRow, exp: r.hasExpRow, buy: r.hasBuyRow, inst: r.hasInstRow, sp: r.hasSpRow }));
  if (r.hasEqNote) pass('口径说明：记账页本月支出≠全部'); else fail('口径说明', '');
  if (r.hasSubLine) pass('月表支出子行 记/采/分/特'); else fail('月表子行', '');
  if (r.hasSavedMinus) pass('页面显示存下 -2600'); else fail('存下显示', '');

  if (r.statsCard) pass('统计页「本月怎么算的」'); else fail('统计页卡', '');
  if (r.statsEq) pass('统计页公式含记账 12000'); else fail('统计页公式', '');
  if (r.statsInst) pass('统计页公式含分期 1000'); else fail('统计页分期', '');
  if (r.statsCashOut) pass('统计页本月总支出 data-cash-out=26600'); else fail('统计页总支出', '');

  if (!pageErrors.length) pass('无 pageerror'); else fail('pageerror', pageErrors.join(' | '));
} finally {
  await browser.close();
  server.close();
}

const bad = results.filter((x) => !x.ok);
console.log('---');
console.log(bad.length === 0 ? `ALL PASS (${results.length})` : `FAIL ${bad.length}/${results.length}`);
process.exit(bad.length === 0 ? 0 : 1);
