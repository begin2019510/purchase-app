// smoke-todo-cleanup.mjs — v3.2.29 待办已完成清理 + 重复任务续期前端冒烟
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
await new Promise((r) => server.listen(8133, '127.0.0.1', r));

let nextId = 100;
let todos = [
  { id: 'rec_1', title: '打卡', description: '', dueDate: '2026-12-17T00:00:00.000Z', priority: '中', category: '其他', status: '待办', repeat: '每天', subtasks: '', linkType: '无', linkId: '', tags: '[]', completedAt: null },
  { id: 'rec_2', title: '打卡', description: '', dueDate: '2026-12-16T00:00:00.000Z', priority: '中', category: '其他', status: '已完成', repeat: '每天', subtasks: '', linkType: '无', linkId: '', tags: '[]', completedAt: 1 },
  { id: 'rec_3', title: '打卡', description: '', dueDate: '2026-12-15T00:00:00.000Z', priority: '中', category: '其他', status: '已完成', repeat: '每天', subtasks: '', linkType: '无', linkId: '', tags: '[]', completedAt: 1 },
  { id: 'rec_4', title: '下单：裤子', description: '', dueDate: null, priority: '中', category: '采购', status: '已完成', repeat: '无', subtasks: '', linkType: '采购', linkId: 'rec_5', tags: '[]', completedAt: 1 },
  { id: 'rec_5', title: '第2期还款 ¥312.5', description: '', dueDate: null, priority: '中', category: '采购', status: '已完成', repeat: '无', subtasks: '', linkType: '采购', linkId: 'rec_16', tags: '[]', completedAt: 1 },
  { id: 'rec_6', title: '理发', description: '', dueDate: null, priority: '中', category: '生活', status: '已完成', repeat: '无', subtasks: '', linkType: '无', linkId: '', tags: '[]', completedAt: 1 },
  { id: 'rec_7', title: '明天走的时候把退货放门口', description: '', dueDate: null, priority: '中', category: '采购', status: '已完成', repeat: '无', subtasks: '', linkType: '采购', linkId: 'rec_10', tags: '[]', completedAt: 1 },
];
const cleanupCalls = [];

