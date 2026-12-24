// 多用户认证系统 v2
// 存储: Cloudflare KV (IMAGE_STORE)
// 密码: SHA-256 + salt
// 会话: JWT (HS256)
// 邀请码: 环境变量(可重复) + KV动态码(一次性)

import { CORS_ORIGINS, getCorsHeaders, jsonResponse, json as jsonFn, verifyJWT, createJWT, hashPassword, hashPasswordNew, generateSalt, getFeishuToken, generateRefreshToken, storeRefreshToken, validateRefreshToken, deleteRefreshToken, deleteAllRefreshTokens, logOp, getLogs, b64urlDecodeText } from './_auth.js';
import { mysqlMode } from './_proxy.js';

const json = jsonFn;
const corsHeaders = getCorsHeaders;

// ===== MySQL 模式：认证转发到 Node 服务 =====
// 请求体在 onRequest 里已被解析，不能复用 _proxy.toServer（它会重新读 arrayBuffer）。
async function serverAuth(env, action, body, request, authUserHeader) {
  // fail-closed：选了 mysql 但凭证不全 → 返回可识别的配置错误，绝不回落 KV/飞书
  if (!env.SERVER_API_BASE || !env.SERVICE_TOKEN) {
    return {
      status: 500,
      configError: true,
      data: { error: 'DATA_BACKEND=mysql 需要配置 SERVER_API_BASE 和 SERVICE_TOKEN' },
    };
  }
  const base = String(env.SERVER_API_BASE || '').replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json', 'X-Service-Token': env.SERVICE_TOKEN };
  if (authUserHeader) headers['X-Auth-User'] = authUserHeader;
  const auth = request.headers.get('Authorization');
  if (auth) headers['Authorization'] = auth;
  // 转发真实客户端 IP：服务端登录限流按 IP 计数，缺失时会退化成 127.0.0.1 全局共享
  const cip = request.headers.get('CF-Connecting-IP');
  if (cip) headers['CF-Connecting-IP'] = cip;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(base + '/api/auth?action=' + encodeURIComponent(action), {
      method: 'POST', headers, body: JSON.stringify(body || {}), signal: ctrl.signal,
    });
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { data = { error: '服务端响应异常' }; }
    return { status: r.status, data };
  } catch (e) {
    // 网络故障转成 502 JSON（走既有的 5xx → KV 兜底语义），不再把 throw 逃逸成 HTML 500
    return { status: 502, data: { error: '认证服务暂时不可用，请稍后重试' } };
  } finally { clearTimeout(timer); }
}

// CF 仍是唯一 JWT 签发方：服务端只负责校验账号密码/刷新令牌，这里换发 CF 自己的 token
async function cfSession(username, refreshToken, JWT_SECRET, isAdmin) {
  const token = await createJWT({ username }, JWT_SECRET, 24);
  return { ok: true, token, refreshToken, username, isAdmin: isAdmin === true || username === 'admin' };
}

async function cfUserPayload(request, env) {
  const auth = request.headers.get('Authorization');
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const payload = await verifyJWT(auth.replace('Bearer ', ''), env.JWT_SECRET);
  if (!payload) return null;
  // 改密后立刻作废此前签发的 access JWT（iat < pwd_changed 秒）
  if (await isJwtRevokedByPwdChange(env, payload)) return null;
  return payload;
}

// 改密时写入 KV：pwd_changed:<username> = unix 秒。
// 此后 iat < 该时间的 JWT 一律视为已吊销（其它设备无需等 24h 过期）。
async function isJwtRevokedByPwdChange(env, payload) {
  if (!payload || !payload.username) return false;
  try {
    const kv = env.IMAGE_STORE;
    if (!kv) return false;
    const pc = await kv.get('pwd_changed:' + payload.username);
    if (!pc) return false;
    return Number(payload.iat || 0) < Number(pc);
  } catch (e) {
    return false; // KV 故障时不挡登录主路径
  }
}

