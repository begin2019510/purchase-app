// v3.2.10 虚拟商品文件夹冒烟（版本断言随 APP_VERSION）：真实 index.html + stub API，单实例 headless Chromium。
// 覆盖：文件夹位置/折叠、月度审计、服务商筛选、点行进详情、搜索自动展开、localStorage、XSS、窄屏与桌面溢出。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/root/.bun/install/cache/playwright@1.61.1@@registry.npmmirror.com@@@1');

const ROOT = '/root/purchase-app';
const MIME = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };

const FIXTURE = [
  // 实体采购：应保留在卡片区
  { id: 'p1', '名称': '机械键盘', '分类': '数码', '状态': '已定点', '创建时间': '2026-12-01 10:00',
    suppliers: [{ id: 'ps1', '谁': '京东自营', '平台': '京东', '报价': 300, '打分': {} }],
    orders: [{ id: 'po1', supplierId: 'ps1', role: 'formal', '状态': '已到', '实付': 300, '数量': 1, '日期': '2026-12-01 10:00' }],
    '定点供应商ID': 'ps1' },
  { id: 'p2', '名称': '洗衣液', '分类': '生活用品', '状态': '对比中', '创建时间': '2026-11-15 10:00',
    suppliers: [{ id: 'ps2', '谁': '某某超市', '平台': '淘宝', '报价': 39, '打分': {} }], orders: [] },
  // 虚拟采购：全部收进文件夹
  { id: 'v1', '名称': 'DeepSeek API 充值', '分类': 'API', '状态': '已定点', '创建时间': '2026-12-02 09:00', '虚拟': '1',
    suppliers: [{ id: 'vs1', '谁': 'DeepSeek 官方', '平台': 'DeepSeek', '报价': 10, '打分': {} }],
    orders: [{ id: 'vo1', supplierId: 'vs1', role: 'formal', '状态': '已到', '实付': 10, '数量': 1, '日期': '2026-12-02 09:00' }],
    '定点供应商ID': 'vs1' },
  { id: 'v2', '名称': 'MiMo 充值', '分类': '其他', '状态': '已定点', '创建时间': '2026-12-01 08:00', '虚拟': '1',
    suppliers: [{ id: 'vs2', '谁': '小米 MiMo', '平台': 'MiMo', '报价': 4, '打分': {} }],
    orders: [{ id: 'vo2', supplierId: 'vs2', role: 'formal', '状态': '已到', '实付': 4, '数量': 1, '日期': '2026-12-01 08:00' }],
    '定点供应商ID': 'vs2' },
  { id: 'v3', '名称': '阿里云服务器', '分类': '云服务', '状态': '已定点', '创建时间': '2026-11-20 10:00',
    suppliers: [{ id: 'vs3', '谁': '阿里云', '平台': '阿里云', '报价': 20, '打分': {} }],
    orders: [{ id: 'vo3', supplierId: 'vs3', role: 'formal', '状态': '已下单', '实付': 20, '数量': 1, '日期': '2026-11-20 10:00' }],
    '定点供应商ID': 'vs3' },
  { id: 'v4', '名称': '夸克网盘会员', '分类': '会员', '状态': '已完成', '创建时间': '2026-11-10 10:00',
    suppliers: [{ id: 'vs4', '谁': '夸克网盘旗舰店', '平台': '京东', '报价': 25.9, '打分': {} }],
    orders: [{ id: 'vo4', supplierId: 'vs4', role: 'formal', '状态': '已归档', '实付': 25.9, '数量': 1, '日期': '2026-11-10 10:00' }],
    '定点供应商ID': 'vs4' },
  { id: 'v5', '名称': '阿里云特殊单', '分类': '云服务', '状态': '已定点', '创建时间': '2026-11-05 10:00',
    suppliers: [{ id: 'vs5', '谁': '阿里云', '平台': '阿里云', '报价': 100, '打分': {} }],
    orders: [{ id: 'vo5', supplierId: 'vs5', role: 'formal', '状态': '已到', '实付': 100, '数量': 1, '日期': '2026-11-05 10:00', '特殊预算': '1' }],
    '定点供应商ID': 'vs5' },
  { id: 'v6', '名称': 'DeepSeek 退款单', '分类': 'API', '状态': '已定点', '创建时间': '2026-10-15 10:00',
    suppliers: [{ id: 'vs6', '谁': 'DeepSeek', '平台': 'DeepSeek', '报价': 99, '打分': {} }],
    orders: [{ id: 'vo6', supplierId: 'vs6', role: 'formal', '状态': '已退', '实付': 99, '数量': 1, '日期': '2026-10-15 10:00' }],
    '定点供应商ID': 'vs6' },
  { id: 'v7', '名称': '待充值 API', '分类': 'API', '状态': '对比中', '创建时间': '2026-10-01 10:00', suppliers: [], orders: [] },
];

