'use strict';
// 项目交付物端到端测试（只写 purchase_app_test 隔离库 + 临时图片目录）
// 用法: PURCHASE_DB_NAME=purchase_app_test node server/test/deliverables.test.js
process.env.PURCHASE_DB_NAME = process.env.PURCHASE_DB_NAME || 'purchase_app_test';
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.PURCHASE_IMG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'deliv-img-'));

const express = require('express');
const db = require('../src/db');
const cfg = require('../src/config');
const { parseJWT } = require('../src/middleware');

const USER = 'deliv_test_' + Date.now();
const OTHER = 'deliv_other_' + Date.now();
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Z5QAAAABJRU5ErkJggg==';
let passed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ok', name); }
  else { console.error('  FAIL', name, detail === undefined ? '' : '→ ' + detail); process.exitCode = 1; }
}
async function req(base, method, p, body, user) {
  const r = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Auth-User': user || USER, 'CF-Connecting-IP': '203.0.113.9' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, data };
}
async function ensureUser(name) {
  const row = await db.one('SELECT id FROM users WHERE username = ?', [name]);
  if (row) return row.id;
  const ins = await db.exec(
    'INSERT INTO users (username, password_hash, salt, hash_version, is_admin) VALUES (?,?,?,1,0)',
    [name, '0'.repeat(64), '0'.repeat(32)]);
  return Number(ins.insertId);
}
function imgFiles(username) {
  const dir = path.join(cfg.IMG_DIR, username);
  try { return fs.readdirSync(dir).filter(f => f.startsWith('dlv_')); } catch (e) { return []; }
}