async function handleMysqlSession(action, body, request, env, KV, JWT_SECRET, cors) {
  const sr = await serverAuth(env, action, body, request);
  const d = sr.data || {};
  if (sr.status >= 200 && sr.status < 300 && d.ok && d.username) {
    return json(await cfSession(d.username, d.refreshToken, JWT_SECRET, d.isAdmin), 200, cors);
  }
  // 配置错误（凭证不全）必须原样返回：既不回落 KV，也不伪装成可重试的服务端 5xx 兜底
  if (sr.configError) return json(sr.data, sr.status, cors);
  // MySQL 是账号密码的唯一真源：401（密码错/refresh 已吊销）绝不能回落旧 KV，
  // 否则改密后旧密码/旧 refresh 仍能登录（2026-11-03 实测踩坑）。
  // 仅服务端 5xx 才兜底 KV，避免 purchase-server 挂掉时历史管理员被锁在门外。
  // 429 限流同样不兜底。
  if (sr.status >= 500) {
    if (action === 'login') return await handleLogin(request, body, KV, JWT_SECRET, cors, env);
    if (action === 'refresh') return await handleRefresh(body, KV, JWT_SECRET, cors);
  }
  return json(d, sr.status, cors);
}

async function handleMysqlAdmin(action, body, request, env, KV, cors) {
  const payload = await cfUserPayload(request, env);
  if (!payload) return json({ error: 'Unauthorized' }, 401, cors);
  // list-logs 普通用户也可调用（服务端只返回自己的日志），其余仅 admin
  if (action !== 'list-logs' && payload.username !== 'admin') return json({ error: '仅管理员' }, 403, cors);
  const sr = await serverAuth(env, action, body, request, payload.username);
  if (action === 'delete-user' && sr.status >= 200 && sr.status < 300 && sr.data && sr.data.ok) {
    const victim = body && body.username;
    if (victim) {
      // MySQL 已删除，KV 里的旧账号/令牌/订阅做 best-effort 清理
      try { await deleteAllRefreshTokens(KV, victim); } catch (e) {}
      try { await deleteUser(KV, victim); } catch (e) {}
      try { await KV.delete('webpush:' + victim); } catch (e) {}
      try { await KV.delete('report:latest:' + victim); } catch (e) {}
    }
  }
  return json(sr.data, sr.status, cors);
}

// ===== Feishu API =====
async function getFeishuTokenDirect(appId, appSecret) {
  const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const data = await res.json();
  if (data.code !== 0) throw new Error('Feishu auth failed: ' + JSON.stringify(data));
  return data.tenant_access_token;
}

async function createBitable(token, name) {
  const res = await fetch('https://open.feishu.cn/open-apis/bitable/v1/apps', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const data = await res.json();
  if (data.code !== 0) throw new Error('Create Bitable failed: ' + data.msg);
  return data.data.app.app_token;
}

async function createTable(token, appToken, name, fields) {
  const res = await fetch(`https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables`, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ table: { name, default_view_name: '默认视图', fields } }),
  });
  const data = await res.json();
  if (data.code !== 0) throw new Error('Create table failed: ' + data.msg);
  return data.data.table_id;
}

