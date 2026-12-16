// smoke-global-search.mjs — v3.2.28 普通搜索 / 全局搜索冒烟
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/root/.bun/install/cache/playwright@1.61.1@@registry.npmmirror.com@@@1');

const ROOT = '/root/purchase-app';
const results = [];
function pass(name, extra) { results.push({ ok: true, name }); console.log('PASS', name, extra || ''); }
function fail(name, extra) { results.push({ ok: false, name }); console.log('FAIL', name, extra || ''); }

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

const EXPENSES = [
  { id: 'e1', '类型': '支出', '分类': '餐饮', '金额': 35, '日期': '2026-10-12T12:30', '备注': '楼下牛肉面' },
  { id: 'e2', '类型': '支出', '分类': '交通', '金额': 12, '日期': '2026-10-20T08:00', '备注': '地铁充值' },
  { id: 'e3', '类型': '支出', '分类': '餐饮', '金额': 28, '日期': '2026-12-16T12:00', '备注': '今天午饭' },
  { id: 'e4', '类型': '支出', '分类': '餐饮', '金额': 35, '日期': '2026-06-10T12:00', '备注': '断点前牛肉面' },
  { id: 'e5', '类型': '收入', '分类': '工资', '金额': 8000, '日期': '2026-10-15T10:00', '备注': '十月工资' },
  { id: 'e6', '类型': '采购', '分类': '数码', '金额': 299, '日期': '2026-10-05T10:00', '备注': '[采购] 降噪耳机' },
];
const NEEDS = [
  {
    id: 'n1', '名称': '降噪耳机', '分类': '数码', '状态': '已完成', '创建时间': '2026-10-01 09:00',
    suppliers: [{ id: 's1', '谁': '京东', '平台': '京东', '报价': 299, '打分': {} }],
    orders: [{ id: 'o1', supplierId: 's1', role: 'formal', '状态': '已到', '实付': 299, '数量': 1, '日期': '2026-10-05 10:00', '分期期数': 1 }],
  },
  {
    id: 'n2', '名称': '机械键盘', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-01 09:00',
    suppliers: [{ id: 's2', '谁': '淘宝', '平台': '淘宝', '报价': 199, '打分': {} }],
    orders: [{ id: 'o2', supplierId: 's2', role: 'formal', '状态': '已下单', '实付': 199, '数量': 1, '日期': '2026-12-02 10:00', '分期期数': 1 }],
  },
];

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
    localStorage.setItem('auth_token', 'smoke');
    localStorage.setItem('auth_user', 'smoke');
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

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }
    const p = url.pathname;
    const method = req.method();
    if (p === '/api/auth') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, username: 'smoke', user: { id: 1, name: 'smoke' } }) });
      return;
    }
    if (p.startsWith('/api/expenses') && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(EXPENSES) });
      return;
    }
    if (p.startsWith('/api/expenses')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (p.startsWith('/api/needs') && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(NEEDS) });
      return;
    }
    if (p.startsWith('/api/needs')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (p.startsWith('/api/items') && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (p.startsWith('/api/special-budget')) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
      return;
    }
    if (p.startsWith('/api/budgets')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ '2026-07': 3000, '2026-10': 3000, '2026-12': 3000 }) });
      return;
    }
    const listEndpoints = ['/api/todos', '/api/projects', '/api/recurring', '/api/cats', '/api/expenses/cats'];
    if (listEndpoints.some((x) => p === x || p.startsWith(x))) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });

  await page.goto('http://127.0.0.1:8132/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(900);

  const r1 = await page.evaluate(async () => {
    const out = {};
    out.version = typeof APP_VERSION !== 'undefined' ? APP_VERSION : null;
    out.modeBtns = document.querySelectorAll('.search-mode-btn').length;
    out.scopeInit = searchScope;
    out.expensesLoaded = expenses.length;
    out.needsLoaded = needsList.length;

    // 普通搜索：当月（12 月）+ 周视图下输入也能出结果，且不改视图状态
    switchTab('expense');
    viewMonth = null;
    expenseViewMode = 'week';
    document.getElementById('expenseSearch').value = '今天午饭';
    render();
    out.normalThisMonthHit = document.getElementById('expenseContent').textContent.includes('今天午饭');
    out.normalKeepsWeekMode = expenseViewMode === 'week';
    out.normalNoViewToggleHidden = getComputedStyle(document.querySelector('#tab-expense .ex-view-toggle')).display !== 'none';

    // 普通搜索只搜当前月：12 月搜 10 月的牛肉面应无结果
    document.getElementById('expenseSearch').value = '牛肉面';
    render();
    out.normalOnlyThisMonth = !document.getElementById('expenseContent').textContent.includes('楼下牛肉面');
    document.getElementById('expenseSearch').value = '';
    render();

    // 切全局
    document.getElementById('expenseSearch').value = '牛肉面';
    setSearchScope('global');
    const gEl = document.getElementById('expenseContent');
    out.globalScope = searchScope;
    out.globalHit = gEl.textContent.includes('楼下牛肉面');
    out.globalHitDate = gEl.textContent.includes('2026-10-12');
    out.globalExcludesThisMonth = !gEl.textContent.includes('今天午饭');
    out.globalSyncedInputs = document.getElementById('searchInput').value === '牛肉面' && document.getElementById('expenseSearch').value === '牛肉面';
    out.globalHidesViewToggle = getComputedStyle(document.querySelector('#tab-expense .ex-view-toggle')).display === 'none';
    out.globalActiveBtns = Array.from(document.querySelectorAll('.search-mode-btn.active')).every(b => b.dataset.searchScope === 'global');

    // 断点前排除
    document.getElementById('expenseSearch').value = '断点前';
    render();
    out.preStartExcluded = document.querySelectorAll('#expenseContent .gs-row').length === 0;
    // 避免自动采购回写行重复：搜降噪耳机只出采购 1 条
    document.getElementById('expenseSearch').value = '降噪耳机';
    render();
    out.needDedupCount = document.querySelectorAll('#expenseContent .gs-row').length;
    out.needDedupText = document.getElementById('expenseContent').textContent.includes('采购 1') && document.getElementById('expenseContent').textContent.includes('记账 0');
    // 收入也可见
    document.getElementById('expenseSearch').value = '工资';
    render();
    const incRow = document.querySelector('#expenseContent .gs-row');
    out.incomeHit = !!incRow && incRow.textContent.includes('+¥8000.00') && !!incRow.querySelector('.gs-amt-in');
    // 金额精确匹配
    document.getElementById('expenseSearch').value = '35';
    render();
    out.amountHitRows = document.querySelectorAll('#expenseContent .gs-row').length;
    out.amountHitText = document.getElementById('expenseContent').textContent.includes('楼下牛肉面');

    // 全局关键词跨 tab 同步 + 采购 tab 也能搜到记账
    document.getElementById('expenseSearch').value = '地铁';
    onSearchInput(document.getElementById('expenseSearch'));
    switchTab('purchase');
    out.purchaseGlobalHasExpense = document.getElementById('list').textContent.includes('地铁充值');
    out.purchaseGlobalSynced = document.getElementById('searchInput').value === '地铁';

    // 采购 tab 普通搜索保持原行为
    setSearchScope('normal');
    document.getElementById('searchInput').value = '键盘';
    render();
    out.purchaseNormalHit = document.getElementById('list').textContent.includes('机械键盘');
    out.purchaseNormalNotGlobal = !document.getElementById('list').textContent.includes('地铁充值');
    // 从采购 tab 切全局：能同时搜记账
    document.getElementById('searchInput').value = '地铁';
    setSearchScope('global');
    out.purchaseGlobalBoth = document.getElementById('list').textContent.includes('地铁充值');

    return out;
  });

  const checks = [
    ['version 3.2.28', r1.version === '3.2.28'],
    ['两个 tab 各 2 个搜索模式按钮', r1.modeBtns === 4],
    ['初始为普通搜索', r1.scopeInit === 'normal'],
    ['数据加载完成', r1.expensesLoaded === 6 && r1.needsLoaded === 2],
    ['普通搜索：周视图下也能搜当月并出结果', r1.normalThisMonthHit && r1.normalKeepsWeekMode],
    ['普通搜索：不隐藏视图切换', r1.normalNoViewToggleHidden],
    ['普通搜索：只限当前月（12 月搜不到 10 月）', r1.normalOnlyThisMonth],
    ['全局搜索：命中 10 月记账并显示日期', r1.globalScope === 'global' && r1.globalHit && r1.globalHitDate && r1.globalExcludesThisMonth],
    ['全局搜索：两输入框关键词同步', r1.globalSyncedInputs],
    ['全局搜索：隐藏周/日/日历切换', r1.globalHidesViewToggle],
    ['全局搜索：两处模式按钮同步高亮', r1.globalActiveBtns],
    ['全局搜索：排除数据断点前记录', r1.preStartExcluded],
    ['全局搜索：采购去重（自动记账行不重复）', r1.needDedupCount === 1 && r1.needDedupText],
    ['全局搜索：收入记录可见 +¥', r1.incomeHit],
    ['全局搜索：金额精确匹配', r1.amountHitRows === 1 && r1.amountHitText],
    ['全局搜索：采购 tab 也能搜到记账', r1.purchaseGlobalHasExpense && r1.purchaseGlobalSynced],
    ['采购普通搜索：保持原范围', r1.purchaseNormalHit && r1.purchaseNormalNotGlobal],
    ['采购 tab 切全局：跨记账+采购', r1.purchaseGlobalBoth],
  ];
  for (const [name, ok] of checks) ok ? pass(name) : fail(name, JSON.stringify(r1));

  // 交互：点击全局结果
  const r2 = await page.evaluate(async () => {
    const out = {};
    switchTab('expense');
    document.getElementById('expenseSearch').value = '牛肉面';
    setSearchScope('global');
    const row = document.querySelector('#expenseContent [data-gs-expense-id="e1"]');
    out.rowFound = !!row;
    if (row) row.click();
    out.afterJumpScope = searchScope;
    out.afterJumpMonth = getViewMonth();
    out.afterJumpView = expenseViewMode;
    out.afterJumpHit = document.getElementById('expenseContent').textContent.includes('楼下牛肉面');
    out.afterJumpQueryKept = document.getElementById('expenseSearch').value === '牛肉面';

    // 采购结果点击开详情
    switchTab('purchase');
    document.getElementById('searchInput').value = '降噪耳机';
    setSearchScope('global');
    const nrow = document.querySelector('#list [data-gs-need-id="n1"]');
    out.needRowFound = !!nrow;
    if (nrow) nrow.click();
    const ov = document.getElementById('detailOverlay');
    out.detailOpen = !!ov && (ov.classList.contains('active') || ov.style.display !== 'none');
    out.detailText = !!ov && ov.textContent.includes('降噪耳机');
    return out;
  });

  const checks2 = [
    ['全局结果点击记账 → 跳到 2026-10 普通搜索日视图', r2.rowFound && r2.afterJumpScope === 'normal' && r2.afterJumpMonth === '2026-10' && r2.afterJumpView === 'day'],
    ['跳转后保留关键词并显示记录', r2.afterJumpHit && r2.afterJumpQueryKept],
    ['全局结果点击采购 → 打开需求详情', r2.needRowFound && r2.detailOpen && r2.detailText],
  ];
  for (const [name, ok] of checks2) ok ? pass(name) : fail(name, JSON.stringify(r2));

  if (pageErrors.length) fail('no page errors', pageErrors.slice(0, 3).join(' | '));
  else pass('no page errors');

  const failed = results.filter((x) => !x.ok);
  console.log('\nSUMMARY:', results.length - failed.length, '/', results.length, 'passed');
  if (failed.length) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
