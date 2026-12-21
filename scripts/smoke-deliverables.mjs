// smoke-deliverables.mjs — v3.3.0 项目交付物前端冒烟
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

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_BUF = Buffer.from(PNG_B64, 'base64');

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
await new Promise((r) => server.listen(8134, '127.0.0.1', r));

const phases = [];
for (let i = 0; i < 6; i++) {
  phases.push({ idx: i, name: '步骤' + (i + 1), status: i < 5 ? 'done' : 'doing', note: '', budget: null, plannedStart: null, plannedEnd: null, startedAt: null, finishedAt: null });
}
let delivSeq = 10;
const projects = [
  {
    id: 'rec_p1', name: '装修', description: '', dueDate: null, status: '进行中', color: '#6366f1', budget: 10000,
    currentPhase: 5, legacy: false, parentId: '', projectType: 'plan', trackFields: [], trackConfig: {},
    phases: phases, items: [], spend: { buy: 0, exp: 0, phases: {} }, ledger: [], recordCount: 0, weekCount: 0, lastRecordDate: null,
    deliverables: [
      { id: 'dlv_1', projectId: 'rec_p1', phaseIdx: 1, type: 'link', title: '设计稿链接', url: 'https://example.com/design', image: '', note: '最终版', sortOrder: 0, createdAt: 1766100000000 },
      { id: 'dlv_2', projectId: 'rec_p1', phaseIdx: null, type: 'image', title: '现场照片', url: '', image: 'kv:smoke.png', note: '', sortOrder: 10, createdAt: 1766100100000 },
    ],
  },
  {
    id: 'rec_t1', name: '跑步打卡', description: '', dueDate: null, status: '进行中', color: '#10b981', budget: null,
    currentPhase: 0, legacy: false, parentId: '', projectType: 'track',
    trackFields: [{ key: 'date', name: '日期', type: 'date' }, { key: 'km', name: '公里', type: 'number', unit: 'km' }],
    trackConfig: { goal: { text: '跑 100km', kind: 'number', field: 'km', agg: 'sum', target: 100, unit: 'km', direction: 'up', baseline: 0 }, week: { target: 3, unit: '次' }, milestones: [], dateField: 'date', titleField: '', template: 'fitness' },
    trackStats: { goal: { kind: 'number', current: 10, target: 100, unit: 'km', pct: 10 }, week: { value: 1, target: 3, unit: '次', met: false }, milestoneTotal: 0, milestoneDone: 0, streak: 0, overdueDays: 0, daysLeft: 10 },
    phases: [], items: [], spend: { buy: 0, exp: 0, phases: {} }, ledger: [], recordCount: 0, weekCount: 0, lastRecordDate: null,
    deliverables: [
      { id: 'dlv_3', projectId: 'rec_t1', phaseIdx: null, type: 'video', title: '训练视频', url: 'https://example.com/video', image: '', note: '', sortOrder: 0, createdAt: 1766100200000 },
    ],
  },
];
const calls = [];
const dialogs = [];