// ===== 创建用户 Bitable 表 =====
async function createUserTables(env, username) {
  const feishuToken = await getFeishuTokenDirect(env.FEISHU_APP_ID, env.FEISHU_APP_SECRET);

  const purchaseApp = await createBitable(feishuToken, `[${username}] 采购管理`);
  const purchaseTable = await createTable(feishuToken, purchaseApp, '采购记录', [
    { field_name: '商品名称', type: 1 },
    { field_name: '平台', type: 3, property: { options: [{ name: '拼多多' }, { name: '淘宝' }, { name: '京东' }, { name: '抖音' }, { name: '其他' }] } },
    { field_name: '分类', type: 3, property: { options: [{ name: '日用' }, { name: '服饰' }, { name: '饮食' }, { name: '电子' }, { name: '交通' }, { name: '其他' }] } },
    { field_name: '单价', type: 2 },
    { field_name: '数量', type: 2 },
    { field_name: '状态', type: 3, property: { options: [{ name: '待审批' }, { name: '已审批' }, { name: '已下单' }, { name: '已到' }, { name: '已退' }, { name: '已归档' }] } },
    { field_name: '日期', type: 5, property: { date_formatter: 'yyyy/MM/dd' } },
    { field_name: '备注', type: 1 },
    { field_name: '图片', type: 1 },
    { field_name: '创建时间', type: 1 },
    { field_name: '审批时间', type: 1 },
    { field_name: '下单时间', type: 1 },
    { field_name: '到货时间', type: 1 },
    { field_name: '归档时间', type: 1 },
  ]);

  const expenseApp = await createBitable(feishuToken, `[${username}] 记账管理`);
  const expenseTable = await createTable(feishuToken, expenseApp, '记账记录', [
    { field_name: '类型', type: 3, property: { options: [{ name: '支出' }, { name: '收入' }] } },
    { field_name: '金额', type: 2 },
    { field_name: '分类', type: 3, property: { options: [{ name: '餐饮' }, { name: '交通' }, { name: '购物' }, { name: '娱乐' }, { name: '居住' }, { name: '医疗' }, { name: '教育' }, { name: '其他' }] } },
    { field_name: '日期', type: 5, property: { date_formatter: 'yyyy/MM/dd HH:mm' } },
    { field_name: '备注', type: 1 },
    { field_name: '图片', type: 1 },
  ]);

    const todoApp = await createBitable(feishuToken, `[${username}] Todo`);
  const todoTable = await createTable(feishuToken, todoApp, 'Todo', [
    { field_name: '标题', type: 1 },
    { field_name: '描述', type: 1 },
    { field_name: '截止日期', type: 5 },
    { field_name: '优先级', type: 3, property: { options: [{ name: '高' }, { name: '中' }, { name: '低' }] } },
    { field_name: '分类', type: 3, property: { options: [{ name: '采购' }, { name: '记账' }, { name: '生活' }, { name: '工作' }, { name: '健康' }, { name: '其他' }] } },
    { field_name: '状态', type: 3, property: { options: [{ name: '待办' }, { name: '进行中' }, { name: '已完成' }, { name: '已取消' }] } },
    { field_name: '重复', type: 3, property: { options: [{ name: '无' }, { name: '每天' }, { name: '每周' }, { name: '每月' }] } },
    { field_name: '子任务', type: 1 },
    { field_name: '图片', type: 1 },
    { field_name: '关联类型', type: 3, property: { options: [{ name: '无' }, { name: '采购' }, { name: '记账' }] } },
    { field_name: '关联ID', type: 1 },
    { field_name: '完成时间', type: 5 },
    { field_name: '项目ID', type: 1 },
  ]);

    const projectApp = await createBitable(feishuToken, `[${username}] Projects`);
  const projectTable = await createTable(feishuToken, projectApp, 'Projects', [
    { field_name: '名称', type: 1 },
    { field_name: '描述', type: 1 },
    { field_name: '截止日期', type: 5 },
    { field_name: '状态', type: 3, property: { options: [{ name: '进行中' }, { name: '已完成' }, { name: '已归档' }] } },
    { field_name: '颜色', type: 1 },
    { field_name: '进度', type: 2 },
  ]);
  return { purchaseApp, purchaseTable, expenseApp, expenseTable, todoApp, todoTable, projectApp, projectTable };
}

// ===== KV 存储 =====
async function getUser(kv, username) {
  const data = await kv.get('user:' + username);
  return data ? JSON.parse(data) : null;
}

async function saveUser(kv, username, userData) {
  await kv.put('user:' + username, JSON.stringify(userData));
}

async function deleteUser(kv, username) {
  await kv.delete('user:' + username);
}

// ===== 邀请码验证（环境变量 + KV动态码） =====
async function validateInviteCode(env, KV, code) {
  // 1. 检查环境变量（可重复使用的码）
  const envCodes = (env.INVITE_CODES || '').replace(/\r|\n/g, '').split(',').map(c => c.trim()).filter(Boolean);
  if (envCodes.includes(code)) {
    return { valid: true, type: 'env' };
  }

  // 2. 检查KV动态码（一次性）
  const dynamicData = await KV.get('dynamic_invites') || '[]';
  const dynamicCodes = JSON.parse(dynamicData);
  const idx = dynamicCodes.findIndex(c => c.code === code && !c.used);
  if (idx !== -1) {
    // 标记为已使用
    dynamicCodes[idx].used = true;
    dynamicCodes[idx].usedAt = new Date().toISOString();
    await KV.put('dynamic_invites', JSON.stringify(dynamicCodes));
    return { valid: true, type: 'dynamic' };
  }

  return { valid: false };
}

