'use strict';
// 特殊预算 v3.2.5 修复回归：删除用户清理 + 活跃用户校验 + 管理员闸门（只操作 purchase_app_test）
// 覆盖：
//   - 已删除/不存在账号的旧 JWT（X-Auth-User）访问特殊预算 → 401；
//   - 删除用户时清掉 username 维度的审批/分期/关联/事件/幂等键，但保留全局规则/快照；
//   - 非管理员不能改年度配置 / 生成快照（403），管理员可正常生成。
// 用法: PURCHASE_DB_NAME=purchase_app_test PURCHASE_SPECIAL_BUDGET=1 node server/test/special-budget-access.test.js
process.env.PURCHASE_DB_NAME = 'purchase_app_test';
process.env.PURCHASE_SPECIAL_BUDGET = '1';

const path = require('path');
const { spawnSync } = require('child_process');
const express = require('express');
const cfg = require('../src/config');
const db = require('../src/db');
const { parseJWT } = require('../src/middleware');

const U = 'sb_del_u';
const KEEP = 'sb_keep_u';
const ADMIN = 'sb_access_admin';
let passed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ok', name); }
  else { console.error('  FAIL', name, detail === undefined ? '' : '→ ' + detail); process.exitCode = 1; }
}

function migrate(script) {
  const r = spawnSync(process.execPath, [script, '--apply'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, { PURCHASE_DB_NAME: 'purchase_app_test' }),
    encoding: 'utf8', timeout: 60000,
  });
  if (r.status !== 0) throw new Error(script + ' failed: ' + ((r.stdout || '') + (r.stderr || '')));
}
async function count(table, where, params) {
  const row = await db.one(`SELECT COUNT(*) AS c FROM ${table}${where ? ' WHERE ' + where : ''}`, params || []);
  return Number(row && row.c);
}
async function ensureUser(name, isAdmin) {
  const row = await db.one('SELECT id FROM users WHERE username = ?', [name]);
  if (row) {
    if (isAdmin) await db.exec('UPDATE users SET is_admin = 1 WHERE username = ?', [name]);
    return row.id;
  }
  const ins = await db.exec(
    'INSERT INTO users (username, password_hash, salt, hash_version, is_admin) VALUES (?,?,?,1,?)',
    [name, '0'.repeat(64), '0'.repeat(32), isAdmin ? 1 : 0]);
  return ins.insertId;
}
async function seedApproval(username, amount) {
  const stamp = Date.now() + Math.random().toString(36).slice(2, 7);
  const r = await db.exec(
    `INSERT INTO special_budget_approvals
       (approval_no, username, type, purpose, requested_amount, approved_amount, status, rule_version, applied_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    ['SBDEL' + stamp.slice(-12), username, 'normal', '删除清理测试', amount, amount, 'approved', '2026-v1',
      '2026-12-01 10:00:00']);
  const id = Number(r.insertId);
  const s = await db.exec(
    `INSERT INTO special_budget_schedules (approval_id, seq, due_date, year, month, amount, status, paid_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [id, 1, '2026-12-31', 2026, 12, amount, 'paid', '2026-12-10 12:00:00']);
  await db.exec(
    `INSERT INTO special_budget_events (approval_id, schedule_id, event_type, amount, actor, at)
     VALUES (?,?,?,?,?,?)`,
    [id, s.insertId, 'pay', amount, username, '2026-12-10 12:00:00']);
  await db.exec(
    `INSERT INTO special_budget_idempotency
       (username, scope, idem_key, request_hash, status_code, response_json)
     VALUES (?,?,?,?,?,?)`,
    [username, 'test.scope', 'key-' + stamp.slice(-12), 'a'.repeat(64), 200, '{"ok":true}']);
  return { approvalId: id, scheduleId: Number(s.insertId) };
}

(async () => {
  if (!cfg.SERVICE_TOKEN) { console.error('FAIL 缺少 SERVICE_TOKEN'); process.exit(1); }
  let server = null;
  try {
    migrate('scripts/migrate-special-budget.js');
    migrate('scripts/migrate-special-budget-v321.js');
    for (const t of ['special_budget_idempotency', 'special_budget_events', 'special_budget_schedules',
      'special_budget_links', 'special_budget_approvals', 'special_budget_snapshots']) {
      await db.exec(`DELETE FROM ${t}`);
    }
    await db.exec('DELETE FROM users WHERE username IN (?,?,?)', [U, KEEP, ADMIN]);
    const uid = await ensureUser(U, false);
    const keepId = await ensureUser(KEEP, false);
    await ensureUser(ADMIN, true);

    const target = await seedApproval(U, 300);
    const kept = await seedApproval(KEEP, 200);

    // 全局审计事件（无 approval_id，如 config_update）：删除用户时必须保留事件，
    // 且 actor / before.after 里的 changed_by / 规则表 changed_by 全部匿名化。
    await db.exec(
      `INSERT INTO special_budget_events
         (approval_id, event_type, amount, actor, at, reason, before_json, after_json)
       VALUES (NULL, 'config_update', NULL, ?, '2026-12-01 09:00:00', ?, ?, ?)`,
      [U, '全局审计匿名测试 ' + U + ' 与 sb_del_ux 共存',
        JSON.stringify({ year: 2026, changed_by: U }),
        JSON.stringify({ year: 2026, config: { changed_by: U }, floor: 1000 })]);
    const anonRule = await db.exec(
      `INSERT INTO special_budget_rules
         (year, annual_cap, monthly_regular_cap, saturday_rate, large_threshold, cross_year_allowed,
          effective_from, effective_to, rule_version, changed_by, change_reason)
       VALUES (2099, 1000, 800, 0.1, 800, 1, '2099-01-01 00:00:00', NULL, '2099-v1', ?, ?)`,
      [U, '删除匿名测试 ' + U + ' 与 sb_del_ux 共存']);

    // 目标用户的采购单/需求/关联（验证按 order_id 的兜底清理）
    const need = await db.exec(
      'INSERT INTO purchase_needs (user_id, name, status, category) VALUES (?,?,?,?)',
      [uid, '删除清理需求', '已定点', '其他']);
    const order = await db.exec(
      `INSERT INTO purchase_orders
         (user_id, need_id, role, qty, price_paid, status, date_ms, budget_type, special_approval_id)
       VALUES (?,?, 'formal', 1, 300, '已下单', ?, 'special', ?)`,
      [uid, need.insertId, Date.parse('2026-12-10T10:00:00+08:00'), target.approvalId]);
    await db.exec(
      `INSERT INTO special_budget_links
         (approval_id, order_id, link_type, linked_amount, status, linked_at)
       VALUES (?,?,?,?, 'active', ?)`,
      [target.approvalId, order.insertId, 'order', 300, '2026-12-10 10:00:00']);

    const rulesBefore = await count('special_budget_rules');
    const snapBefore = await count('special_budget_snapshots');

    const app = express();
    app.use('/api', (req, res, next) => {
      if (req.headers['x-service-token'] !== cfg.SERVICE_TOKEN) return res.status(403).json({ error: 'forbidden' });
      next();
    });
    app.use(express.json({ limit: '8mb' }));
    app.use(parseJWT);
    app.use('/api', require('../src/routes/auth'));
    app.use('/api', require('../src/routes/special-budget'));
    app.use((req, res) => res.status(404).json({ error: 'not_found' }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;

    async function req(method, p, opts) {
      const o = opts || {};
      const headers = { 'Content-Type': 'application/json', 'X-Service-Token': cfg.SERVICE_TOKEN };
      if (o.auth !== false) headers['X-Auth-User'] = o.user || U;
      if (o.key) headers['Idempotency-Key'] = o.key;
      const r = await fetch(base + p, {
        method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
      let data = null;
      try { data = await r.json(); } catch (e) {}
      return { status: r.status, data };
    }

    // ---- 活跃用户校验 ----
    let r = await req('GET', '/api/special-budget/summary?year=2026&month=12');
    ok('活跃用户可正常读汇总', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));
    ok('普通用户 summary.is_admin=false', r.data.is_admin === false, String(r.data.is_admin));
    r = await req('GET', '/api/special-budget/summary?year=2026&month=12', { user: 'sb_ghost_user' });
    ok('不存在账号（旧 JWT 场景）→ 401', r.status === 401, JSON.stringify(r.data));

    // ---- whoami：权限与年度配置解耦（P1-1 回归） ----
    r = await req('GET', '/api/special-budget/whoami');
    ok('whoami 普通用户 is_admin=false', r.status === 200 && r.data.ok === true && r.data.is_admin === false,
      JSON.stringify(r.data));
    r = await req('GET', '/api/special-budget/whoami', { user: ADMIN });
    ok('whoami 管理员 is_admin=true', r.status === 200 && r.data.is_admin === true, JSON.stringify(r.data));
    r = await req('GET', '/api/special-budget/summary?year=2028&month=12', { user: ADMIN });
    ok('未配置年份 summary → 404 CONFIG_MISSING', r.status === 404 && r.data.error === 'CONFIG_MISSING',
      JSON.stringify(r.data));
    r = await req('GET', '/api/special-budget/whoami', { user: ADMIN });
    ok('未配置年份不影响 whoami 管理员身份', r.status === 200 && r.data.is_admin === true, JSON.stringify(r.data));
    r = await req('GET', '/api/special-budget/whoami', { user: 'sb_ghost_user' });
    ok('不存在账号 whoami → 401', r.status === 401, JSON.stringify(r.data));
    r = await req('POST', '/api/special-budget/approvals', {
      user: 'sb_ghost_user', key: 'ghost-write-1', body: { type: 'normal', amount: 100, purpose: 'x' },
    });
    ok('不存在账号不能提交申请 → 401', r.status === 401, JSON.stringify(r.data));

    // ---- 管理员闸门 ----
    r = await req('PUT', '/api/special-budget/config', {
      key: 'acc-cfg-nonadmin', body: { year: 2026, annualCap: 1200, reason: '非管理员', secondConfirm: true },
    });
    ok('非管理员改配置 → 403 FORBIDDEN', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
    r = await req('POST', '/api/special-budget/snapshots', {
      key: 'acc-snap-nonadmin', body: { year: 2026, month: 12 },
    });
    ok('非管理员生成快照 → 403 FORBIDDEN', r.status === 403 && r.data.error === 'FORBIDDEN', JSON.stringify(r.data));
    r = await req('POST', '/api/special-budget/snapshots', {
      user: ADMIN, key: 'acc-snap-admin', body: { year: 2026, month: 11 },
    });
    ok('管理员生成快照 → 200', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));

    // ---- 删除用户 ----
    // 既有管理动作仍按字面用户名 'admin' 鉴权（本次不改历史契约）
    r = await req('POST', '/api/auth?action=delete-user', {
      user: 'admin', body: { username: U },
    });
    ok('管理员删除用户 → 200', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));

    ok('目标用户审批单已清理', await count('special_budget_approvals', 'username = ?', [U]) === 0);
    ok('目标用户分期已清理', await count('special_budget_schedules', 'approval_id = ?', [target.approvalId]) === 0);
    ok('目标用户关联已清理', await count('special_budget_links', 'approval_id = ?', [target.approvalId]) === 0);
    ok('目标用户事件已清理', await count('special_budget_events', 'approval_id = ?', [target.approvalId]) === 0);
    ok('目标用户幂等键已清理', await count('special_budget_idempotency', 'username = ?', [U]) === 0);
    ok('全局审计事件保留且 actor 已匿名',
      await count('special_budget_events', "approval_id IS NULL AND reason LIKE '全局审计匿名测试%' AND actor = '已删除用户'") === 1,
      'expected 1 anonymized global event');
    const anonJson = await db.one(
      `SELECT reason,
              JSON_UNQUOTE(JSON_EXTRACT(before_json, '$.changed_by')) AS before_by,
              JSON_UNQUOTE(JSON_EXTRACT(after_json, '$.config.changed_by')) AS after_by
         FROM special_budget_events WHERE reason LIKE '全局审计匿名测试%' LIMIT 1`);
    ok('配置审计 payload 的 changed_by 已匿名',
      anonJson && anonJson.before_by === '已删除用户' && anonJson.after_by === '已删除用户',
      JSON.stringify(anonJson));
    // 词边界：admin 不能把 administrator / sb_del_ux 里的子串误伤。
    const boundaryU = new RegExp('(?<![A-Za-z0-9_])' + U + '(?![A-Za-z0-9_])');
    ok('全局事件 reason 词边界匿名且保留 sb_del_ux',
      anonJson && !boundaryU.test(anonJson.reason) &&
      String(anonJson.reason).includes('sb_del_ux') &&
      String(anonJson.reason).includes('已删除用户'),
      JSON.stringify(anonJson && anonJson.reason));
    const anonRuleRow = await db.one(
      'SELECT changed_by, change_reason FROM special_budget_rules WHERE year = 2099 AND rule_version = ?', ['2099-v1']);
    ok('年度规则 changed_by 已匿名', anonRuleRow && anonRuleRow.changed_by === '已删除用户',
      JSON.stringify(anonRuleRow));
    ok('年度规则 change_reason 词边界匿名且保留 sb_del_ux',
      anonRuleRow && !boundaryU.test(anonRuleRow.change_reason) &&
      String(anonRuleRow.change_reason).includes('sb_del_ux') &&
      String(anonRuleRow.change_reason).includes('已删除用户'),
      JSON.stringify(anonRuleRow && anonRuleRow.change_reason));
    ok('目标用户采购单已清理', await count('purchase_orders', 'user_id = ?', [uid]) === 0);
    ok('目标用户需求已清理', await count('purchase_needs', 'user_id = ?', [uid]) === 0);

    ok('其他用户审批保留', await count('special_budget_approvals', 'username = ?', [KEEP]) === 1);
    ok('其他用户分期保留', await count('special_budget_schedules', 'approval_id = ?', [kept.approvalId]) === 1);
    ok('全局年度规则保留', await count('special_budget_rules') === rulesBefore);
    ok('全局快照保留（删除用户不删快照）', await count('special_budget_snapshots') === snapBefore + 1,
      `before=${snapBefore}`);

    r = await req('GET', '/api/special-budget/summary?year=2026&month=12');
    ok('删除后旧身份访问 → 401', r.status === 401, JSON.stringify(r.data));
    r = await req('GET', '/api/special-budget/summary?year=2026&month=12', { user: KEEP });
    ok('其他用户不受影响', r.status === 200 && r.data.ok === true, JSON.stringify(r.data));

    await db.exec('DELETE FROM purchase_orders WHERE user_id = ?', [keepId]);
  } catch (e) {
    console.error('FAIL', e && (e.stack || e.message));
    process.exitCode = 1;
  } finally {
    try {
      for (const name of [U, KEEP]) {
        const rows = await db.query('SELECT id FROM special_budget_approvals WHERE username = ?', [name]);
        for (const row of rows) {
          await db.exec('DELETE FROM special_budget_events WHERE approval_id = ?', [row.id]);
          await db.exec('DELETE FROM special_budget_schedules WHERE approval_id = ?', [row.id]);
          await db.exec('DELETE FROM special_budget_links WHERE approval_id = ?', [row.id]);
        }
        await db.exec('DELETE FROM special_budget_approvals WHERE username = ?', [name]);
        await db.exec('DELETE FROM special_budget_idempotency WHERE username = ?', [name]);
      }
      await db.exec('DELETE FROM special_budget_snapshots');
      await db.exec("DELETE FROM special_budget_events WHERE approval_id IS NULL AND reason LIKE '全局审计匿名测试%'");
      await db.exec("DELETE FROM special_budget_rules WHERE year = 2099 AND change_reason LIKE '删除匿名测试%'");
      await db.exec('DELETE FROM users WHERE username IN (?,?,?)', [U, KEEP, ADMIN]);
    } catch (e) { console.error('cleanup failed:', e.message); }
    if (server) await new Promise(resolve => server.close(resolve));
    await db.pool.end().catch(() => {});
  }
  console.log('\n' + (process.exitCode ? 'FAILED' : 'PASSED') + ' · ' + passed + ' assertions');
})();