const XSS_FIXTURE = [{
  id: 'x1', '名称': '<img src=x onerror="window.__xss=1">DeepSeek API', '分类': 'API', '状态': '已定点',
  '创建时间': '2026-12-04 10:00', '虚拟': '1',
  suppliers: [{ id: 'xs1', '谁': 'DeepSeek', '平台': 'DeepSeek', '报价': 1, '打分': {} }],
  orders: [{ id: 'xo1', supplierId: 'xs1', role: 'formal', '状态': '已到', '实付': 1, '数量': 1, '日期': '2026-12-04 10:00' }],
  '定点供应商ID': 'xs1',
}];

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
// 不注册 Service Worker，避免缓存干扰本地静态资源
await page.route('**/sw.js', route => route.fulfill({ status: 404, body: '' }));

async function ready() {
  await page.waitForFunction(() => typeof needsList !== 'undefined' && typeof render === 'function' && typeof toggleVirtualFolder === 'function', null, { timeout: 10000 });
  await page.waitForTimeout(150);
}
async function inject(fx) {
  // 启动阶段的 loadAll 可能晚于 ready() 返回，注入后若被空数据覆盖则重试
  for (let i = 0; i < 20; i++) {
    await page.evaluate(f => { needsList = f; currentVirtualVendor = '全部'; virtualAutoMatchCount = 0; render(); }, fx);
    await page.waitForTimeout(250);
    if (await page.locator('.vg-folder').count()) return;
  }
  throw new Error('注入夹具后未渲染出 .vg-folder');
}