// ===== 主处理 =====
export async function onRequest(context) {
  const { request, env } = context;
  const cors = corsHeaders(request);

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const KV = env.IMAGE_STORE;
  const JWT_SECRET = env.JWT_SECRET;

  if (!JWT_SECRET) return json({ error: 'JWT_SECRET not configured' }, 500, cors);
  if (!KV) return json({ error: 'KV store not configured' }, 500, cors);

  const url = new URL(request.url);
  const action = url.searchParams.get('action');

  try {
    const body = request.method === 'POST' ? await request.json() : {};

    // 内部维护：回填/覆盖 pwd_changed（需 X-Service-Token=env.SERVICE_TOKEN）。
      // 用于补写历史改密时刻，使改密前签发的 access JWT 立即失效。
      if (action === 'set-pwd-changed') {
        const st = request.headers.get('X-Service-Token');
        if (!st || st !== env.SERVICE_TOKEN) return json({ error: 'Unauthorized' }, 401, cors);
        const username = String(body.username || '');
        if (!username) return json({ error: 'username required' }, 400, cors);
        const at = Math.floor(Number(body.at) || Date.now() / 1000);
        try {
          await KV.put('pwd_changed:' + username, String(at), { expirationTtl: 40 * 24 * 3600 });
          await deleteAllRefreshTokens(KV, username);
        } catch (e) {
          return json({ error: 'kv write failed' }, 500, cors);
        }
        return json({ ok: true, username, at }, 200, cors);
      }

    if (mysqlMode(env)) {
      if (action === 'register' || action === 'login' || action === 'refresh') {
        return await handleMysqlSession(action, body, request, env, KV, JWT_SECRET, cors);
      }
      if (action === 'verify') {
        const payload = await cfUserPayload(request, env);
        if (!payload) return json({ error: 'Token无效或已过期' }, 401, cors);
        // 从 MySQL 读取最新 is_admin；服务端异常时回退到按用户名判定，避免误锁登录
        try {
          const sr = await serverAuth(env, 'verify', body, request, payload.username);
          if (sr.status >= 200 && sr.status < 300 && sr.data && sr.data.ok) return json(sr.data, 200, cors);
        } catch (e) {}
        return json({ ok: true, username: payload.username, isAdmin: payload.username === 'admin' }, 200, cors);
      }
      // 修改密码：服务端验旧密并换发 refresh；CF 仍是 JWT 签发方，成功后换发自己的 token
      if (action === 'change-password') {
        const payload = await cfUserPayload(request, env);
        if (!payload) return json({ error: 'Unauthorized' }, 401, cors);
        const sr = await serverAuth(env, action, body, request, payload.username);
        const d = sr.data || {};
        if (sr.status >= 200 && sr.status < 300 && d.ok && d.username && d.refreshToken) {
          // 记下改密时刻：其它设备手里旧 access JWT 立刻失效（不必等 24h）
          try {
            const nowSec = Math.floor(Date.now() / 1000);
            await KV.put('pwd_changed:' + d.username, String(nowSec), { expirationTtl: 40 * 24 * 3600 });
            await deleteAllRefreshTokens(KV, d.username);
          } catch (e) { console.error('pwd_changed mark failed:', e && e.message); }
          return json(await cfSession(d.username, d.refreshToken, JWT_SECRET, d.isAdmin), 200, cors);
        }
        return json(d, sr.status, cors);
      }
      // 一次性 Agent 安装链接：生成需要登录态，兑换凭票据完成（密码不参与）。
      if (action === 'agent-ticket') {
        const payload = await cfUserPayload(request, env);
        if (!payload) return json({ error: 'Unauthorized' }, 401, cors);
        const sr = await serverAuth(env, action, body, request, payload.username);
        return json(sr.data, sr.status, cors);
      }
      if (action === 'agent-exchange') {
        const sr = await serverAuth(env, action, body, request);
        const d = sr.data || {};
        if (sr.status >= 200 && sr.status < 300 && d.ok && d.username) {
          return json(await cfSession(d.username, d.refreshToken, JWT_SECRET, d.isAdmin), 200, cors);
        }
        return json(d, sr.status, cors);
      }
      if (action === 'logout') {
        // 服务端撤销 refresh token；KV 旧令牌也顺手删掉，接口始终幂等返回 ok
        try { await serverAuth(env, 'logout', body, request); } catch (e) {}
        if (body.refreshToken) { try { await deleteRefreshToken(KV, body.refreshToken); } catch (e) {} }
        return json({ ok: true }, 200, cors);
      }
      if (['create-invite', 'list-invites', 'delete-user', 'list-users', 'list-logs', 'admin-op-verify', 'debug-env'].includes(action)) {
        return await handleMysqlAdmin(action, body, request, env, KV, cors);
      }
    }

    if (action === 'register') {
      return await handleRegister(request, body, env, KV, JWT_SECRET, cors);
    } else if (action === 'login') {
      return await handleLogin(request, body, KV, JWT_SECRET, cors, env);
    } else if (action === 'verify') {
      return await handleVerify(request, KV, JWT_SECRET, cors);
    } else if (action === 'create-invite') {
      return await handleCreateInvite(request, body, env, KV, cors);
    } else if (action === 'list-invites') {
      return await handleListInvites(request, env, KV, cors);
    } else if (action === 'delete-user') {
      return await handleDeleteUser(request, body, env, KV, cors);
    } else if (action === 'list-users') {
      return await handleListUsers(request, env, KV, cors);
    } else if (action === 'refresh') {
      return await handleRefresh(body, KV, JWT_SECRET, cors);
    } else if (action === 'logout') {
      return await handleLogout(request, body, KV, cors);
    } else if (action === 'list-logs') {
      return await handleListLogs(request, env, KV, cors);
    } else if (action === 'debug-env') {
      // 仅管理员可查看
      const debugAuth = request.headers.get('Authorization');
      if (!debugAuth) return json({ error: 'Unauthorized' }, 401, cors);
      const debugToken = debugAuth.replace('Bearer ', '');
      const debugPayload = await verifyJWT(debugToken, env.JWT_SECRET);
      if (!debugPayload || debugPayload.username !== 'admin') return json({ error: '仅管理员可查看' }, 403, cors);
      const codes = env.INVITE_CODES || '';
      return json({
        ok: true,
        INVITE_CODES_SET: !!codes,
        INVITE_CODES_LENGTH: codes.length,
        INVITE_CODES_PREVIEW: codes.slice(0, 3) + (codes.length > 3 ? '***' : ''),
        JWT_SECRET_SET: !!env.JWT_SECRET,
        API_KEY_SET: !!env.API_KEY,
      }, 200, cors);
    } else if (action === 'admin-op-verify') {
      // 管理员操作二次验证（操作密码）
      const aovAuth = request.headers.get('Authorization');
      if (!aovAuth) return json({ error: 'Unauthorized' }, 401, cors);
      const aovToken = aovAuth.replace('Bearer ', '');
      const aovPayload = await verifyJWT(aovToken, env.JWT_SECRET);
      if (!aovPayload || aovPayload.username !== 'admin') return json({ error: '仅管理员' }, 403, cors);
      const { opPassword } = body;
      if (!opPassword) return json({ error: '请输入操作密码' }, 400, cors);
      const adminUser = await getUser(KV, 'admin');
      if (!adminUser) return json({ error: '管理员账号异常' }, 500, cors);
      const opHash = await hashPassword(opPassword, adminUser.salt, adminUser.hashVersion);
      if (opHash !== adminUser.passwordHash) return json({ error: '操作密码错误' }, 401, cors);
      // 签发短期操作 token（5分钟）
      const opToken = await createJWT({ username: 'admin', op: true }, JWT_SECRET, 0.083);
      return json({ ok: true, opToken }, 200, cors);
    } else {
      return json({ error: 'Unknown action' }, 400, cors);
    }
  } catch (e) {
    return json({ error: e.message || 'Auth failed' }, 500, cors);
  }
}

