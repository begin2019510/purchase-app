'use strict';
// /api/auth?action=... 全量镜像 CF functions/api/auth.js 的请求/响应契约
const crypto = require('crypto');
const util = require('util');
const express = require('express');
const cfg = require('../config');
const db = require('../db');
const { createJWT, verifyJWT } = require('../jwt');
const H = require('../lib/helpers');

const router = express.Router();

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function genSalt() { return crypto.randomBytes(16).toString('hex'); }
// v2: PBKDF2-SHA256 100k。必须用异步——Sync 会卡住 2 核低内存机上的整个 purchase-server。
// 本机 Node 的 crypto 模块没有 crypto.promises（promises 属性被裁掉），用 util.promisify 包装回调版。
// 版本号统一 Number()：MySQL 偶发把 TINYINT 读成字符串 "2" 时，严格 === 会退回 SHA-256 校验导致锁死。
const pbkdf2Async = util.promisify(crypto.pbkdf2);
async function hashPwd(password, salt, ver) {
  if (Number(ver) === 2) {
    const buf = await pbkdf2Async(password, salt, 100000, 32, 'sha256');
    return buf.toString('hex');
  }
  return sha256(salt + password);
}
function newInviteCode() {
  return 'inv_' + Array.from(crypto.randomBytes(6)).map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

async function getUser(username) {
  return db.one('SELECT * FROM users WHERE username = ?', [username]);
}
// 只校验、不消费；动态邀请码的 used 置位放在注册事务里原子完成
async function validateInvite(code) {
  const envCodes = (cfg.INVITE_CODES || '').split(',').map(c => c.trim()).filter(Boolean);
  if (envCodes.includes(code)) return { valid: true, type: 'env' };
  const row = await db.one('SELECT * FROM invites WHERE code = ? AND used = 0', [code]);
  if (row) return { valid: true, type: 'dynamic', rowId: row.id };
  return { valid: false };
}
function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
// ===== work-mode-mcp 内部口（改密联动 / App 发安装链接）=====
// 密钥边界：只读 server.env 的 WORK_*，不读 work 侧 .env；失败不阻断主流程。
async function workMcpFetch(pathname, body, timeoutMs = 3000) {
  const base = String(cfg.WORK_MCP_BASE || 'http://127.0.0.1:3110').replace(/\/+$/, '');
  const token = cfg.WORK_INTERNAL_TOKEN || '';
  if (!token) throw new Error('WORK_INTERNAL_TOKEN 未配置');
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Work-Internal': token },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
  return data;
}

async function revokeWorkModeUser(username) {
  if (!cfg.WORK_INTERNAL_TOKEN) {
    console.error('work-mode revoke skipped: WORK_INTERNAL_TOKEN empty');
    return null;
  }
  try {
    return await workMcpFetch('/internal/revoke-user', { username });
  } catch (e) {
    // 改密/删用户本身必须成功；work 不可达只记日志，可手动 revoke-user 兜底
    console.error('work-mode revoke-user failed:', username, e.message);
    return null;
  }
}

async function issueTokens(userId, username) {
  const token = createJWT({ username }, cfg.JWT_SECRET, 24);
  const refreshToken = crypto.randomUUID();
  await db.exec('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES (?,?, DATE_ADD(NOW(), INTERVAL 30 DAY))',
    [userId, sha256(refreshToken)]);
  return { token, refreshToken };
}

// ---- 登录限流（15 分钟 5 次，镜像 CF）----
async function rateCheck(ip) {
  const row = await db.one('SELECT times FROM login_fails WHERE ip = ?', [ip]);
  const now = Date.now();
  const raw = row && row.times;
  // mysql2 会把 JSON 列直接解析成数组；字符串则是旧数据/兼容路径
  let parsed = [];
  if (Array.isArray(raw)) parsed = raw;
  else if (typeof raw === 'string') { try { parsed = JSON.parse(raw); } catch (e) {} }
  const recent = Array.isArray(parsed) ? parsed.filter(t => Number(t) && now - Number(t) < 900000) : [];
  if (recent.length >= 5) {
    const waitSec = Math.ceil((Math.min(...recent) + 900000 - now) / 1000);
    return { blocked: true, waitSec, recent };
  }
  return { blocked: false, recent };
}
async function rateRecord(ip, recent) {
  const next = [...(recent || []), Date.now()].filter(t => Date.now() - t < 900000);
  await db.exec('INSERT INTO login_fails (ip, times) VALUES (?,?) ON DUPLICATE KEY UPDATE times = VALUES(times)',
    [ip, JSON.stringify(next)]);
}

// 局部解析 JWT（不强制）：verify/管理员动作使用
router.use('/auth', (req, res, next) => {
  req.user = null;
  // 本路由在 X-Service-Token 闸之后挂载：CF 已验过 JWT，用 X-Auth-User 转发身份（管理员动作依赖它）
  const xu = req.headers['x-auth-user'];
  if (xu) { req.user = { username: String(xu) }; return next(); }
  const h = req.headers.authorization;
  if (h && h.startsWith('Bearer ')) {
    const p = verifyJWT(h.replace('Bearer ', ''), cfg.JWT_SECRET);
    if (p) req.user = p;
  }
  next();
});

// CF 原实现接受任意 method（verify/list-* 走 GET，register/login 走 POST）
router.all('/auth', async (req, res, next) => {
  try {
    const action = req.query.action;
    const body = req.body || {};
    const ip = (req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown');

    if (action === 'register') {
      const { username, password, inviteCode } = body;
      if (typeof username !== 'string' || typeof password !== 'string' || typeof inviteCode !== 'string' ||
          !username || !password || !inviteCode) return res.json({ error: '请填写用户名、密码和邀请码' });
      if (username.length < 3 || username.length > 20) return res.json({ error: '用户名3-20个字符' });
      // 用户名会进图片目录名，限制为安全字符，避免注册成功后上传图片报 500
      if (!/^[A-Za-z0-9_一-龥.-]{3,20}$/.test(username)) return res.json({ error: '用户名只能包含中文、字母、数字、下划线、点和短横线' });
      if (password.length < 6 || password.length > 128) return res.json({ error: '密码需为6-128位' });
      if (username.toLowerCase() === 'admin') return res.json({ error: '不能使用保留用户名' });
      if (await getUser(username)) return res.json({ error: '用户名已存在' });
      const inv = await validateInvite(inviteCode);
      if (!inv.valid) return res.json({ error: '邀请码无效或已被使用' });
      const salt = genSalt();
      const hash = await hashPwd(password, salt, 2);
      const conn = await db.pool.getConnection();
      let uid;
      try {
        await conn.beginTransaction();
        if (inv.type === 'dynamic') {
          // 原子消费邀请码：并发下只有一个请求能 affectedRows=1
          const [up] = await conn.query('UPDATE invites SET used = 1, used_at = NOW() WHERE id = ? AND used = 0', [inv.rowId]);
          if (!up.affectedRows) { await conn.rollback(); return res.json({ error: '邀请码无效或已被使用' }); }
        }
        const [r] = await conn.query('INSERT INTO users (username, password_hash, salt, hash_version, invite_code, invite_type) VALUES (?,?,?,?,?,?)',
          [username, hash, salt, 2, inviteCode, inv.type]);
        await conn.commit();
        uid = r.insertId;
      } catch (e) {
        try { await conn.rollback(); } catch (x) {}
        if (e && e.code === 'ER_DUP_ENTRY') return res.json({ error: '用户名已存在' });
        throw e;
      } finally { conn.release(); }
      const t = await issueTokens(uid, username);
      await H.logOp(username, 'register', '注册成功（邀请码: ' + inv.type + '）', ip);
      return res.json({ ok: true, token: t.token, refreshToken: t.refreshToken, username });
    }

    if (action === 'login') {
      const { username, password } = body;
      if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) return res.json({ error: '请输入用户名和密码' });
      const rl = await rateCheck(ip);
      if (rl.blocked) {
        await H.logOp(username, 'login_blocked', '登录限流触发（IP: ' + ip + '）', ip);
        return res.status(429).json({ error: `登录尝试过多，请 ${rl.waitSec} 秒后重试` });
      }
      const user = await getUser(username);
      if (!user) { await rateRecord(ip, rl.recent); return res.status(401).json({ error: '用户名或密码错误' }); }
      const hash = await hashPwd(password, user.salt, user.hash_version);
      if (!safeEqual(hash, user.password_hash)) { await rateRecord(ip, rl.recent); return res.status(401).json({ error: '用户名或密码错误' }); }
      // 成功登录后把 v1（SHA-256）静默升到 v2。升级失败只记日志，绝不能让正确密码的登录 500。
      if (Number(user.hash_version) !== 2) {
        try {
          const upgraded = await hashPwd(password, user.salt, 2);
          await db.exec(
            'UPDATE users SET password_hash = ?, hash_version = 2 WHERE id = ? AND hash_version = ? AND hash_version <> 2',
            [upgraded, user.id, Number(user.hash_version)]
          );
        } catch (upErr) {
          console.error('password hash upgrade failed:', upErr.message);
        }
      }
      await db.exec('DELETE FROM login_fails WHERE ip = ?', [ip]);
      const t = await issueTokens(user.id, username);
      await H.logOp(username, 'login', '登录成功', ip);
      return res.json({ ok: true, token: t.token, refreshToken: t.refreshToken, username });
    }

    if (action === 'verify') {
      const payload = req.user || {};
      if (!payload.username) return res.status(401).json({ error: '未登录' });
      return res.json({ ok: true, username: payload.username });
    }

    // ===== 修改密码 =====
    // 需已登录 + 验当前密码；换新 salt 并升到 hash_version=2。
    // 成功后吊销该用户全部 refresh token（其它设备/Agent 立刻失效），再换发一对给当前会话。
    if (action === 'change-password') {
      const payload = req.user || {};
      if (!payload.username) return res.status(401).json({ error: '未登录' });
      const { oldPassword, newPassword } = body;
      if (typeof oldPassword !== 'string' || typeof newPassword !== 'string' || !oldPassword || !newPassword) {
        return res.json({ error: '请输入当前密码和新密码' });
      }
      if (newPassword.length < 6 || newPassword.length > 128) return res.json({ error: '新密码需为6-128位' });
      if (newPassword === oldPassword) return res.json({ error: '新密码不能与当前密码相同' });
      // 与登录共用 15 分钟 5 次限流，防爆破当前密码
      const rl = await rateCheck(ip);
      if (rl.blocked) {
        await H.logOp(payload.username, 'change_password_blocked', '改密限流触发（IP: ' + ip + '）', ip);
        return res.status(429).json({ error: `尝试过多，请 ${rl.waitSec} 秒后重试` });
      }
      const user = await getUser(payload.username);
      if (!user) return res.status(401).json({ error: '账号不存在' });
      const hash = await hashPwd(oldPassword, user.salt, user.hash_version);
      if (!safeEqual(hash, user.password_hash)) {
        await rateRecord(ip, rl.recent);
        await H.logOp(payload.username, 'change_password_fail', '改密：当前密码错误', ip);
        return res.status(401).json({ error: '当前密码错误' });
      }
      const salt = genSalt();
      const newHash = await hashPwd(newPassword, salt, 2);
      await db.exec('UPDATE users SET password_hash = ?, salt = ?, hash_version = 2 WHERE id = ?', [newHash, salt, user.id]);
      // 吊销全部 refresh（含其它浏览器与 MCP Agent 安装），改密后需重新登录/重新授权
      await db.exec('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ? AND revoked = 0', [user.id]);
      await db.exec('DELETE FROM login_fails WHERE ip = ?', [ip]);
      const t = await issueTokens(user.id, user.username);
      await H.logOp(user.username, 'change_password', '修改密码', ip);
      // 对齐「改密后 MCP 立即失效」：同步吊销 work-mode 绑定该用户 OAuth client（失败不阻断）
      await revokeWorkModeUser(user.username);
      return res.json({ ok: true, token: t.token, refreshToken: t.refreshToken, username: user.username });
    }

    // ===== Agent 一次性安装链接 =====
    // 生成：必须已登录；只返回明文票据一次，DB 只存哈希，10 分钟有效。
    if (action === 'agent-ticket') {
      const payload = req.user || {};
      if (!payload.username) return res.status(401).json({ error: '未登录' });
      const user = await getUser(payload.username);
      if (!user) return res.status(401).json({ error: '账号不存在' });
      const ticket = crypto.randomBytes(32).toString('base64url');
      const hash = sha256(ticket);
      // 同一账号只保留最新一条未使用的链接，避免旧链接继续有效
      await db.exec('UPDATE agent_tickets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL', [user.id]);
      await db.exec(
        'INSERT INTO agent_tickets (user_id, ticket_hash, expires_at, ip) VALUES (?,?,DATE_ADD(NOW(), INTERVAL 10 MINUTE),?)',
        [user.id, hash, ip]);
      const row = await db.one('SELECT expires_at FROM agent_tickets WHERE ticket_hash = ?', [hash]);
      await H.logOp(user.username, 'agent_ticket', '生成一次性 Agent 安装链接', ip);
      return res.json({ ok: true, ticket, expiresAt: row ? new Date(row.expires_at).toISOString() : null });
    }

    // 兑换：无需密码，凭一次性票据换取该安装实例独立的 refresh token。
    // 更新语句原子消费票据，并发请求只有一个能成功。
    if (action === 'agent-exchange') {
      const ticket = body.ticket;
      if (typeof ticket !== 'string' || ticket.length < 20 || ticket.length > 200) {
        return res.status(400).json({ error: '安装链接无效' });
      }
      const hash = sha256(ticket);
      const up = await db.exec(
        'UPDATE agent_tickets SET used_at = NOW(), ip = ? WHERE ticket_hash = ? AND used_at IS NULL AND expires_at > NOW()',
        [ip, hash]);
      if (!up.affectedRows) return res.status(401).json({ error: '安装链接无效、已过期或已被使用' });
      const row = await db.one(
        'SELECT t.user_id, u.username FROM agent_tickets t JOIN users u ON u.id = t.user_id WHERE t.ticket_hash = ?',
        [hash]);
      if (!row) return res.status(401).json({ error: '账号不存在或已删除' });
      const t = await issueTokens(row.user_id, row.username);
      await H.logOp(row.username, 'agent_install', '通过一次性安装链接授权 Agent', ip);
      return res.json({ ok: true, token: t.token, refreshToken: t.refreshToken, username: row.username });
    }

    // ===== work-mode（工作模式 MCP）一次性安装链接 =====
    // 登录用户生成 → purchase-server 调 work-mode /internal/link（票据绑 username）
    // 外部 agent 打开 https://work.121212121.top/agent#t=… 完成 OAuth；改密/删用户会 revoke-user
    if (action === 'work-mode-ticket') {
      const payload = req.user || {};
      if (!payload.username) return res.status(401).json({ error: '未登录' });
      const user = await getUser(payload.username);
      if (!user) return res.status(401).json({ error: '账号不存在' });
      if (!cfg.WORK_INTERNAL_TOKEN) {
        return res.status(503).json({ error: 'work_mcp_unavailable', message: '工作模式未配置（WORK_INTERNAL_TOKEN）' });
      }
      let out;
      try {
        out = await workMcpFetch('/internal/link', { note: 'app-settings', username: user.username });
      } catch (e) {
        return res.status(502).json({ error: 'work_mcp_unavailable', message: '工作模式服务不可达：' + e.message });
      }
      if (!out || !out.url) return res.status(502).json({ error: 'work_mcp_unavailable', message: '未返回安装链接' });
      await H.logOp(user.username, 'work_mode_ticket', '生成工作模式 MCP 安装链接', ip);
      return res.json({ ok: true, url: out.url, expiresAt: out.expiresAt || null });
    }

    if (action === 'refresh') {
      const { refreshToken } = body;
      if (!refreshToken) return res.json({ error: '缺少 refreshToken' });
      const row = await db.one(
        'SELECT rt.*, u.username FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id WHERE rt.token_hash = ? AND rt.revoked = 0',
        [sha256(refreshToken)]);
      if (!row || new Date(row.expires_at) < new Date()) return res.status(401).json({ error: 'Refresh token 无效或已过期' });
      // 原子吊销：并发刷新只有一个请求能把 revoked 0→1，其余直接失败，避免换出两套令牌
      const claim = await db.exec('UPDATE refresh_tokens SET revoked = 1 WHERE id = ? AND revoked = 0', [row.id]);
      if (Number(claim.affectedRows) !== 1) return res.status(401).json({ error: 'Refresh token 无效或已过期' });
      const t = await issueTokens(row.user_id, row.username);
      return res.json({ ok: true, token: t.token, refreshToken: t.refreshToken, username: row.username });
    }

    if (action === 'logout') {
      if (body.refreshToken) await db.exec('UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?', [sha256(body.refreshToken)]);
      await H.logOp(req.user ? req.user.username : 'unknown', 'logout', '退出登录', ip);
      return res.json({ ok: true });
    }

    // ===== 管理员动作 =====
    const needAdmin = ['create-invite', 'list-invites', 'delete-user', 'list-users', 'admin-op-verify', 'debug-env'];
    if (needAdmin.includes(action)) {
      if (!req.user || req.user.username !== 'admin') return res.status(403).json({ error: '仅管理员' });
    }

    if (action === 'create-invite') {
      const count = Math.min(Math.max(parseInt(body.count) || 1, 1), 10);
      const codes = [];
      for (let i = 0; i < count; i++) {
        const code = newInviteCode();
        codes.push(code);
        await db.exec('INSERT INTO invites (code, created_by) VALUES (?,?)', [code, req.user.username]);
      }
      await H.logOp(req.user.username, 'create_invite', '创建 ' + count + ' 个邀请码', ip);
      return res.json({ ok: true, codes });
    }

    if (action === 'list-invites') {
      const rows = await db.query('SELECT code, created_by AS createdBy, created_at AS createdAt, used, used_at AS usedAt FROM invites ORDER BY id DESC');
      return res.json({ ok: true, codes: rows });
    }

    if (action === 'list-users') {
      const rows = await db.query('SELECT username, created_at AS createdAt, invite_code AS inviteCode, invite_type AS inviteType FROM users ORDER BY id');
      return res.json({ ok: true, users: rows });
    }

    if (action === 'delete-user') {
      const { username } = body;
      if (!username) return res.json({ error: '请指定要删除的用户名' });
      if (username === 'admin') return res.json({ error: '不能删除管理员账号' });
      const user = await getUser(username);
      if (!user) return res.status(404).json({ error: '用户不存在' });
      // 表名来自固定白名单，不拼接任何用户输入
      const TABLES = ['purchases', 'expenses', 'todos', 'reports', 'images', 'budgets', 'recurring', 'cats', 'push_subs', 'refresh_tokens', 'agent_tickets',
        // 采购两级模型 + 长期跟踪记录（子表先删，避免外键/孤儿行）
        'purchase_orders', 'purchase_suppliers', 'purchase_needs', 'project_records'];
      const conn = await db.pool.getConnection();
      try {
        await conn.beginTransaction();
        await conn.query('DELETE FROM phase_items WHERE project_id IN (SELECT id FROM projects WHERE user_id = ?)', [user.id]);
        await conn.query('DELETE FROM project_phases WHERE project_id IN (SELECT id FROM projects WHERE user_id = ?)', [user.id]);
        // 特殊预算：审批单/分期/关联/事件/幂等键按 username 清理（这些表没有 user_id）。
        // 年度规则与月度快照是全局配置/全局统计，必须保留；旧库未迁移时忽略缺表错误。
        try {
          const [apprRows] = await conn.query('SELECT id FROM special_budget_approvals WHERE username = ?', [username]);
          const apprIds = apprRows.map(r => Number(r.id));
          const [orderRows] = await conn.query('SELECT id FROM purchase_orders WHERE user_id = ?', [user.id]);
          const orderIds = orderRows.map(r => Number(r.id));
          if (apprIds.length) {
            await conn.query('DELETE FROM special_budget_events WHERE approval_id IN (?)', [apprIds]);
            await conn.query('DELETE FROM special_budget_schedules WHERE approval_id IN (?)', [apprIds]);
            await conn.query('DELETE FROM special_budget_links WHERE approval_id IN (?)', [apprIds]);
            await conn.query('DELETE FROM special_budget_approvals WHERE id IN (?)', [apprIds]);
          }
          if (orderIds.length) {
            await conn.query('DELETE FROM special_budget_events WHERE order_id IN (?)', [orderIds]);
            await conn.query('DELETE FROM special_budget_links WHERE order_id IN (?)', [orderIds]);
          }
          // 全局审计事件（approval_id IS NULL，如 config_update）不属于个人审批数据，必须保留；
          // 但把 actor 匿名化，避免已删除账号继续出现在全局审计时间线里。
          await conn.query(
            "UPDATE special_budget_events SET actor = '已删除用户' WHERE approval_id IS NULL AND actor = ?",
            [username]);
          // 配置历史快照/变更 payload 里的 changed_by 与规则表当前值也要匿名，
          // 否则已删除账号仍会出现在年度配置历史里。
          await conn.query(
            `UPDATE special_budget_events
                SET before_json = JSON_SET(before_json, '$.changed_by', '已删除用户')
              WHERE approval_id IS NULL
                AND JSON_UNQUOTE(JSON_EXTRACT(before_json, '$.changed_by')) = ?`, [username]);
          await conn.query(
            `UPDATE special_budget_events
                SET after_json = JSON_SET(after_json, '$.config.changed_by', '已删除用户')
              WHERE approval_id IS NULL
                AND JSON_UNQUOTE(JSON_EXTRACT(after_json, '$.config.changed_by')) = ?`, [username]);
          await conn.query(
            "UPDATE special_budget_rules SET changed_by = '已删除用户' WHERE changed_by = ?", [username]);
          // 自由文本也可能带出账号：全局事件的 reason、年度规则的 change_reason。
          // 必须按词边界替换——SQL REPLACE 会把 administrator 里的 admin 也换掉。
          const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const boundaryRe = new RegExp(
            '(?<![A-Za-z0-9_])' + escapeRe(username) + '(?![A-Za-z0-9_])', 'g');
          const anonFreeText = text => String(text).replace(boundaryRe, '已删除用户');
          const [reasonRows] = await conn.query(
            "SELECT id, reason FROM special_budget_events WHERE approval_id IS NULL AND LOCATE(?, reason) > 0",
            [username]);
          for (const row of reasonRows) {
            const next = anonFreeText(row.reason);
            if (next !== row.reason) {
              await conn.query('UPDATE special_budget_events SET reason = ? WHERE id = ?', [next, row.id]);
            }
          }
          const [ruleRows] = await conn.query(
            'SELECT id, change_reason FROM special_budget_rules WHERE LOCATE(?, change_reason) > 0',
            [username]);
          for (const row of ruleRows) {
            const next = anonFreeText(row.change_reason);
            if (next !== row.change_reason) {
              await conn.query('UPDATE special_budget_rules SET change_reason = ? WHERE id = ?', [next, row.id]);
            }
          }
          await conn.query('DELETE FROM special_budget_idempotency WHERE username = ?', [username]);
        } catch (e) {
          if (!e || e.code !== 'ER_NO_SUCH_TABLE') throw e;
        }
        for (const t of TABLES) await conn.query(`DELETE FROM ${t} WHERE user_id = ?`, [user.id]);
        await conn.query('DELETE FROM projects WHERE user_id = ?', [user.id]);
        await conn.query('DELETE FROM op_logs WHERE username = ?', [username]);
        await conn.query('DELETE FROM users WHERE id = ?', [user.id]);
        await conn.commit();
      } catch (e) {
        try { await conn.rollback(); } catch (x) {}
        throw e;
      } finally { conn.release(); }
      // 数据库提交成功后再删磁盘图片目录；失败只记录，不回滚数据
      try { require('../lib/images').deleteUserDir(username); } catch (e) {}
      await H.logOp(req.user.username, 'delete_user', '删除用户: ' + username, ip);
      // 删用户后同步吊销其 work-mode OAuth client（失败只日志）
      await revokeWorkModeUser(username);
      return res.json({ ok: true, message: `用户 ${username} 及其数据已全部删除` });
    }

    if (action === 'list-logs') {
      if (!req.user || !req.user.username) return res.status(401).json({ error: '未登录' });
      const date = req.query.date || new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
      const isAdmin = req.user.username === 'admin';
      const targetUser = isAdmin ? (req.query.username || null) : req.user.username;
      const sql = targetUser
        ? 'SELECT action, username, detail AS details, ip, created_at AS ts FROM op_logs WHERE log_date = ? AND username = ? ORDER BY id DESC'
        : 'SELECT action, username, detail AS details, ip, created_at AS ts FROM op_logs WHERE log_date = ? ORDER BY id DESC';
      const rows = await db.query(sql, targetUser ? [date, targetUser] : [date]);
      return res.json({ ok: true, logs: rows, date, isAdmin, currentUser: req.user.username });
    }

    if (action === 'admin-op-verify') {
      const admin = await getUser('admin');
      if (!admin) return res.json({ error: '管理员账号异常' });
      const hash = await hashPwd(String(body.opPassword || ''), admin.salt, admin.hash_version);
      if (!safeEqual(hash, admin.password_hash)) return res.status(401).json({ error: '操作密码错误' });
      const opToken = createJWT({ username: 'admin', op: true }, cfg.JWT_SECRET, 0.083);
      return res.json({ ok: true, opToken });
    }

    if (action === 'debug-env') {
      const codes = cfg.INVITE_CODES || '';
      // 不再返回任何邀请码片段，只说明是否配置及数量
      return res.json({
        ok: true,
        INVITE_CODES_SET: !!codes,
        INVITE_CODES_COUNT: codes.split(',').map(c => c.trim()).filter(Boolean).length,
        JWT_SECRET_SET: !!cfg.JWT_SECRET,
        API_KEY_SET: false,
      });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) { next(e); }
});

module.exports = router;