const browser = await chromium.launch({
  headless: true,
  executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  const dialogs = [];
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.accept(); });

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
    if (p === '/api/todos' && method === 'POST' && url.searchParams.get('action') === 'cleanup') {
      const body = JSON.parse(req.postData() || '{}');
      cleanupCalls.push(body);
      const before = todos.length;
      if (body.mode === 'recurring') {
        todos = todos.filter(t => !(t.status === '已完成' && t.repeat && t.repeat !== '无'));
      } else if (body.mode === 'legacy_purchase') {
        todos = todos.filter(t => !((t.status === '已完成' || t.status === '已取消') && t.linkType === '采购' &&
          (String(t.title).startsWith('下单：') || /^第\d+期还款/.test(t.title))));
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, deleted: before - todos.length }) });
      return;
    }
    if (p === '/api/todos' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(todos) });
      return;
    }
    if (p === '/api/todos' && method === 'PUT') {
      const b = JSON.parse(req.postData() || '{}');
      const old = todos.find(t => t.id === b.id);
      let renewed = false;
      if (old && b.status === '已完成' && old.status !== '已完成' && old.repeat && old.repeat !== '无') {
        todos = todos.filter(t => t.id !== old.id);
        const next = Object.assign({}, old, { id: 'rec_' + (++nextId), status: '待办', dueDate: '2026-12-18T00:00:00.000Z' });
        todos.push(next);
        renewed = true;
      } else if (old && b.status !== undefined) {
        old.status = b.status;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, renewed }) });
      return;
    }
    if (p === '/api/todos' && method === 'DELETE') {
      const id = url.searchParams.get('id');
      todos = todos.filter(t => t.id !== id);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    const lists = ['/api/items', '/api/expenses', '/api/needs', '/api/projects', '/api/recurring', '/api/cats', '/api/expenses/cats'];
    if (lists.some(x => p === x || p.startsWith(x))) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (p.startsWith('/api/budgets')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ '2026-12': 3000 }) });
      return;
    }
    if (p.startsWith('/api/special-budget')) {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });

  await page.goto('http://127.0.0.1:8133/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(900);

  const r1 = await page.evaluate(() => {
    const out = {};
    out.version = typeof APP_VERSION !== 'undefined' ? APP_VERSION : null;
    switchTab('todo');
    todoFilter = '已完成';
    render();
    out.buttonsAll = Array.from(document.querySelectorAll('.td3-clean-btn')).map(b => b.textContent.trim());
    out.recCount = todoList.filter(isRecurringDoneTodo).length;
    out.legacyCount = todoList.filter(isLegacyPurchaseTodo).length;
    const recBtn = Array.from(document.querySelectorAll('.td3-clean-btn')).find(b => b.textContent.includes('清理重复打卡'));
    out.recBtnExists = !!recBtn;
    if (recBtn) recBtn.click();
    return out;
  });
  await page.waitForTimeout(500);
  const r2 = await page.evaluate(() => {
    const out = {};
    out.buttonsAfterRec = Array.from(document.querySelectorAll('.td3-clean-btn')).map(b => b.textContent.trim());
    out.todoCountAfterRec = todoList.length;
    out.doneRecLeft = todoList.filter(isRecurringDoneTodo).length;
    const legacyBtn = Array.from(document.querySelectorAll('.td3-clean-btn')).find(b => b.textContent.includes('清理旧下单/还款'));
    out.legacyBtnExists = !!legacyBtn;
    if (legacyBtn) legacyBtn.click();
    return out;
  });
  await page.waitForTimeout(500);
  const r3 = await page.evaluate(async () => {
    const out = {};
    out.buttonsAfterLegacy = document.querySelectorAll('.td3-clean-btn').length;
    out.todoCountAfterLegacy = todoList.length;
    out.keepNormal = todoList.some(t => t.title === '理发');
    out.keepManualPurchase = todoList.some(t => t.title === '明天走的时候把退货放门口');
    // 完成重复打卡：前端收到 renewed 后应重新拉取，旧行不在、新待办出现
    todoFilter = '全部';
    render();
    cycleTodoStatus('rec_1');
    await new Promise(r => setTimeout(r, 250));
    cycleTodoStatus('rec_1');
    await new Promise(r => setTimeout(r, 500));
    out.renewedPending = todoList.filter(t => t.title === '打卡' && t.status === '待办').length;
    out.renewedOldGone = !todoList.some(t => t.id === 'rec_1');
    out.doneRecStillZero = todoList.filter(isRecurringDoneTodo).length;
    return out;
  });

  const checks = [
    ['version 3.2.30', r1.version === '3.2.30'],
    ['已完成筛选显示两个清理按钮及数量', r1.recBtnExists && r1.buttonsAll.length === 2 && r1.buttonsAll[0].includes('(2)') && r1.buttonsAll[1].includes('(2)'), JSON.stringify(r1)],
    ['分类器计数正确', r1.recCount === 2 && r1.legacyCount === 2],
    ['点击清理重复打卡：请求 mode=recurring', cleanupCalls[0] && cleanupCalls[0].mode === 'recurring', JSON.stringify(cleanupCalls)],
    ['清理后重复打卡按钮消失、其余保留', r2.doneRecLeft === 0 && r2.todoCountAfterRec === 5 && r2.legacyBtnExists && r2.buttonsAfterRec.length === 1, JSON.stringify(r2)],
    ['点击清理旧下单/还款：请求 mode=legacy_purchase', cleanupCalls[1] && cleanupCalls[1].mode === 'legacy_purchase', JSON.stringify(cleanupCalls)],
    ['清理后按钮消失，只留正常已完成项', r3.buttonsAfterLegacy === 0 && r3.todoCountAfterLegacy === 3 && r3.keepNormal && r3.keepManualPurchase, JSON.stringify(r3)],
    ['完成重复打卡续期：旧行消失、新待办出现', r3.renewedPending === 1 && r3.renewedOldGone && r3.doneRecStillZero === 0, JSON.stringify(r3)],
    ['两次确认弹窗均含不可恢复提示', dialogs.length === 2 && dialogs.every(x => /彻底删除[\s\S]*不可恢复/.test(x)), JSON.stringify(dialogs)],
  ];
  for (const [name, ok, extra] of checks) ok ? pass(name) : fail(name, extra);

  if (pageErrors.length) fail('no page errors', pageErrors.slice(0, 3).join(' | '));
  else pass('no page errors');

  const failed = results.filter((x) => !x.ok);
  console.log('\nSUMMARY:', results.length - failed.length, '/', results.length, 'passed');
  if (failed.length) process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