// ===== 注册 =====
async function handleRegister(request, body, env, KV, JWT_SECRET, cors) {
  const { username, password, inviteCode } = body;
  if (!username || !password || !inviteCode) {
    return json({ error: '请填写用户名、密码和邀请码' }, 400, cors);
  }
  if (username.length < 3 || username.length > 20) {
    return json({ error: '用户名3-20个字符' }, 400, cors);
  }
  if (password.length < 6) {
    return json({ error: '密码至少6位' }, 400, cors);
  }
  if (username === 'admin') {
    return json({ error: '不能使用保留用户名' }, 400, cors);
  }

  // 验证邀请码（环境变量 + KV动态码）
  const inviteResult = await validateInviteCode(env, KV, inviteCode);
  if (!inviteResult.valid) {
    return json({ error: '邀请码无效或已被使用' }, 400, cors);
  }

  // 检查用户是否已存在
  const existing = await getUser(KV, username);
  if (existing) {
    return json({ error: '用户名已存在' }, 400, cors);
  }

  // 创建 Bitable 表
  let tables;
  try {
    tables = await createUserTables(env, username);
  } catch (e) {
    return json({ error: '创建数据表失败: ' + e.message }, 500, cors);
  }

  // 哈希密码
  const salt = generateSalt();
  const hash = await hashPassword(password, salt);

  // 保存用户
  const userData = {
    username,
    passwordHash: hash,
    salt,
    createdAt: new Date().toISOString(),
    bitable: tables,
    inviteCode,
    inviteType: inviteResult.type,
  };
  await saveUser(KV, username, userData);

  const token = await createJWT({ username, bitable: tables }, JWT_SECRET, 24); // 24小时 access token
  const refreshToken = generateRefreshToken();
  await storeRefreshToken(KV, username, refreshToken);
  await logOp(KV, 'register', username, '注册成功（邀请码: ' + inviteResult.type + '）', request).catch(() => {});
  return json({ ok: true, token, refreshToken, username }, 200, cors);
}