const browser = await chromium.launch({
  headless: true,
  executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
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
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (t) => { window.__copied = t; } },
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
    if (p === '/api/projects' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(projects) });
      return;
    }
    if (p === '/api/phases' && method === 'PUT') {
      const b = JSON.parse(req.postData() || '{}');
      calls.push({ path: p, method, body: b });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, projectStatus: '已完成', currentPhase: 5 }) });
      return;
    }
    if (p === '/api/deliverables' && method === 'POST') {
      const b = JSON.parse(req.postData() || '{}');
      calls.push({ path: p, method, body: b });
      const proj = projects.find(x => x.id === b.projectId);
      const id = 'dlv_' + (++delivSeq);
      const d = {
        id: id, projectId: b.projectId, phaseIdx: b.phaseIdx == null ? null : Number(b.phaseIdx),
        type: b.type || 'link', title: b.title || '', url: b.url || '', image: b.image || '',
        note: b.note || '', sortOrder: 99, createdAt: Date.now(),
      };
      if (proj) proj.deliverables.push(d);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, id: id, deliverable: d }) });
      return;
    }
    if (p === '/api/deliverables' && method === 'PUT') {
      const b = JSON.parse(req.postData() || '{}');
      calls.push({ path: p, method, body: b });
      let found = null;
      projects.forEach(proj => proj.deliverables.forEach((d, i) => {
        if (d.id === b.id) {
          const next = Object.assign({}, d, b);
          if (b.image === undefined) next.image = d.image;
          projects.forEach(pr => { if (pr.deliverables.indexOf(d) >= 0) pr.deliverables[pr.deliverables.indexOf(d)] = next; });
          found = next;
        }
      }));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, deliverable: found }) });
      return;
    }
    if (p === '/api/deliverables' && method === 'DELETE') {
      const id = url.searchParams.get('id');
      calls.push({ path: p, method, id });
      projects.forEach(proj => { proj.deliverables = proj.deliverables.filter(d => d.id !== id); });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (p === '/api/images') {
      await route.fulfill({ status: 200, contentType: 'image/png', body: PNG_BUF });
      return;
    }
    if (p === '/api/tracker/overview') {
      await route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify({
          project: { id: 'rec_t1', name: '跑步打卡', status: '进行中', projectType: 'track' },
          config: { closed: false, goal: { text: '跑 100km', kind: 'number', field: 'km', agg: 'sum', target: 100, unit: 'km', direction: 'up', baseline: 0 }, week: { target: 3, unit: '次' }, milestones: [], dateField: 'date', titleField: '', template: 'fitness' },
          fields: [{ key: 'date', name: '日期', type: 'date' }, { key: 'km', name: '公里', type: 'number', unit: 'km' }],
          startDate: '2026-12-01', targetDate: '2026-12-31', daysLeft: 10, overdueDays: 0,
          all: { count: 0, activeDays: 0 }, today: { count: 0 }, week: { count: 0 }, current: { total: 0 },
          milestones: [], goal: { kind: 'number', current: 10, target: 100, unit: 'km', pct: 10, achieved: false },
          report: null,
        }),
      });
      return;
    }
    if (p === '/api/tracker/records') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (p === '/api/tracker/close') {
      const b = JSON.parse(req.postData() || '{}');
      calls.push({ path: p, method, body: b });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
      return;
    }
    if (p === '/api/todos' || p === '/api/items' || p === '/api/expenses' || p === '/api/needs' || p === '/api/recurring' || p === '/api/cats' || p === '/api/expenses/cats') {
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

  await page.goto('http://127.0.0.1:8134/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(900);

  // 列表卡片：两种项目都显示交付物数量
  const r0 = await page.evaluate(() => {
    switchTab('project');
    render();
    const txt = document.getElementById('projectContent').textContent;
    return {
      version: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null,
      hasPlanCount: txt.includes('📦 2 交付物'),
      hasTrackCount: txt.includes('📦 1 交付物'),
    };
  });

  // 计划项目详情 → 交付物 tab → 卡片渲染 / 图片灯箱 / 复制
  const r1 = await page.evaluate(async () => {
    openProjectDetail('rec_p1');
    App.project.setTab('deliverables');
    const out = {};
    const body = document.getElementById('projectDetailBody');
    const txt = body.textContent;
    out.tabActive = !!body.querySelector('.pj2-tab.active') && body.querySelector('.pj2-tab.active').textContent.includes('交付物');
    out.cards = body.querySelectorAll('.pj2-deliv-card').length;
    out.linkCard = txt.includes('设计稿链接') && txt.includes('https://example.com/design') && txt.includes('步骤2');
    const a = body.querySelector('a.pj2-deliv-link');
    out.linkTarget = a && a.getAttribute('target') === '_blank' && a.getAttribute('rel').includes('noopener');
    const thumb = body.querySelector('.pj2-deliv-card.is-image .pj2-deliv-thumb');
    out.thumbImgSrc = thumb && thumb.querySelector('img') ? thumb.querySelector('img').getAttribute('src') : '';
    if (thumb) thumb.click();
    out.lightbox = document.getElementById('imgFullscreen').classList.contains('active');
    document.getElementById('imgFullscreen').classList.remove('active');
    const copyBtn = body.querySelector('.pj2-deliv-op[title="复制链接"]');
    if (copyBtn) copyBtn.click();
    await new Promise(r => setTimeout(r, 60));
    out.copied = window.__copied;
    return out;
  });

  // 添加链接：非法 URL 校验 + 正常添加
  await page.evaluate(() => {
    App.project.openDeliverableForm('rec_p1');
  });
  await page.waitForTimeout(80);
  await page.fill('#delivTitle', '验收报告');
  await page.fill('#delivUrl', 'ftp://bad');
  await page.click('.pj2-deliv-formactions .pj-btn-primary');
  await page.waitForTimeout(150);
  const r2a = await page.evaluate(() => ({
    stillOpen: !!document.querySelector('.pj2-deliv-form'),
    postCount: 0,
    toastTexts: Array.from(document.querySelectorAll('.toast')).map(x => x.textContent).join('|'),
  }));
  const delivPostCountAfterBad = calls.filter(x => x.path === '/api/deliverables' && x.method === 'POST').length;
  await page.fill('#delivUrl', 'https://example.com/report');
  await page.fill('#delivNote', '验收说明');
  await page.selectOption('#delivPhase', '3');
  await page.click('.pj2-deliv-formactions .pj-btn-primary');
  await page.waitForTimeout(400);
  const r2 = await page.evaluate(() => {
    const body = document.getElementById('projectDetailBody');
    return {
      cards: body.querySelectorAll('.pj2-deliv-card').length,
      hasNew: body.textContent.includes('验收报告') && body.textContent.includes('验收说明'),
      formClosed: !document.querySelector('.pj2-deliv-form'),
      tabActive: body.querySelector('.pj2-tab.active').textContent.includes('交付物'),
    };
  });

  // 添加图片：压缩上传 + 卡片缩略图
  await page.evaluate(() => { App.project.openDeliverableForm('rec_p1'); });
  await page.waitForTimeout(80);
  await page.selectOption('#delivType', 'image');
  await page.waitForTimeout(50);
  const r3pre = await page.evaluate(() => ({
    urlHidden: document.getElementById('delivUrlField').style.display === 'none',
    imgShown: document.getElementById('delivImgField').style.display !== 'none',
  }));
  await page.setInputFiles('#delivImageInput', { name: 'photo.png', mimeType: 'image/png', buffer: PNG_BUF });
  await page.waitForTimeout(500);
  const r3img = await page.evaluate(() => ({
    previewImg: !!document.querySelector('#delivImgPreview img'),
    draftType: _delivDraft.type,
    imageChanged: _delivDraft.imageChanged,
    imagePrefix: (_delivDraft.image || '').slice(0, 23),
  }));
  await page.fill('#delivTitle', '完工照');
  await page.click('.pj2-deliv-formactions .pj-btn-primary');
  await page.waitForTimeout(450);
  const r3 = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.pj2-deliv-card'));
    const c = cards.find(x => x.textContent.includes('完工照'));
    return {
      cards: cards.length,
      hasImgCard: !!c && !!c.querySelector('.pj2-deliv-thumb img'),
      imgSrcPrefix: c && c.querySelector('.pj2-deliv-thumb img') ? c.querySelector('.pj2-deliv-thumb img').getAttribute('src').slice(0, 22) : '',
    };
  });

  // 编辑 → 修改标题；删除 → 移除
  await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.pj2-deliv-card'));
    const c = cards.find(x => x.textContent.includes('验收报告'));
    c.querySelector('.pj2-deliv-op[title="编辑"]').click();
  });
  await page.waitForTimeout(120);
  const r4pre = await page.evaluate(() => ({
    titleVal: document.getElementById('delivTitle') ? document.getElementById('delivTitle').value : '',
    editHead: document.querySelector('.pj2-deliv-formhead b') ? document.querySelector('.pj2-deliv-formhead b').textContent : '',
  }));
  await page.fill('#delivTitle', '验收报告（终版）');
  await page.click('.pj2-deliv-formactions .pj-btn-primary');
  await page.waitForTimeout(400);
  const r4 = await page.evaluate(() => ({
    updated: document.getElementById('projectDetailBody').textContent.includes('验收报告（终版）'),
  }));
  await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.pj2-deliv-card'));
    const c = cards.find(x => x.textContent.includes('完工照'));
    c.querySelector('.pj2-deliv-op.danger').click();
  });
  await page.waitForTimeout(400);
  const r5 = await page.evaluate(() => ({
    deleted: !document.getElementById('projectDetailBody').textContent.includes('完工照'),
    cards: document.querySelectorAll('.pj2-deliv-card').length,
  }));

  // 计划项目通关 → 轻提示 → 确认后打开交付物表单
  const dialogCountBefore = dialogs.length;
  await page.evaluate(() => { App.project.setPhase('rec_p1', 5, 'done'); });
  await page.waitForTimeout(500);
  const r6 = await page.evaluate(() => {
    const body = document.getElementById('projectDetailBody');
    return {
      tabActive: body.querySelector('.pj2-tab.active').textContent.includes('交付物'),
      formOpen: !!document.querySelector('.pj2-deliv-form'),
    };
  });
  const completionDialogs = dialogs.slice(dialogCountBefore);

  // 跟踪项目：详情 tab + 添加文本交付物 + 结项提示
  const r7 = await page.evaluate(async () => {
    openProjectDetail('rec_t1');
    await new Promise(r => setTimeout(r, 350));
    const tabs = Array.from(document.querySelectorAll('#trkDetailMain .pj2-tab')).map(x => x.textContent);
    const tabBtn = Array.from(document.querySelectorAll('#trkDetailMain .pj2-tab')).find(x => x.textContent.includes('交付物'));
    if (tabBtn) tabBtn.click();
    await new Promise(r => setTimeout(r, 50));
    const main = document.getElementById('trkDetailMain');
    return {
      hasDelivTab: !!tabBtn,
      tabCountBadge: tabBtn ? tabBtn.textContent : '',
      hasVideoCard: main.textContent.includes('训练视频') && !!main.querySelector('a.pj2-deliv-link'),
      cards: main.querySelectorAll('.pj2-deliv-card').length,
    };
  });
  await page.evaluate(() => { App.project.openDeliverableForm('rec_t1'); });
  await page.waitForTimeout(100);
  await page.selectOption('#delivType', 'text');
  await page.fill('#delivTitle', '阶段总结');
  await page.fill('#delivNote', '本月跑了 30 公里');
  const r8pre = await page.evaluate(() => ({
    urlHidden: document.getElementById('delivUrlField').style.display === 'none',
    noPhaseSelect: !document.getElementById('delivPhase'),
  }));
  await page.click('.pj2-deliv-formactions .pj-btn-primary');
  await page.waitForTimeout(450);
  const r8 = await page.evaluate(() => {
    const main = document.getElementById('trkDetailMain');
    return {
      hasText: main.textContent.includes('阶段总结') && main.textContent.includes('本月跑了 30 公里'),
      cards: main.querySelectorAll('.pj2-deliv-card').length,
    };
  });

  const dialogCountBeforeClose = dialogs.length;
  await page.evaluate(() => { App.tracker.openClose(); });
  await page.waitForTimeout(120);
  await page.click('#trkCloseSave');
  await page.waitForTimeout(450);
  const r9 = await page.evaluate(() => {
    const main = document.getElementById('trkDetailMain');
    return {
      formOpen: !!document.getElementById('trkDetailMain .pj2-deliv-form') || !!document.querySelector('.pj2-deliv-form'),
      tabActive: main && main.querySelector('.pj2-tab.active') ? main.querySelector('.pj2-tab.active').textContent.includes('交付物') : false,
    };
  });
  const closeDialogs = dialogs.slice(dialogCountBeforeClose);

  const postBase = calls.filter(x => x.path === '/api/deliverables' && x.method === 'POST');
  const linkPost = postBase.find(x => x.body.title === '验收报告');
  const imagePost = postBase.find(x => x.body.title === '完工照');
  const textPost = postBase.find(x => x.body.title === '阶段总结');
  const putCall = calls.find(x => x.path === '/api/deliverables' && x.method === 'PUT');
  const delCall = calls.find(x => x.path === '/api/deliverables' && x.method === 'DELETE');

  const checks = [
    ['version 3.3.0', r0.version === '3.3.0', r0.version],
    ['列表卡片显示交付物数量（计划/跟踪）', r0.hasPlanCount && r0.hasTrackCount, JSON.stringify(r0)],
    ['交付物 tab 激活并展示 2 张卡片', r1.tabActive && r1.cards === 2, JSON.stringify(r1)],
    ['链接卡片：标题/URL/阶段/新窗口打开', r1.linkCard && r1.linkTarget, JSON.stringify(r1)],
    ['图片卡片：缩略图走 /api/images + 点击灯箱', r1.thumbImgSrc.includes('/api/images?key=smoke.png') && r1.lightbox, r1.thumbImgSrc],
    ['复制链接成功', r1.copied === 'https://example.com/design', r1.copied],
    ['非法 URL 阻止提交并提示', r2a.stillOpen && r2a.toastTexts.includes('http://') && delivPostCountAfterBad === 0, JSON.stringify(r2a)],
    ['添加链接交付物：POST 带阶段/备注并刷新卡片', linkPost && linkPost.body.url === 'https://example.com/report' && linkPost.body.phaseIdx === 3 && linkPost.body.note === '验收说明' && r2.hasNew && r2.formClosed && r2.tabActive && r2.cards === 3, JSON.stringify({ linkPost, r2 })],
    ['图片类型切换显示上传区、隐藏 URL', r3pre.urlHidden && r3pre.imgShown, JSON.stringify(r3pre)],
    ['选择图片压缩为 data URL 预览', r3img.previewImg && r3img.draftType === 'image' && r3img.imageChanged && r3img.imagePrefix.startsWith('data:image/'), JSON.stringify(r3img)],
    ['添加图片交付物：POST 带压缩图并显示缩略图', imagePost && imagePost.body.image && imagePost.body.image.startsWith('data:image/') && r3.hasImgCard && r3.cards === 4, JSON.stringify({ hasPost: !!imagePost, r3 })],
    ['编辑表单回填后 PUT 更新成功', r4pre.titleVal === '验收报告' && r4pre.editHead.includes('编辑') && !!putCall && putCall.body.title === '验收报告（终版）' && r4.updated, JSON.stringify({ r4pre, putCall: putCall && { id: putCall.body.id, title: putCall.body.title }, r4 })],
  ];
  checks.push(
    ['删除确认后 DELETE 并移除卡片', !!delCall && r5.deleted && r5.cards === 3, JSON.stringify({ delCall, r5 })],
    ['计划项目通关弹轻提示，确认后打开交付物表单', completionDialogs.some(x => x.includes('项目已通关')) && completionDialogs.some(x => x.includes('交付物')) && r6.tabActive && r6.formOpen, JSON.stringify(completionDialogs)],
    ['跟踪项目详情有交付物 tab 且显示数量/视频卡片', r7.hasDelivTab && r7.tabCountBadge.includes('1') && r7.hasVideoCard && r7.cards === 1, JSON.stringify(r7)],
    ['跟踪项目文本类型隐藏 URL 且无阶段下拉', r8pre.urlHidden && r8pre.noPhaseSelect, JSON.stringify(r8pre)],
    ['跟踪项目添加文本交付物成功', textPost && textPost.body.type === 'text' && textPost.body.image === '' && r8.hasText && r8.cards === 2, JSON.stringify({ textPost: textPost && { type: textPost.body.type, image: textPost.body.image }, r8 })],
    ['跟踪项目结项弹轻提示，确认后打开交付物表单', closeDialogs.some(x => x.includes('项目已结项')) && closeDialogs.some(x => x.includes('交付物')) && r9.tabActive && r9.formOpen, JSON.stringify({ closeDialogs, r9 })],
  );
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