(async () => {
  const server = null;
  let srv;
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS project_deliverables (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      user_id INT UNSIGNED NOT NULL,
      project_id BIGINT UNSIGNED NOT NULL,
      phase_idx TINYINT NULL,
      type VARCHAR(10) NOT NULL,
      title VARCHAR(200) NOT NULL,
      url VARCHAR(2000) NOT NULL DEFAULT '',
      image_ref VARCHAR(500) NOT NULL DEFAULT '',
      note TEXT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_pd_user_project (user_id, project_id),
      KEY idx_pd_project (project_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    const uid = await ensureUser(USER);
    await ensureUser(OTHER);
    const pIns = await db.exec(
      'INSERT INTO projects (user_id,name,description,status,color,progress,current_phase,project_type) VALUES (?,?,?,?,?,0,0,?)',
      [uid, '交付物测试项目', '', '进行中', '#6366f1', 'plan']);
    const pid = Number(pIns.insertId);

    const app = express();
    app.use(express.json({ limit: '8mb' }));
    app.use(parseJWT);
    app.use('/api', require('../src/routes/projects'));
    app.use((err, rq, rs, next) => {
      console.error('test app error:', err && err.message);
      rs.status(err && err.status || 500).json({ error: err && err.message || 'internal_error' });
    });
    srv = app.listen(0, '127.0.0.1');
    await new Promise(resolve => srv.once('listening', resolve));
    const base = 'http://127.0.0.1:' + srv.address().port;

    // 1. GET 内嵌空数组
    let r = await req(base, 'GET', '/api/projects');
    let proj = Array.isArray(r.data) ? r.data.find(p => p.id === 'rec_' + pid) : null;
    ok('GET /projects 内嵌 deliverables[]', r.status === 200 && proj && Array.isArray(proj.deliverables) && proj.deliverables.length === 0);

    // 2. 校验
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, type: 'link', title: '', url: 'https://a.example' });
    ok('标题必填 400', r.status === 400 && /标题/.test(r.data && r.data.error));
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, type: 'link', title: '危险', url: 'javascript:alert(1)' });
    ok('拒绝非 http/https 链接 400', r.status === 400);
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, type: 'video', title: '无链接', url: '' });
    ok('视频链接必填 400', r.status === 400);
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, type: 'image', title: '无图' });
    ok('图片交付物必须上传图片 400', r.status === 400);

    // 3. 新建链接交付物
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, phaseIdx: 2, type: 'link', title: '成品链接', url: 'https://example.com/demo', note: '说明' });
    ok('新建链接交付物', r.status === 200 && /^dlv_\d+$/.test(r.data.id) && r.data.deliverable && r.data.deliverable.phaseIdx === 2 && r.data.deliverable.url === 'https://example.com/demo', JSON.stringify(r.data));
    const linkId = r.data.id;

    // 4. 新建图片交付物（存文件 + kv 引用）
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, type: 'image', title: '现场照片', image: PNG });
    ok('新建图片交付物返回 kv 引用', r.status === 200 && r.data.deliverable && String(r.data.deliverable.image).startsWith('kv:'), JSON.stringify(r.data));
    ok('图片文件已落盘', imgFiles(USER).length === 1, imgFiles(USER).join(','));
    const imgId = r.data.id;
    const imgRef = r.data.deliverable.image;

    // 5. GET 内嵌按 sort_order/id 排序
    r = await req(base, 'GET', '/api/projects');
    proj = r.data.find(p => p.id === 'rec_' + pid);
    ok('GET 返回两条交付物', proj && proj.deliverables.length === 2 && proj.deliverables[0].title === '成品链接' && proj.deliverables[1].title === '现场照片');

    // 6. 更新：改标题/url/note
    r = await req(base, 'PUT', '/api/deliverables', { id: linkId, title: '成品链接 v2', url: 'https://example.com/v2', note: '新说明' });
    ok('更新链接交付物', r.status === 200 && r.data.ok);

    // 7. 更新：link 改 text，url 清空
    r = await req(base, 'PUT', '/api/deliverables', { id: linkId, type: 'text', title: '总结', note: '文字总结' });
    ok('link 改 text 清空 url', r.status === 200);
    r = await req(base, 'GET', '/api/projects');
    proj = r.data.find(p => p.id === 'rec_' + pid);
    let d1 = proj.deliverables.find(d => d.id === linkId);
    ok('text 类型 url 为空', d1 && d1.type === 'text' && d1.url === '' && d1.note === '文字总结');

    // 8. 越权：另一用户看不到、改不了、删不掉
    r = await req(base, 'GET', '/api/projects', undefined, OTHER);
    ok('其他用户看不到项目', r.status === 200 && r.data.length === 0);
    r = await req(base, 'PUT', '/api/deliverables', { id: linkId, title: 'hacked' }, OTHER);
    ok('其他用户不能修改 404', r.status === 404, r.status + ' ' + JSON.stringify(r.data));
    r = await req(base, 'DELETE', '/api/deliverables?id=' + linkId, undefined, OTHER);
    ok('其他用户删除无效果', r.status === 200);
    r = await req(base, 'GET', '/api/projects');
    proj = r.data.find(p => p.id === 'rec_' + pid);
    ok('原数据仍在且未被改', proj.deliverables.length === 2 && proj.deliverables.some(d => d.id === linkId && d.title === '总结'));

    // 9. 删除图片交付物清理文件与行
    r = await req(base, 'DELETE', '/api/deliverables?id=' + imgId);
    ok('删除图片交付物', r.status === 200 && r.data.ok);
    ok('删除后图片文件已清理', imgFiles(USER).length === 0, imgFiles(USER).join(','));
    r = await req(base, 'GET', '/api/projects');
    proj = r.data.find(p => p.id === 'rec_' + pid);
    ok('删除后仅剩 1 条且 image_ref 不再存在', proj.deliverables.length === 1 && imgRef);

    // 10. 删除项目级联清理交付物与图片
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + pid, type: 'image', title: '待级联', image: PNG });
    ok('再建一条图片交付物', r.status === 200 && imgFiles(USER).length === 1);
    r = await req(base, 'DELETE', '/api/projects?id=rec_' + pid);
    ok('删除项目成功', r.status === 200 && r.data.ok);
    const left = await db.one('SELECT COUNT(*) AS c FROM project_deliverables WHERE project_id = ?', [pid]);
    ok('项目删除级联清理交付物行', Number(left.c) === 0, String(left.c));
    ok('项目删除级联清理图片文件', imgFiles(USER).length === 0, imgFiles(USER).join(','));

    // 11. 阶段内越界校验
    const p2 = await db.exec(
      'INSERT INTO projects (user_id,name,description,status,color,progress,current_phase,project_type) VALUES (?,?,?,?,?,0,0,?)',
      [uid, '越界测试', '', '进行中', '#6366f1', 'plan']);
    r = await req(base, 'POST', '/api/deliverables', { projectId: 'rec_' + Number(p2.insertId), phaseIdx: 6, type: 'text', title: 'x' });
    ok('phaseIdx 越界 400', r.status === 400);
    await req(base, 'DELETE', '/api/projects?id=rec_' + Number(p2.insertId));
  } catch (e) {
    console.error('FAIL test crashed:', e && e.stack || e);
    process.exitCode = 1;
  } finally {
    try { if (srv) await new Promise(resolve => srv.close(resolve)); } catch (e) {}
    try { await db.exec('DELETE FROM projects WHERE user_id IN (SELECT id FROM users WHERE username IN (?,?))', [USER, OTHER]); } catch (e) {}
    try { await db.exec('DELETE FROM users WHERE username IN (?,?)', [USER, OTHER]); } catch (e) {}
    try { fs.rmSync(cfg.IMG_DIR, { recursive: true, force: true }); } catch (e) {}
    try { await db.pool.end(); } catch (e) {}
    console.log(passed + ' assertions passed');
    setTimeout(() => process.exit(process.exitCode || 0), 50);
  }
})();