// ===== 登录限流 =====
async function checkLoginRateLimit(kv, ip) {
  const key = 'login_fail:' + ip;
  const data = await kv.get(key);
  if (!data) return { blocked: false, remaining: 5 };
  const parsed = JSON.parse(data);
  const now = Date.now();
  // 清理15分钟前的记录
  const recent = parsed.filter(t => now - t < 15 * 60 * 1000);
  if (recent.length >= 5) {
    const oldest = Math.min(...recent);
    const waitSec = Math.ceil((oldest + 15 * 60 * 1000 - now) / 1000);
    return { blocked: true, waitSec, remaining: 0 };
  }
  return { blocked: false, remaining: 5 - recent.length, recent };
}

async function recordLoginFail(kv, ip, recent) {
  const key = 'login_fail:' + ip;
  const now = Date.now();
  const entries = recent || [];
  entries.push(now);
  await kv.put(key, JSON.stringify(entries), { expirationTtl: 900 });
}

async function clearLoginRateLimit(kv, ip) {
  await kv.delete('login_fail:' + ip);
}

// ===== 登录 =====
async function handleLogin(request, body, KV, JWT_SECRET, cors, env) {
  const { username, password } = body;
  if (!username || !password) {
    return json({ error: '请输入用户名和密码' }, 400, cors);
  }

  // 限流检查
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  const rateLimit = await checkLoginRateLimit(KV, ip);
  if (rateLimit.blocked) {
    await logOp(KV, 'login_blocked', username, '登录限流触发（IP: ' + ip + '）', request).catch(() => {});
    return json({ error: `登录尝试过多，请 ${rateLimit.waitSec} 秒后重试` }, 429, cors);
  }

  const user = await getUser(KV, username);
  if (!user) {
    await recordLoginFail(KV, ip, rateLimit.recent);
    return json({ error: '用户名或密码错误' }, 401, cors);
  }

  const hash = await hashPassword(password, user.salt, user.hashVersion);
  if (hash !== user.passwordHash) {
    await recordLoginFail(KV, ip, rateLimit.recent);
    return json({ error: '用户名或密码错误' }, 401, cors);
  }

  // 登录成功，清除限流
  await clearLoginRateLimit(KV, ip);

  // Auto-migrate: create todo table if missing
  if (user.bitable && !user.bitable.todoApp) {
    try {
      const feishuToken = await getFeishuTokenDirect(env.FEISHU_APP_ID, env.FEISHU_APP_SECRET);
      const todoApp = await createBitable(feishuToken, `[${username}] Todo`);
      const todoTable = await createTable(feishuToken, todoApp, 'Todo', [
        { field_name: '标题', type: 1 },
        { field_name: '描述', type: 1 },
        { field_name: '截止日期', type: 5 },
        { field_name: '优先级', type: 3, property: { options: [{ name: '高' }, { name: '中' }, { name: '低' }] } },
        { field_name: '分类', type: 3, property: { options: [{ name: '采购' }, { name: '记账' }, { name: '生活' }, { name: '工作' }, { name: '健康' }, { name: '其他' }] } },
        { field_name: '状态', type: 3, property: { options: [{ name: '待办' }, { name: '进行中' }, { name: '已完成' }, { name: '已取消' }] } },
        { field_name: '重复', type: 3, property: { options: [{ name: '无' }, { name: '每天' }, { name: '每周' }, { name: '每月' }] } },
        { field_name: '子任务', type: 1 },
        { field_name: '图片', type: 1 },
        { field_name: '关联类型', type: 3, property: { options: [{ name: '无' }, { name: '采购' }, { name: '记账' }] } },
        { field_name: '关联ID', type: 1 },
        { field_name: '完成时间', type: 5 },
      ]);
      user.bitable.todoApp = todoApp;
      user.bitable.todoTable = todoTable;
      await saveUser(KV, username, user);
    } catch (e) { console.error('Todo migration failed:', e.message); }
  }
  // Auto-migrate: create project table if missing
  if (user.bitable && !user.bitable.projectApp) {
    try {
      const feishuToken2 = await getFeishuTokenDirect(env.FEISHU_APP_ID, env.FEISHU_APP_SECRET);
      const projectApp = await createBitable(feishuToken2, `[${username}] Projects`);
      const projectTable = await createTable(feishuToken2, projectApp, 'Projects', [
        { field_name: '名称', type: 1 },
        { field_name: '描述', type: 1 },
        { field_name: '截止日期', type: 5 },
        { field_name: '状态', type: 3, property: { options: [{ name: '进行中' }, { name: '已完成' }, { name: '已归档' }] } },
        { field_name: '颜色', type: 1 },
        { field_name: '进度', type: 2 },
      ]);
      user.bitable.projectApp = projectApp;
      user.bitable.projectTable = projectTable;
      await saveUser(KV, username, user);
    } catch (e) { console.error('Project migration failed:', e.message); }
  }
  const token = await createJWT({ username, bitable: user.bitable }, JWT_SECRET, 24); // 24小时 access token
  const refreshToken = generateRefreshToken();
  await storeRefreshToken(KV, username, refreshToken);
  await logOp(KV, 'login', username, '登录成功', request).catch(() => {});
  return json({ ok: true, token, refreshToken, username }, 200, cors);
}

