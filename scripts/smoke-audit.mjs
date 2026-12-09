// smoke-audit.mjs — v3.2.15 审计页冒烟
import { createRequire } from 'node:module';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
await new Promise((r) => server.listen(8126, '127.0.0.1', r));

const browser = await chromium.launch({
  headless: true,
  executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.route('**/api/special-budget/**', async (route) => {
    const url = route.request().url();
    const mode = await page.evaluate(() => window.__SMOKE_MODE || 'ok');
    if (mode === 'off') {
      await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
      return;
    }
    if (mode === 'mon403' && url.includes('/monitor')) {
      await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'FORBIDDEN' }) });
      return;
    }
    let body;
    if (url.includes('/reconciliation')) {
      const diff = mode === 'bad' ? 12.34 : 0;
      body = {
        ok: true, year: 2026, month: 12, as_of: '2026-12-09 12:00:00',
        difference: diff, reconciled: diff < 0.005,
        annual: { annual_committed: 1000, annual_remaining: 9000 },
        approvals: { count: 2, approved_amount: 800 },
        links: { count: 1, linked_amount: 500 },
        cash_flow: {
          general: { count: 3, amount: 300 },
          special: { paid: 100, refunded: 0, net: 100 },
          total: 400,
          special_excluded_from_general: { count: 1, amount: 100 },
          note: 'test'
        },
        checks: [
          { name: 'pay_events_vs_schedules', expected: 100, actual: mode === 'bad' ? 87.66 : 100, difference: mode === 'bad' ? 12.34 : 0 },
          { name: 'refund_events_vs_schedules', expected: 0, actual: 0, difference: 0 },
          { name: 'release_events_vs_schedules', expected: 0, actual: 0, difference: 0 },
          { name: 'annual_committed_identity', expected: 1000, actual: 1000, difference: 0 },
          { name: 'annual_remaining_identity', expected: 9000, actual: 9000, difference: 0 },
        ],
      };
    } else if (url.includes('/ledger')) {
      body = { ok: true, fingerprint: 'abc123fingerprint', annual: {}, monthly: [], scope: 'self' };
    } else if (url.includes('/timeline')) {
      body = {
        ok: true, events: [{
          id: 1, event_type: 'pay', event_label: '付款', amount: 100,
          at: '2026-12-09T10:00:00+08:00', actor: 'admin', ip: '1.2.3.4',
          rule_version: 'r1', before: { a: 1 }, after: { a: 2 },
        }],
        total: 1, has_more: false,
        config_history: [{ rule_version: 'r1', annual_cap: 10000, changed_by: 'admin', created_at: '2026-01-01', change_reason: 'init' }],
      };
    } else if (url.includes('/snapshots')) {
      body = { ok: true, expected_months: [1, 2, 3], missing_months: [3], snapshots: [] };
    } else if (url.includes('/monitor')) {
      body = {
        ok: true, year: 2026, month: 12, verdict: 'PASS', as_of: 'x',
        reconciliation: { difference: 0, reconciled: true },
        checks: [
          { key: 'reconciliation', label: '对账', status: 'pass', detail: '' },
          { key: 'overdue', label: '逾期', status: 'warn', detail: 'none' },
        ],
        summary: {}, counts: {},
      };
    } else {
      body = { ok: true };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.route('**/api/auth?action=list-logs**', async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        ok: true, logs: [{ action: 'expense_create', username: 'admin', details: 'test', ip: '', ts: '2026-12-09 10:00:00' }],
        date: '2026-12-09', isAdmin: true, currentUser: 'admin',
      }),
    });
  });

  // 阻断 SW 注册与版本自愈导致的整页导航
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        register: async () => ({
          update: async () => {},
          unregister: async () => true,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        getRegistrations: async () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
      },
      configurable: true,
    });
    const orig = Location.prototype.replace;
    Location.prototype.replace = function (u) { console.log('blocked location.replace', u); };
    const assign = Location.prototype.assign;
    Location.prototype.assign = function (u) { console.log('blocked location.assign', u); };
  });

  await page.goto('http://127.0.0.1:8126/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(800);

  // ensure helpers exist
  const basics = await page.evaluate(() => ({
    hasOpenAudit: typeof openAudit === 'function',
    hasOpenDashboard: typeof openDashboard === 'function',
    hasPivot: typeof App !== 'undefined' && App.pivot && typeof App.pivot._rangeBounds === 'function',
    hasSbApi: typeof sbApi === 'function',
    version: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null,
  }));
  if (basics.hasOpenAudit) pass('openAudit defined'); else fail('openAudit defined', JSON.stringify(basics));
  if (basics.hasPivot) pass('App.pivot._rangeBounds intact'); else fail('App.pivot._rangeBounds intact');
  if (basics.version === '3.2.15') pass('APP_VERSION 3.2.15', basics.version); else fail('APP_VERSION 3.2.15', basics.version);
  if (basics.hasSbApi) pass('sbApi available'); else fail('sbApi available');

  // stats entry
  await page.evaluate(() => { if (typeof currentTab !== 'undefined') currentTab = 'stats'; if (typeof renderStats === 'function') renderStats(); });
  await page.waitForTimeout(200);
  const entry = await page.evaluate(() => {
    const stats = document.getElementById('tab-stats');
    const html = stats ? stats.innerHTML : '';
    return {
      hasOpenAudit: html.includes('openAudit'),
      hasAuditTitle: html.includes('>审计<'),
      noOpenPivot: !html.includes('openPivot'),
      hasDash: html.includes('openDashboard') && html.includes('仪表盘'),
    };
  });
  if (entry.hasOpenAudit && entry.hasAuditTitle && entry.noOpenPivot) pass('stats entry audit replaces pivot', JSON.stringify(entry));
  else fail('stats entry audit replaces pivot', JSON.stringify(entry));
  if (entry.hasDash) pass('dashboard entry intact'); else fail('dashboard entry intact', JSON.stringify(entry));

  // index leftover versions
  const idx = await page.evaluate(() => document.documentElement.outerHTML.includes('v=3.2.14') ? 'old' : 'new');
  // script tags in head/body of loaded page - check via performance or fetch
  const htmlSrc = await page.content();
  if (!htmlSrc.includes('?v=3.2.14')) pass('no leftover ?v=3.2.14'); else fail('no leftover ?v=3.2.14');
  if (htmlSrc.includes('js/audit.js')) pass('audit.js script tag'); else fail('audit.js script tag');
  if (htmlSrc.includes('auditOverlay')) pass('auditOverlay present'); else fail('auditOverlay present');

  // open audit — ok mode
  await page.evaluate(() => { window.__SMOKE_MODE = 'ok'; openAudit(); });
  await page.waitForTimeout(600);
  let st = await page.evaluate(() => ({
    active: document.getElementById('auditOverlay')?.classList.contains('active'),
    bodyLock: document.body.classList.contains('audit-open'),
    bodyLen: (document.getElementById('auditBody')?.innerHTML || '').length,
    text: document.getElementById('auditBody')?.innerText || '',
    hasVeto: (document.getElementById('auditBody')?.innerHTML || '').includes('sb-err'),
  }));
  if (st.active && st.bodyLock && st.bodyLen > 50) pass('openAudit shell', JSON.stringify({ active: st.active, lock: st.bodyLock, len: st.bodyLen }));
  else fail('openAudit shell', JSON.stringify(st));
  if (st.text.includes('对账通过')) pass('recon pass banner'); else fail('recon pass banner', st.text.slice(0, 200));
  if (!st.hasVeto) pass('no veto when diff=0'); else fail('no veto when diff=0');
  if (st.text.includes('①') && st.text.includes('②') && st.text.includes('③')) pass('sections 1-3 present');
  else fail('sections 1-3 present', st.text.slice(0, 300));
  if (st.text.includes('停止付款') === false && st.text.includes('对账通过')) pass('no stop-pay wording on green');
  // fingerprint / timeline / logs
  if (st.text.includes('abc123fingerprint') || st.text.includes('审计指纹')) pass('fingerprint section');
  else fail('fingerprint section', st.text.slice(0, 400));
  if (st.text.includes('付款') || st.text.includes('事件')) pass('timeline events');
  else fail('timeline events');
  if (st.text.includes('操作日志')) pass('op logs section');
  else fail('op logs section');

  // close
  await page.evaluate(() => closeAudit());
  await page.waitForTimeout(100);
  st = await page.evaluate(() => ({
    active: document.getElementById('auditOverlay')?.classList.contains('active'),
    lock: document.body.classList.contains('audit-open'),
  }));
  if (!st.active && !st.lock) pass('closeAudit unlocks'); else fail('closeAudit unlocks', JSON.stringify(st));

  // bad mode — veto
  await page.evaluate(() => { window.__SMOKE_MODE = 'bad'; openAudit(); });
  await page.waitForTimeout(600);
  st = await page.evaluate(() => {
    const html = document.getElementById('auditBody')?.innerHTML || '';
    const text = document.getElementById('auditBody')?.innerText || '';
    return { hasErr: html.includes('sb-err'), stop: text.includes('停止付款'), diff: text.includes('12.34') };
  });
  if (st.hasErr && st.stop && st.diff) pass('veto banner on diff!=0', JSON.stringify(st));
  else fail('veto banner on diff!=0', JSON.stringify(st));

  // off mode
  await page.evaluate(() => { window.__SMOKE_MODE = 'off'; openAudit(); });
  await page.waitForTimeout(700);
  st = await page.evaluate(() => {
    const text = document.getElementById('auditBody')?.innerText || '';
    return { off: text.includes('特殊预算未开启'), hasPool: text.includes('预算池') || text.includes('恒等式'), hasLogs: text.includes('操作日志') };
  });
  if (st.off && st.hasLogs) pass('feature-off degrade', JSON.stringify(st));
  else fail('feature-off degrade', JSON.stringify(st));

  // monitor 403
  await page.evaluate(() => { window.__SMOKE_MODE = 'mon403'; openAudit(); });
  await page.waitForTimeout(600);
  st = await page.evaluate(() => {
    const text = document.getElementById('auditBody')?.innerText || '';
    const html = document.getElementById('auditBody')?.innerHTML || '';
    return { forbidden: text.includes('仅管理员'), hasVeto: html.includes('sb-err'), hasOk: text.includes('对账通过') };
  });
  if (st.forbidden && st.hasOk) pass('monitor 403 note, page still works', JSON.stringify(st));
  else fail('monitor 403 note, page still works', JSON.stringify(st));

  // dashboard still opens
  await page.evaluate(() => { window.__SMOKE_MODE = 'ok'; openDashboard(); });
  await page.waitForTimeout(300);
  st = await page.evaluate(() => ({
    dash: document.getElementById('dashOverlay')?.classList.contains('active'),
    dashBody: (document.getElementById('dashBody')?.innerHTML || '').length,
  }));
  if (st.dash && st.dashBody > 20) pass('dashboard still opens'); else fail('dashboard still opens', JSON.stringify(st));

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
