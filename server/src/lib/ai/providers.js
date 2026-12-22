'use strict';
// AI 供应商配置服务：CRUD + API Key 加密存储 + 默认供应商解析
const db = require('../../db');
const { encryptSecret, decryptSecret, keyHint } = require('./crypto');
const { validateBaseUrl, ProviderError } = require('./provider-client');

const PRESETS = {
  mimo: { label: '小米 MiMo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-flash' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  kimi: { label: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  custom: { label: '自定义（OpenAI 兼容）', baseUrl: '', model: '' },
};

function publicPresets() {
  return Object.keys(PRESETS).map(key => ({ key, label: PRESETS[key].label, baseUrl: PRESETS[key].baseUrl, model: PRESETS[key].model }));
}

function bad(message, status, code) {
  const e = new Error(message);
  e.status = status || 400;
  e.code = code || 'AI_BAD_REQUEST';
  e.expose = true;
  return e;
}

function toPublic(row) {
  return {
    id: Number(row.id),
    name: row.name,
    preset: row.preset || 'custom',
    baseUrl: row.base_url,
    model: row.model,
    supportsTools: !!Number(row.supports_tools),
    isDefault: !!Number(row.is_default),
    hasKey: !!row.api_key_enc,
    keyHint: row.api_key_hint || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toInternal(row) {
  const apiKey = decryptSecret(row.api_key_enc);
  if (!apiKey) throw bad('API Key 解密失败，请编辑该供应商并重新保存密钥', 400, 'AI_KEY_DECRYPT_FAILED');
  return {
    id: Number(row.id),
    name: row.name,
    baseUrl: row.base_url,
    model: row.model,
    apiKey,
    supportsTools: !!Number(row.supports_tools),
    isDefault: !!Number(row.is_default),
  };
}

function validId(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw bad('供应商 ID 无效', 400);
  return n;
}

function cleanName(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) throw bad('供应商名称不能为空', 400);
  if (s.length > 40) throw bad('供应商名称最多 40 个字符', 400);
  return s;
}

function cleanModel(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) throw bad('模型名称不能为空', 400);
  if (s.length > 100) throw bad('模型名称最多 100 个字符', 400);
  if (!/^[A-Za-z0-9._:\/@-]+$/.test(s)) throw bad('模型名称包含不支持的字符', 400);
  return s;
}

function cleanPreset(v) {
  const s = String(v == null ? 'custom' : v).trim() || 'custom';
  if (!Object.prototype.hasOwnProperty.call(PRESETS, s)) throw bad('未知的供应商预设', 400);
  return s;
}

function cleanKey(v, required) {
  const s = String(v == null ? '' : v).trim();
  if (!s) {
    if (required) throw bad('API Key 不能为空', 400);
    return '';
  }
  if (s.length > 400) throw bad('API Key 过长', 400);
  if (/[\r\n\t]/.test(s)) throw bad('API Key 不能包含换行或控制字符', 400);
  return s;
}

async function listProviderRows(uid) {
  return db.query(
    `SELECT id, name, preset, base_url, model, api_key_enc, api_key_hint,
            supports_tools, is_default, created_at, updated_at
       FROM ai_providers WHERE user_id = ? ORDER BY is_default DESC, id ASC`, [uid]);
}

async function listProviders(uid) {
  const rows = await listProviderRows(uid);
  return rows.map(toPublic);
}

async function getOwnedRow(uid, id, forUpdateConn) {
  const pid = validId(id);
  const conn = forUpdateConn || db;
  if (forUpdateConn) {
    const [rows] = await conn.query('SELECT * FROM ai_providers WHERE id = ? AND user_id = ? FOR UPDATE', [pid, uid]);
    return rows[0] || null;
  }
  return db.one('SELECT * FROM ai_providers WHERE id = ? AND user_id = ?', [pid, uid]);
}

async function createProvider(uid, input) {
  const b = input || {};
  const name = cleanName(b.name);
  const preset = cleanPreset(b.preset);
  const baseUrl = validateBaseUrl(b.baseUrl || (PRESETS[preset] && PRESETS[preset].baseUrl) || '');
  const model = cleanModel(b.model || (PRESETS[preset] && PRESETS[preset].model) || '');
  const apiKey = cleanKey(b.apiKey, true);
  const supportsTools = b.supportsTools === undefined ? true : !!b.supportsTools;
  const wantDefault = !!b.isDefault;
  let enc;
  try { enc = encryptSecret(apiKey); } catch (e) {
    throw bad('服务端未配置 AI 加密密钥', 500, 'AI_CRYPTO_UNAVAILABLE');
  }
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const [cntRows] = await conn.query('SELECT COUNT(*) AS c FROM ai_providers WHERE user_id = ?', [uid]);
    const isFirst = Number(cntRows[0].c) === 0;
    const isDefault = wantDefault || isFirst;
    if (isDefault) await conn.query('UPDATE ai_providers SET is_default = 0 WHERE user_id = ?', [uid]);
    const [ins] = await conn.query(
      `INSERT INTO ai_providers
        (user_id, name, preset, base_url, model, api_key_enc, api_key_hint, supports_tools, is_default)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [uid, name, preset, baseUrl, model, enc, keyHint(apiKey), supportsTools ? 1 : 0, isDefault ? 1 : 0]);
    const [rows] = await conn.query('SELECT * FROM ai_providers WHERE id = ?', [ins.insertId]);
    await conn.commit();
    return toPublic(rows[0]);
  } catch (e) {
    try { await conn.rollback(); } catch (x) {}
    if (e && e.code === 'ER_DUP_ENTRY') throw bad('已有同名供应商，请换一个名称', 409, 'AI_PROVIDER_EXISTS');
    throw e;
  } finally {
    conn.release();
  }
}

async function updateProvider(uid, id, input) {
  const b = input || {};
  const pid = validId(id);
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const row = await getOwnedRow(uid, pid, conn);
    if (!row) throw bad('供应商不存在', 404, 'AI_PROVIDER_NOT_FOUND');
    const name = b.name === undefined ? row.name : cleanName(b.name);
    const preset = b.preset === undefined ? (row.preset || 'custom') : cleanPreset(b.preset);
    const baseUrl = b.baseUrl === undefined ? row.base_url : validateBaseUrl(b.baseUrl);
    const model = b.model === undefined ? row.model : cleanModel(b.model);
    let enc = row.api_key_enc;
    let hint = row.api_key_hint || '';
    if (b.apiKey !== undefined) {
      const k = cleanKey(b.apiKey, false);
      if (k) {
        try { enc = encryptSecret(k); } catch (e) {
          throw bad('服务端未配置 AI 加密密钥', 500, 'AI_CRYPTO_UNAVAILABLE');
        }
        hint = keyHint(k);
      }
    }
    const supportsTools = b.supportsTools === undefined ? row.supports_tools : (b.supportsTools ? 1 : 0);
    let isDefault = b.isDefault === undefined ? row.is_default : (b.isDefault ? 1 : 0);
    if (isDefault) await conn.query('UPDATE ai_providers SET is_default = 0 WHERE user_id = ?', [uid]);
    await conn.query(
      `UPDATE ai_providers
          SET name = ?, preset = ?, base_url = ?, model = ?, api_key_enc = ?, api_key_hint = ?,
              supports_tools = ?, is_default = ?
        WHERE id = ? AND user_id = ?`,
      [name, preset, baseUrl, model, enc, hint, supportsTools ? 1 : 0, isDefault ? 1 : 0, pid, uid]);
    const [rows] = await conn.query('SELECT * FROM ai_providers WHERE id = ?', [pid]);
    await conn.commit();
    return toPublic(rows[0]);
  } catch (e) {
    try { await conn.rollback(); } catch (x) {}
    if (e && e.code === 'ER_DUP_ENTRY') throw bad('已有同名供应商，请换一个名称', 409, 'AI_PROVIDER_EXISTS');
    throw e;
  } finally {
    conn.release();
  }
}

async function deleteProvider(uid, id) {
  const pid = validId(id);
  const conn = await db.pool.getConnection();
  try {
    await conn.beginTransaction();
    const row = await getOwnedRow(uid, pid, conn);
    if (!row) throw bad('供应商不存在', 404, 'AI_PROVIDER_NOT_FOUND');
    await conn.query('DELETE FROM ai_providers WHERE id = ? AND user_id = ?', [pid, uid]);
    if (Number(row.is_default)) {
      const [rest] = await conn.query('SELECT id FROM ai_providers WHERE user_id = ? ORDER BY id ASC LIMIT 1', [uid]);
      if (rest[0]) await conn.query('UPDATE ai_providers SET is_default = 1 WHERE id = ? AND user_id = ?', [rest[0].id, uid]);
    }
    await conn.commit();
    return { ok: true };
  } catch (e) {
    try { await conn.rollback(); } catch (x) {}
    throw e;
  } finally {
    conn.release();
  }
}

// 解析要使用的供应商（含明文 Key，仅服务端内存使用，绝不返回前端）
async function resolveProvider(uid, requestedId) {
  let row = null;
  if (requestedId !== undefined && requestedId !== null && requestedId !== '') {
    const pid = validId(requestedId);
    row = await getOwnedRow(uid, pid);
    if (!row) throw bad('供应商不存在', 404, 'AI_PROVIDER_NOT_FOUND');
  } else {
    row = await db.one('SELECT * FROM ai_providers WHERE user_id = ? ORDER BY is_default DESC, id ASC LIMIT 1', [uid]);
    if (!row) throw bad('请先在设置中配置 AI 模型供应商', 400, 'NO_PROVIDER');
  }
  return toInternal(row);
}

async function getProviderInternal(uid, id) {
  const row = await getOwnedRow(uid, id);
  if (!row) throw bad('供应商不存在', 404, 'AI_PROVIDER_NOT_FOUND');
  return toInternal(row);
}

module.exports = {
  PRESETS,
  ProviderError,
  publicPresets,
  listProviders,
  createProvider,
  updateProvider,
  deleteProvider,
  resolveProvider,
  getProviderInternal,
  toPublic,
  toInternal,
  validId,
};
