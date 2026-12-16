'use strict';
// 待办重复续期清理 + 历史已完成清理（只操作 purchase_app_test）
// 用法: PURCHASE_DB_NAME=purchase_app_test node server/test/todos.test.js
process.env.PURCHASE_DB_NAME = 'purchase_app_test';
process.env.PURCHASE_SPECIAL_BUDGET = '1';

const express = require('express');
const db = require('../src/db');
const { parseJWT } = require('../src/middleware');

const U = 'todo_cleanup_test';
let passed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ok', name); }
  else { console.error('  FAIL', name, detail === undefined ? '' : '→ ' + detail); process.exitCode = 1; }
}

async function ensureCols() {
  const cols = (await db.query('SHOW COLUMNS FROM todos')).map(c => c.Field);
  if (!cols.includes('daily_times')) await db.exec('ALTER TABLE todos ADD COLUMN daily_times VARCHAR(200) NULL');
  if (!cols.includes('cancel_reason')) await db.exec('ALTER TABLE todos ADD COLUMN cancel_reason VARCHAR(500) NULL');
}
async function ensureUser(name) {
  const row = await db.one('SELECT id FROM users WHERE username = ?', [name]);
  if (row) return row.id;
  const ins = await db.exec(
    'INSERT INTO users (username, password_hash, salt, hash_version, is_admin) VALUES (?,?,?,1,0)',
    [name, '0'.repeat(64), '0'.repeat(32)]);
  return ins.insertId;
}
async function seed(uid, o) {
  const ms = o.dueMs === undefined ? null : o.dueMs;
  const r = await db.exec(
    `INSERT INTO todos (user_id,title,description,due_ms,due_iso,priority,category,status,\`repeat\`,subtasks,link_type,link_id,tags,sort_no,reminders,daily_times)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [uid, o.title, '', ms, o.dueIso || '', '中', '其他', o.status || '待办', o.repeat || '无',
      '[]', o.linkType || '无', o.linkId || '', '[]', 0, '[]', '[]']);
  return Number(r.insertId);
}
async function getRow(id) {
  return db.one('SELECT * FROM todos WHERE id = ?', [id]);
}

(async () => {
  let server = null;
  try {
    await ensureCols();
    if (!(await db.one('SELECT id FROM users LIMIT 1'))) {
      // 依赖基础表已建立；测试库由其他测试套件迁移
      throw new Error('users 表为空或未迁移');
    }
    await db.exec('DELETE FROM users WHERE username = ?', [U]);
    const uid = await ensureUser(U);
    await db.exec('DELETE FROM todos WHERE user_id = ?', [uid]);

    const app = express();
    app.use(express.json());
    app.use(parseJWT);
    app.use('/api', require('../src/routes/todos'));
    app.use((req, res) => res.status(404).json({ error: 'not_found' }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    const headers = { 'Content-Type': 'application/json', 'X-Auth-User': U };
    async function req(method, path, body) {
      const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    }

    console.log('== 重复待办完成续期 ==');
    {
      const oldId = await seed(uid, {
        title: '打卡', status: '待办', repeat: '每天',
        dueMs: Date.parse('2026-12-16T00:00:00+08:00'), dueIso: '2026-12-16T00:00:00.000Z',
      });
      const r = await req('PUT', '/api/todos', { id: 'rec_' + oldId, status: '已完成' });
      ok('完成重复待办返回 renewed=true', r.status === 200 && r.body.ok && r.body.renewed === true, JSON.stringify(r));
      const oldRow = await getRow(oldId);
      ok('旧已完成副本被删除（不再堆积）', oldRow === null, JSON.stringify(oldRow));
      const next = await db.one("SELECT * FROM todos WHERE user_id = ? AND title = '打卡' AND status = '待办'", [uid]);
      ok('生成下一条待办并顺延一天', !!next && Number(next.due_ms) === Date.parse('2026-12-17T00:00:00+08:00') && next.repeat === '每天',
        next && (next.due_ms + '/' + next.repeat));
      if (next) await db.exec('DELETE FROM todos WHERE id = ?', [next.id]);
    }
    {
      const a = await seed(uid, { title: '每周复盘', status: '待办', repeat: '每周', dueMs: Date.parse('2026-12-15T00:00:00+08:00') });
      const b = await seed(uid, { title: '每月账单', status: '进行中', repeat: '每月', dueMs: Date.parse('2026-12-01T00:00:00+08:00') });
      const r = await req('PATCH', '/api/todos', { ids: ['rec_' + a, 'rec_' + b], status: '已完成' });
      ok('批量完成返回 ok', r.status === 200 && r.body.ok === true, JSON.stringify(r));
      ok('批量完成的旧副本也被删除', (await getRow(a)) === null && (await getRow(b)) === null);
      const renews = await db.query("SELECT title,status,\`repeat\` FROM todos WHERE user_id = ? AND title IN ('每周复盘','每月账单') AND status = '待办'", [uid]);
      ok('批量完成各自续期一条', renews.length === 2, JSON.stringify(renews));
      await db.exec('DELETE FROM todos WHERE user_id = ?', [uid]);
    }

    console.log('== 清理已完成历史 ==');
    {
      const rec1 = await seed(uid, { title: '打卡', status: '已完成', repeat: '每天' });
      const rec2 = await seed(uid, { title: '打卡', status: '已完成', repeat: '每天' });
      const recActive = await seed(uid, { title: '打卡', status: '待办', repeat: '每天' });
      const recCancelled = await seed(uid, { title: '打卡', status: '已取消', repeat: '每天' });
      const normal = await seed(uid, { title: '理发', status: '已完成', repeat: '无' });
      const r = await req('POST', '/api/todos/cleanup', { mode: 'recurring' });
      ok('清理重复已完成返回删除数=2', r.status === 200 && r.body.ok && r.body.deleted === 2, JSON.stringify(r));
      ok('删除已完成重复，保留进行中/已取消/普通已完成',
        (await getRow(rec1)) === null && (await getRow(rec2)) === null &&
        !!(await getRow(recActive)) && !!(await getRow(recCancelled)) && !!(await getRow(normal)));
      await db.exec('DELETE FROM todos WHERE user_id = ?', [uid]);
    }
    {
      const order = await seed(uid, { title: '下单：裤子', status: '已完成', linkType: '采购', linkId: 'rec_5' });
      const repay = await seed(uid, { title: '第3期还款 ¥312.5', status: '已完成', linkType: '采购', linkId: 'rec_16' });
      const repayCancel = await seed(uid, { title: '第4期还款 ¥312.5', status: '已取消', linkType: '采购', linkId: 'rec_16' });
      const keepReminder = await seed(uid, { title: '明天走的时候把退货放门口', status: '已完成', linkType: '采购', linkId: 'rec_10' });
      const keepPendingOrder = await seed(uid, { title: '下单：新东西', status: '待办', linkType: '采购', linkId: 'rec_99' });
      const r = await req('POST', '/api/todos/cleanup', { mode: 'legacy_purchase' });
      ok('清理旧下单/还款返回删除数=3', r.status === 200 && r.body.ok && r.body.deleted === 3, JSON.stringify(r));
      ok('仅删除旧版自动下单/还款，保留手动关联提醒和未完成项',
        (await getRow(order)) === null && (await getRow(repay)) === null && (await getRow(repayCancel)) === null &&
        !!(await getRow(keepReminder)) && !!(await getRow(keepPendingOrder)));
      const bad = await req('POST', '/api/todos/cleanup', { mode: 'unknown' });
      ok('非法清理类型 400', bad.status === 400, JSON.stringify(bad));
      const aliasRow = await seed(uid, { title: '旧打卡', status: '已完成', repeat: '每天' });
      const alias = await req('POST', '/api/todos?action=cleanup', { mode: 'recurring' });
      ok('POST /api/todos?action=cleanup 兼容 CF 路由', alias.status === 200 && alias.body.ok && alias.body.deleted === 1 && (await getRow(aliasRow)) === null, JSON.stringify(alias));
      await db.exec('DELETE FROM todos WHERE user_id = ?', [uid]);
    }
  } catch (e) {
    console.error('FAIL 异常:', e.stack || e.message);
    process.exitCode = 1;
  } finally {
    try { await db.exec('DELETE FROM todos WHERE user_id IN (SELECT id FROM users WHERE username = ?)', [U]); } catch (e) {}
    try { await db.exec('DELETE FROM users WHERE username = ?', [U]); } catch (e) {}
    if (server) await new Promise(resolve => server.close(resolve));
    await db.pool.end();
  }
  console.log(`\n${passed} passed${process.exitCode ? '（有失败）' : ''}`);
})();