// ===== 验证 token =====
async function handleVerify(request, KV, JWT_SECRET, cors) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return json({ error: '未登录' }, 401, cors);
  }

  const token = authHeader.replace('Bearer ', '');
  const payload = await verifyJWT(token, JWT_SECRET);
  if (!payload) {
    return json({ error: 'Token无效或已过期' }, 401, cors);
  }
  // 改密后的旧 token 在 verify 处直接 401，前端会走 refresh（refresh 也已吊销）→ 退回登录页
  if (KV && await (async () => {
    try {
      const pc = await KV.get('pwd_changed:' + payload.username);
      return !!pc && Number(payload.iat || 0) < Number(pc);
    } catch (e) { return false; }
  })()) {
    return json({ error: '密码已修改，请重新登录' }, 401, cors);
  }

  return json({ ok: true, username: payload.username }, 200, cors);
}

// ===== 创建邀请码（仅管理员） =====
async function handleCreateInvite(request, body, env, KV, cors) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401, cors);

  const token = authHeader.replace('Bearer ', '');
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || payload.username !== 'admin') {
    return json({ error: '仅管理员可创建邀请码' }, 403, cors);
  }
  const count = Math.min(Math.max(parseInt(body.count) || 1, 1), 10);

  const newCodes = [];
  for (let i = 0; i < count; i++) {
    const code = 'inv_' + Array.from(crypto.getRandomValues(new Uint8Array(6)))
      .map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
    newCodes.push({
      code,
      createdBy: payload.username,
      createdAt: new Date().toISOString(),
      used: false,
    });
  }

  // 追加到 KV
  const existing = JSON.parse(await KV.get('dynamic_invites') || '[]');
  existing.push(...newCodes);
  await KV.put('dynamic_invites', JSON.stringify(existing));
  await logOp(KV, 'create_invite', payload.username, '创建 ' + count + ' 个邀请码', request).catch(() => {});
  return json({ ok: true, codes: newCodes.map(c => c.code) }, 200, cors);
}

// ===== 查看邀请码列表（仅管理员） =====
async function handleListInvites(request, env, KV, cors) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401, cors);

  const token = authHeader.replace('Bearer ', '');
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || payload.username !== 'admin') {
    return json({ error: '仅管理员可查看' }, 403, cors);
  }

  const codes = JSON.parse(await KV.get('dynamic_invites') || '[]');
  return json({ ok: true, codes }, 200, cors);
}

