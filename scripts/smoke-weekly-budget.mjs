// v3.2.10 周视图动态预算冒烟：真实 index.html + stub API，单实例 headless Chromium。
// 核对：顶部已用/剩余与剩余池同口径、当前+未来周剩余之和=总剩余、过去周为历史均分。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/root/.bun/install/cache/playwright@1.61.1@@registry.npmmirror.com@@@1');

const ROOT = '/root/purchase-app';
const MIME = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };

// 一般预算 5000；固定 1200；一般采购 400（12-04）；一般记账 200+200；特批 200
// => 可用池 3800，一般已用 800，一般剩余 3000；特批 200 单独标出（无合计剩余）。
// 12-06 当前周=第1周，四张卡按一般剩余平分各 750（特批不进周额度）。
const NEEDS = [{
  id: 'n1', '名称': '机械键盘', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-04 10:00',
  suppliers: [{ id: 's1', '谁': '京东自营', '平台': '京东', '报价': 400, '打分': {} }],
  orders: [{ id: 'o1', supplierId: 's1', role: 'formal', '状态': '已到', '实付': 400, '数量': 1, '日期': '2026-12-04 10:00' }],
  '定点供应商ID': 's1',
}];
const EXPENSES = [
  { id: 'e1', '类型': '支出', '金额': 200, '日期': '2026-12-03', '备注': '餐' },
  { id: 'e2', '类型': '支出', '金额': 200, '日期': '2026-12-28', '备注': '预记' },
];

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok', name); }
  else { fail++; console.error('  FAIL', name, detail === undefined ? '' : '→ ' + detail); }
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('no'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port;

const browser = await chromium.launch({
  headless: true,
  executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
await ctx.addInitScript(() => {
  try { localStorage.setItem('auth_token', 'smoke-token'); } catch (e) {}
});
const page = await ctx.newPage();
page.on('dialog', d => d.accept());
// 冻结北京时间 2026-12-06 12:00；resume 让应用内定时器正常走，但日期不再漂移。
await page.clock.install({ time: new Date('2026-12-06T12:00:00+08:00') });
await page.clock.resume();
await page.route('**/api/**', async route => {
  const req = route.request();
  const u = new URL(req.url());
  const send = (status, obj) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(obj) });
  if (u.pathname === '/api/auth') return send(200, { ok: true, username: 'smoke', token: 'smoke-token' });
  if (u.pathname === '/api/special-budget/whoami') return send(200, { ok: true, username: 'smoke', is_admin: false });
  if (u.pathname === '/api/special-budget/summary') return send(200, { ok: false });
  if (req.method() === 'GET') return send(200, []);
  return send(200, { ok: true });
});
await page.route('**/sw.js', route => route.fulfill({ status: 404, body: '' }));

async function ready() {
  await page.waitForFunction(() => typeof expenses !== 'undefined' && typeof renderExpenseWeek === 'function' && typeof getBudgetPool === 'function', null, { timeout: 10000 });
  await page.waitForTimeout(150);
}

async function injectAndRender() {
  for (let i = 0; i < 20; i++) {
    await page.evaluate(fx => {
      expenses = fx.expenses;
      needsList = fx.needs;
      _recurringData.items = [{ active: true, amount: 1200 }];
      setBudgets({ '2026-12': { total: 5000 } });
      App.api.setSpecialNetCash('2026-12', 200);
      expenseViewMode = 'week';
      renderExpenseWeek();
    }, { expenses: EXPENSES, needs: NEEDS });
    await page.waitForTimeout(200);
    const txt = await page.locator('#expenseContent').innerText().catch(() => '');
    if (txt.includes('剩余') && txt.includes('已用')) return txt;
  }
  throw new Error('注入夹具后未渲染周视图');
}

try {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await ready();

  // ---------- 1. 2026-12-06：一般/特批分列 + 四张周卡 ----------
  let txt = await injectAndRender();
  const top = await page.evaluate(() => {
    const el = document.querySelector('#expenseContent .ex-budget');
    return el ? el.innerText : '';
  });
  const topN = top.replace(/\s+/g, ' ');
  ok('顶部一般已用只含采+记', /一般已用 ¥800（采¥400 记¥400）/.test(topN), top);
  ok('顶部特批单独标出', /特批¥200/.test(topN), top);
  ok('顶部一般剩余 = 3000（不扣特批）', /一般剩余 ¥3000/.test(topN), top);
  ok('顶部无合计剩余（3.2.22 取消）', !/合计剩余/.test(topN), top);
  ok('顶部特批单独统计文案', /单独统计/.test(topN), top);
  ok('顶部显示当前+未来 4 周剩余合计 3000', /当前\+未来 4 周剩余合计 ¥3000/.test(topN), top);
  ok('顶部显示一般预算与固定+分期扣除', /一般预算 ¥5000/.test(top) && /扣除固定\+分期 ¥1200/.test(top), top);
  ok('过去周为历史均分提示', /过去周为历史均分/.test(top), top);
  ok('特批不进周额度提示', /特批不进周额度/.test(top), top);

  const cards = await page.evaluate(() => Array.from(document.querySelectorAll('#expenseContent .week-card')).map(el => el.innerText.replace(/\s+/g, ' ')));
  ok('渲染 4 张周卡', cards.length === 4, String(cards.length));
  ok('四张周卡剩余均为 ¥750（按一般剩余 3000）', cards.every(c => /剩余 ¥750/.test(c)), JSON.stringify(cards));
  ok('四张周卡标注动态额度', cards.every(c => /动态额度/.test(c)) && cards.every(c => !/周均额度/.test(c)), JSON.stringify(cards));
  ok('第 1 周支出 200、第 4 周支出 200', /第1周.*¥200/.test(cards[0]) && /第4周.*¥200/.test(cards[3]), JSON.stringify(cards));

  // ---------- 2. 推进到 2026-12-20：过去周历史均分，当前+未来仍等于剩余池 ----------
  await page.clock.setFixedTime(new Date('2026-12-20T12:00:00+08:00'));
  txt = await injectAndRender();
  const top2 = await page.evaluate(() => {
    const el = document.querySelector('#expenseContent .ex-budget');
    return el ? el.innerText.replace(/\s+/g, ' ') : '';
  });
  ok('12-20 顶部当前+未来 2 周剩余合计 3000', /当前\+未来 2 周剩余合计 ¥3000/.test(top2), top2);
  const cards2 = await page.evaluate(() => Array.from(document.querySelectorAll('#expenseContent .week-card')).map(el => el.innerText.replace(/\s+/g, ' ')));
  ok('第 1/2 周标注周均额度', /周均额度 ¥950/.test(cards2[0]) && /周均额度 ¥950/.test(cards2[1]), JSON.stringify(cards2));
  ok('第 1 周显示当时剩余 ¥750（已花 200）', /当时剩余 ¥750/.test(cards2[0]), cards2[0]);
  ok('第 2 周显示当时剩余 ¥950', /当时剩余 ¥950/.test(cards2[1]), cards2[1]);
  // 一般剩余 3000，当前=第3周(index2)→剩余2周：各 1500；第4周额度含预记 200 → 1700，剩余仍 1500
  ok('第 3/4 周按一般剩余动态额度', /动态额度 ¥1500/.test(cards2[2]) && /动态额度 ¥1700/.test(cards2[3]) && /剩余 ¥1500/.test(cards2[2]) && /剩余 ¥1500/.test(cards2[3]), JSON.stringify(cards2.slice(2)));
} finally {
  await browser.close();
  server.close();
}

console.log('\n' + (fail === 0 ? 'SMOKE PASS' : 'SMOKE FAIL') + ': ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail === 0 ? 0 : 1);