try {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await ready();
  await inject(FIXTURE);

  // ---------- 1. 结构：文件夹在首位，虚拟/实体分流 ----------
  let s = await page.evaluate(() => {
    const list = document.getElementById('list');
    return {
      first: list.firstElementChild ? list.firstElementChild.className : '',
      folders: document.querySelectorAll('.vg-folder').length,
      cards: document.querySelectorAll('#list .purchase-card').length,
      cardText: Array.from(document.querySelectorAll('#list .purchase-card')).map(x => x.textContent).join('|'),
      headText: document.querySelector('.vg-folder-title').textContent,
      meta: document.querySelector('.vg-folder-meta').textContent,
      hidden: document.getElementById('vgFolderBody').hidden,
      expanded: document.querySelector('.vg-folder-head').getAttribute('aria-expanded'),
      rows: document.querySelectorAll('.vg-row').length,
      months: Array.from(document.querySelectorAll('.vg-month-head')).map(x => x.textContent),
      audit: document.querySelector('.vg-audit').textContent,
      specialTags: document.querySelectorAll('.vg-tag-special').length,
      zeroAmounts: document.querySelectorAll('.vg-cell-amount.zero').length,
      rowOnclick: document.querySelector('.vg-row[data-need-id="v1"]').getAttribute('onclick'),
      v1Amount: document.querySelector('.vg-row[data-need-id="v1"] .vg-cell-amount').textContent,
      v5Tags: document.querySelector('.vg-row[data-need-id="v5"] .vg-cell-name').textContent,
      v6Tags: document.querySelector('.vg-row[data-need-id="v6"] .vg-cell-name').textContent,
      v7Tags: document.querySelector('.vg-row[data-need-id="v7"] .vg-cell-name').textContent,
    };
  });
  ok('文件夹是 #list 第一个元素', /vg-folder/.test(s.first), s.first);
  ok('只有一个虚拟文件夹', s.folders === 1, String(s.folders));
  ok('实体卡片保留 2 张', s.cards === 2, String(s.cards));
  ok('虚拟需求不出现在实体卡片', !s.cardText.includes('DeepSeek') && !s.cardText.includes('MiMo') && !s.cardText.includes('阿里云'), s.cardText);
  ok('标题为虚拟商品', s.headText === '虚拟商品', s.headText);
  ok('头部笔数/合计/未计入', s.meta.includes('4 笔') && s.meta.includes('¥59.90') && s.meta.includes('3 未计入'), s.meta);
  ok('默认折叠', s.hidden === true && s.expanded === 'false', JSON.stringify([s.hidden, s.expanded]));
  ok('明细 7 行（6 子单 + 1 合成）', s.rows === 7, String(s.rows));
  ok('按月分组 3 个月', s.months.length === 3 && s.months[0].includes('2026年12月') && s.months[1].includes('2026年11月') && s.months[2].includes('2026年10月'), JSON.stringify(s.months));
  ok('12 月审计 2 笔 ¥14.00 及服务商拆分', s.audit.includes('2026年12月') && s.audit.includes('2 笔') && s.audit.includes('¥14.00') && s.audit.includes('DeepSeek ¥10.00') && s.audit.includes('MiMo ¥4.00'), s.audit);
  ok('11 月审计 2 笔 ¥45.90 及服务商拆分', s.audit.includes('2026年11月') && s.audit.includes('¥45.90') && s.audit.includes('夸克 ¥25.90') && s.audit.includes('阿里云 ¥20.00'), s.audit);
  ok('仅未计入的 10 月仍保留', s.audit.includes('2026年10月') && s.audit.includes('无入账'), s.audit);
  ok('特殊预算标签', s.specialTags === 1 && s.v5Tags.includes('特殊预算'), s.v5Tags);
  ok('退款行标未计入且 ¥0.00', s.v6Tags.includes('未计入'), s.v6Tags);
  ok('无子单需求标未入账', s.v7Tags.includes('未入账'), s.v7Tags);
  ok('未计入行金额弱化', s.zeroAmounts === 3, String(s.zeroAmounts));
  ok('行只传 needId 给详情', s.rowOnclick === 'openDetailModal(this.dataset.needId)', s.rowOnclick);
  ok('行金额显示 ¥10.00', s.v1Amount.trim() === '¥10.00', s.v1Amount);

  // ---------- 2. 展开 / 收起 + localStorage ----------
  await page.click('.vg-folder-head');
  s = await page.evaluate(() => ({
    hidden: document.getElementById('vgFolderBody').hidden,
    expanded: document.querySelector('.vg-folder-head').getAttribute('aria-expanded'),
    stored: localStorage.getItem('purchase_virtual_open'),
  }));
  ok('点击展开并写 localStorage', s.hidden === false && s.expanded === 'true' && s.stored === '1', JSON.stringify(s));

  // ---------- 3. 点明细行打开正确需求详情 ----------
  await page.locator('.vg-row[data-need-id="v1"]').click();
  s = await page.evaluate(() => ({
    active: document.getElementById('detailOverlay').classList.contains('active'),
    text: document.getElementById('detailContent').textContent,
  }));
  ok('点行打开 v1 详情', s.active && s.text.includes('DeepSeek API 充值'), JSON.stringify({ active: s.active, text: s.text.slice(0, 80) }));
  await page.evaluate(() => closeDetailModal());

  // ---------- 4. 服务商筛选 ----------
  await page.locator('.vg-vendor-chips .vg-vendor-chip').filter({ hasText: 'DeepSeek' }).click();
  s = await page.evaluate(() => ({
    note: (document.querySelector('.vg-filter-note') || {}).textContent || '',
    meta: document.querySelector('.vg-folder-meta').textContent,
    rows: Array.from(document.querySelectorAll('.vg-row')).map(r => r.dataset.needId),
    auditRows: document.querySelectorAll('.vg-audit-row').length,
    audit: document.querySelector('.vg-audit').textContent,
    focusChip: !!(document.activeElement && document.activeElement.classList.contains('vg-vendor-chip')),
  }));
  ok('筛选提示正确', s.note.includes('筛选：DeepSeek') && s.note.includes('1 笔') && s.note.includes('¥10.00'), s.note);
  ok('筛选只影响明细与审计，头部总合计不变', s.meta.includes('¥59.90') && s.rows.length === 2 && s.rows.includes('v1') && s.rows.includes('v6'), JSON.stringify({ meta: s.meta, rows: s.rows }));
  ok('筛选后审计仅保留相关月份', s.auditRows === 2 && s.audit.includes('¥10.00') && !s.audit.includes('MiMo ¥4.00'), s.audit);
  ok('筛选后焦点回到当前 chip', s.focusChip === true);
  await page.locator('.vg-vendor-chips .vg-vendor-chip').first().click();
  s = await page.evaluate(() => document.querySelectorAll('.vg-row').length);
  ok('切回全部恢复 7 行', s === 7, String(s));

  // ---------- 5. 搜索命中虚拟条目自动展开，且不显示空状态 ----------
  await page.evaluate(() => { if (!document.getElementById('vgFolderBody').hidden) toggleVirtualFolder(); });
  await page.fill('#searchInput', 'DeepSeek');
  await page.waitForFunction(() => document.querySelector('.vg-folder-head').getAttribute('aria-expanded') === 'true', null, { timeout: 3000 });
  s = await page.evaluate(() => ({
    hidden: document.getElementById('vgFolderBody').hidden,
    cards: document.querySelectorAll('#list .purchase-card').length,
    empty: document.querySelectorAll('#list .empty').length,
    rows: Array.from(document.querySelectorAll('.vg-row')).map(r => r.dataset.needId),
  }));
  ok('搜索命中虚拟条目自动展开', s.hidden === false, JSON.stringify(s));
  ok('仅虚拟结果不显示空状态/实体卡片', s.empty === 0 && s.cards === 0, JSON.stringify(s));
  ok('搜索命中只保留虚拟明细', s.rows.includes('v1') && s.rows.includes('v6') && s.rows.length === 2, JSON.stringify(s.rows));
  await page.fill('#searchInput', '');
  await page.waitForTimeout(100);

  // ---------- 6. 折叠状态持久化（重载后仍生效） ----------
  // 搜索自动展开不写偏好，这里先收起再展开，确保偏好落盘为展开
  await page.evaluate(() => {
    if (!document.getElementById('vgFolderBody').hidden) toggleVirtualFolder();
    toggleVirtualFolder();
  });
  const storedBefore = await page.evaluate(() => localStorage.getItem('purchase_virtual_open'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await inject(FIXTURE);
  s = await page.evaluate(() => ({
    hidden: document.getElementById('vgFolderBody').hidden,
    expanded: document.querySelector('.vg-folder-head').getAttribute('aria-expanded'),
  }));
  ok('展开状态重载后保留', storedBefore === '1' && s.hidden === false && s.expanded === 'true', JSON.stringify({ storedBefore, s }));
  await page.click('.vg-folder-head');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  await inject(FIXTURE);
  s = await page.evaluate(() => ({
    hidden: document.getElementById('vgFolderBody').hidden,
    expanded: document.querySelector('.vg-folder-head').getAttribute('aria-expanded'),
    stored: localStorage.getItem('purchase_virtual_open'),
  }));
  ok('收起状态重载后保留', s.hidden === true && s.expanded === 'false' && s.stored === '0', JSON.stringify(s));

  // ---------- 7. XSS：名称不执行、不注入 DOM ----------
  await page.evaluate(() => { window.__xss = undefined; });
  await inject(XSS_FIXTURE);
  await page.waitForTimeout(200);
  s = await page.evaluate(() => ({
    xss: window.__xss === undefined ? null : window.__xss,
    imgs: document.querySelectorAll('#list img').length,
    name: (document.querySelector('#list .vg-name') || {}).textContent || '',
    html: document.querySelector('#list .vg-name').innerHTML,
  }));
  ok('恶意名称不执行脚本', s.xss === null && s.imgs === 0, JSON.stringify(s));
  ok('恶意名称按文本转义显示', s.name.includes('<img') && s.html.includes('&lt;img'), s.html.slice(0, 80));

  // ---------- 8. 窄屏 / 桌面无横向溢出 ----------
  await inject(FIXTURE);
  await page.evaluate(() => { if (document.getElementById('vgFolderBody').hidden) toggleVirtualFolder(); });
  await page.setViewportSize({ width: 390, height: 844 });
  s = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  ok('390px 无横向溢出', s.sw <= s.iw + 1, JSON.stringify(s));
  await page.setViewportSize({ width: 360, height: 800 });
  s = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth, iw: window.innerWidth,
    head: getComputedStyle(document.querySelector('.vg-table-head')).display,
    cols: getComputedStyle(document.querySelector('.vg-row')).gridTemplateColumns.split(' ').length,
  }));
  ok('360px 三列并隐藏表头且无溢出', s.sw <= s.iw + 1 && s.head === 'none' && s.cols === 3, JSON.stringify(s));
  await page.setViewportSize({ width: 1280, height: 900 });
  s = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth, iw: window.innerWidth,
    head: getComputedStyle(document.querySelector('.vg-table-head')).display,
  }));
  ok('桌面 1280 无横向溢出且表头可见', s.sw <= s.iw + 1 && s.head === 'grid', JSON.stringify(s));

  // ---------- 9. 版本 ----------
  ok('前端版本 3.2.10', await page.evaluate(() => APP_VERSION) === '3.2.10', await page.evaluate(() => APP_VERSION));
} finally {
  await ctx.close();
  await browser.close();
  await new Promise(r => server.close(r));
}

console.log(`\nSMOKE ${fail === 0 ? 'PASS' : 'FAIL'}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