// ===== 删除用户（仅管理员，不能删自己） =====
async function handleDeleteUser(request, body, env, KV, cors) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401, cors);

  const token = authHeader.replace('Bearer ', '');
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || payload.username !== 'admin') {
    return json({ error: '仅管理员可删除用户' }, 403, cors);
  }

  const { username } = body;
  if (!username) {
    return json({ error: '请指定要删除的用户名' }, 400, cors);
  }
  if (username === 'admin') {
    return json({ error: '不能删除管理员账号' }, 400, cors);
  }

  const user = await getUser(KV, username);
  if (!user) {
    return json({ error: '用户不存在' }, 404, cors);
  }

  // 删除飞书 Bitable 数据表
  const deleteErrors = [];
  if (user.bitable) {
    const feishuToken = await getFeishuTokenDirect(env.FEISHU_APP_ID, env.FEISHU_APP_SECRET);
    for (const appToken of [user.bitable.purchaseApp, user.bitable.expenseApp, user.bitable.todoApp]) {
      if (!appToken) continue;
      try {
        const res = await fetch(`https://open.feishu.cn/open-apis/drive/v1/files/${appToken}?type=bitable`, {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + feishuToken },
        });
        const d = await res.json();
        if (d.code !== 0) deleteErrors.push(`${appToken}: ${d.msg}`);
      } catch (e) {
        deleteErrors.push(`${appToken}: ${e.message}`);
      }
    }
  }

  // 删除用户所有 refresh token
  await deleteAllRefreshTokens(KV, username);
  await deleteUser(KV, username);

  await logOp(KV, 'delete_user', payload.username, '删除用户: ' + username, request).catch(() => {});
  if (deleteErrors.length) {
    return json({ ok: true, message: `用户 ${username} 已删除，但部分数据表删除失败`, errors: deleteErrors }, 200, cors);
  }
  return json({ ok: true, message: `用户 ${username} 及其数据已全部删除` }, 200, cors);
}

// ===== 用户列表（仅管理员） =====
async function handleListUsers(request, env, KV, cors) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401, cors);

  const token = authHeader.replace('Bearer ', '');
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload || payload.username !== 'admin') {
    return json({ error: '仅管理员可查看' }, 403, cors);
  }

  const keys = await KV.list({ prefix: 'user:' });
  const users = [];
  for (const key of keys.keys) {
    const data = await KV.get(key.name);
    if (data) {
      const u = JSON.parse(data);
      users.push({
        username: u.username,
        createdAt: u.createdAt,
        inviteCode: u.inviteCode,
        inviteType: u.inviteType,
      });
    }
  }
  return json({ ok: true, users }, 200, cors);
}


// ===== Refresh Token 续期 =====
async function handleRefresh(body, KV, JWT_SECRET, cors) {
  const { refreshToken } = body;
  if (!refreshToken) return json({ error: '缺少 refreshToken' }, 400, cors);

  const tokenData = await validateRefreshToken(KV, refreshToken);
  if (!tokenData) return json({ error: 'Refresh token 无效或已过期' }, 401, cors);

  const user = await getUser(KV, tokenData.username);
  if (!user) return json({ error: '用户不存在' }, 401, cors);

  // 删除旧 refresh token（rotation）
  await deleteRefreshToken(KV, refreshToken);

  // 签发新 access token (1小时)
  const accessToken = await createJWT({ username: tokenData.username, bitable: user.bitable }, JWT_SECRET, 24);

  // 签发新 refresh token
  const newRefreshToken = generateRefreshToken();
  await storeRefreshToken(KV, tokenData.username, newRefreshToken);

  return json({ ok: true, token: accessToken, refreshToken: newRefreshToken }, 200, cors);
}

// ===== Logout =====
async function handleLogout(request, body, KV, cors) {
  const { refreshToken } = body;
  const authHeader = request.headers.get('Authorization');
  let username = 'unknown';
  if (authHeader) {
    try { const p = JSON.parse(b64urlDecodeText(authHeader.replace('Bearer ', '').split('.')[1])); username = p.username; } catch {}
  }
  if (refreshToken) await deleteRefreshToken(KV, refreshToken);
  await logOp(KV, 'logout', username, '退出登录', request).catch(() => {});
  return json({ ok: true }, 200, cors);
}

// ===== 查看操作日志（仅管理员） =====
async function handleListLogs(request, env, KV, cors) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401, cors);
  const token = authHeader.replace('Bearer ', '');
  const payload = await verifyJWT(token, env.JWT_SECRET);
  if (!payload) return json({ error: 'Token无效或已过期' }, 401, cors);

  const isAdmin = payload.username === 'admin';
  const url = new URL(request.url);
  const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
  const filterUser = url.searchParams.get('username');

  // 管理员可以查看所有日志或指定用户日志，普通用户只能查看自己的
  const targetUser = isAdmin ? (filterUser || null) : payload.username;
  const logs = await getLogs(KV, date, targetUser);
  return json({ ok: true, logs, date, isAdmin, currentUser: payload.username }, 200, cors);
}
