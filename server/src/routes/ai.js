'use strict';
// /api/ai —— AI 支出分析：供应商配置、月度报告（缓存）、追问对话。
// 所有分析经只读 analytics/CLI + 服务端有界工具循环完成；不暴露密钥，不写业务表。
const express = require('express');
const db = require('../db');
const H = require('../lib/helpers');
const { guard, clientIP } = require('../middleware');
const providers = require('../lib/ai/providers');
const providerClient = require('../lib/ai/provider-client');
const analytics = require('../lib/ai/analytics');
const agent = require('../lib/ai/agent');

const router = express.Router();
router.use(guard(['ai']));

function exposeError(res, e) {
  const status = Number(e && (e.status || e.statusCode)) || 500;
  const safe = !!(e && (e.expose || e.name === 'ProviderError' || e.name === 'AnalyticsError'));
  if (!safe) {
    console.error('ai route error:', (e && e.code) || '', (e && e.message) || e);
    return res.status(500).json({ ok: false, error: 'AI 服务暂时不可用，请稍后重试', code: 'AI_INTERNAL_ERROR' });
  }
  if (status >= 500) console.error('ai route provider error:', e.code || '', e.message);
  return res.status(status >= 400 && status < 600 ? status : 500).json({
    ok: false,
    error: e.message || '请求失败',
    code: e.code || 'AI_ERROR',
  });
}

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(e => exposeError(res, e));

// ---- 内存限流（单进程、按用户）----
const rateBuckets = new Map();
function rateLimit(uid, kind, limit, windowMs) {
  const key = kind + ':' + uid;
  const now = Date.now();
  let arr = rateBuckets.get(key);
  if (!arr) { arr = []; rateBuckets.set(key, arr); }
  while (arr.length && now - arr[0] > windowMs) arr.shift();
  if (arr.length >= limit) return false;
  arr.push(now);
  if (rateBuckets.size > 1000) {
    for (const [k, v] of rateBuckets) {
      if (!v.length || now - v[v.length - 1] > 3600000) rateBuckets.delete(k);
    }
  }
  return true;
}
function guardRate(req, res, kind, limit, windowMs, minutes) {
  if (rateLimit(req.userId, kind, limit, windowMs)) return true;
  res.status(429).json({ ok: false, error: '请求过于频繁，请稍后再试（' + minutes + '分钟内最多 ' + limit + ' 次）', code: 'RATE_LIMITED' });
  return false;
}

// 所有 /ai 请求先解析到用户 ID
router.use('/ai', wrap(async (req, res, next) => {
  const uid = await H.resolveUserId(req.username);
  if (!uid) return res.status(401).json({ ok: false, error: '用户不存在，请重新登录', code: 'NO_USER' });
  req.userId = Number(uid);
  next();
}));

function reportFingerprint(ctx, month, providerId, model) {
  return analytics.fingerprintContext(ctx, {
    v: agent.PROMPT_VERSION,
    month,
    providerId: providerId == null ? null : Number(providerId),
    model: model || '',
  });
}

function parseStoredReport(row) {
  let parsed = null;
  try { parsed = JSON.parse(row.report_json); } catch (e) { parsed = null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const report = parsed.report && typeof parsed.report === 'object' ? parsed.report : parsed;
  const metaIn = parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {};
  const generatedAt = metaIn.generatedAt || (row.generated_at ? new Date(row.generated_at).toISOString() : null);
  return {
    report,
    meta: {
      providerId: row.provider_id == null ? null : Number(row.provider_id),
      providerName: row.provider_name || '',
      model: row.model || '',
      generatedAt,
      promptVersion: metaIn.promptVersion || '',
      toolCalls: Array.isArray(metaIn.toolCalls) ? metaIn.toolCalls : [],
      usage: metaIn.usage || null,
      rounds: Number(metaIn.rounds) || 0,
    },
  };
}

async function readReportRow(uid, month) {
  return db.one('SELECT * FROM ai_expense_reports WHERE user_id = ? AND month = ?', [uid, month]);
}

// ---- 供应商配置 ----
router.get('/ai/providers', wrap(async (req, res) => {
  const list = await providers.listProviders(req.userId);
  res.json({ ok: true, providers: list, presets: providers.publicPresets() });
}));

router.post('/ai/providers', wrap(async (req, res) => {
  const p = await providers.createProvider(req.userId, req.body || {});
  await H.logOp(req.username, 'ai_provider_add', 'id=' + p.id + ' name=' + p.name + ' preset=' + p.preset + ' model=' + p.model, clientIP(req));
  res.status(201).json({ ok: true, provider: p });
}));

router.put('/ai/providers/:id', wrap(async (req, res) => {
  const p = await providers.updateProvider(req.userId, req.params.id, req.body || {});
  await H.logOp(req.username, 'ai_provider_update', 'id=' + p.id + ' name=' + p.name + ' keyChanged=' + (req.body && req.body.apiKey ? '1' : '0'), clientIP(req));
  res.json({ ok: true, provider: p });
}));

router.delete('/ai/providers/:id', wrap(async (req, res) => {
  const pid = providers.validId(req.params.id);
  await providers.deleteProvider(req.userId, pid);
  await H.logOp(req.username, 'ai_provider_delete', 'id=' + pid, clientIP(req));
  res.json({ ok: true });
}));

router.post('/ai/providers/:id/test', wrap(async (req, res) => {
  if (!guardRate(req, res, 'provider-test', 10, 60 * 1000, 1)) return;
  const provider = await providers.getProviderInternal(req.userId, req.params.id);
  const started = Date.now();
  const out = await providerClient.chatCompletion(provider, {
    messages: [{ role: 'user', content: '请只回复：OK' }],
    maxTokens: 16,
    temperature: 0,
    timeoutMs: 15000,
  });
  const reply = String((out.message && out.message.content) || '').trim().slice(0, 80);
  res.json({
    ok: true,
    reply: reply || 'OK',
    model: out.model || provider.model,
    latencyMs: Date.now() - started,
  });
}));

// ---- 月度报告（读缓存 / 生成）----
router.get('/ai/reports', wrap(async (req, res) => {
  let monthRaw = req.query.month;
  if (!monthRaw) {
    const latest = await db.one('SELECT month FROM ai_expense_reports WHERE user_id = ? ORDER BY month DESC LIMIT 1', [req.userId]);
    monthRaw = latest ? latest.month : analytics.currentMonth(Date.now());
  }
  const ctx = await analytics.loadUserContext({ id: req.userId, username: req.username });
  const month = analytics.normalizeMonth(monthRaw, ctx);
  const row = await readReportRow(req.userId, month);
  if (!row) return res.json({ ok: true, month, report: null, meta: null, stale: false });
  const parsed = parseStoredReport(row);
  if (!parsed) return res.json({ ok: true, month, report: null, meta: null, stale: false });
  const fp = reportFingerprint(ctx, month, row.provider_id, row.model);
  res.json({
    ok: true,
    month,
    report: parsed.report,
    meta: parsed.meta,
    stale: row.fingerprint !== fp,
  });
}));

router.post('/ai/reports/generate', wrap(async (req, res) => {
  if (!guardRate(req, res, 'ai', 60, 3600 * 1000, 60)) return;
  if (!guardRate(req, res, 'ai-minute', 10, 60 * 1000, 1)) return;
  const body = req.body || {};
  const ctx = await analytics.loadUserContext({ id: req.userId, username: req.username });
  const month = analytics.normalizeMonth(body.month || analytics.currentMonth(ctx.nowMs), ctx);
  const provider = await providers.resolveProvider(req.userId, body.providerId);
  const fp = reportFingerprint(ctx, month, provider.id, provider.model);
  const force = body.force === true || body.force === '1' || body.force === 1;
  if (!force) {
    const row = await readReportRow(req.userId, month);
    if (row && row.fingerprint === fp) {
      const parsed = parseStoredReport(row);
      if (parsed) {
        return res.json({ ok: true, month, report: parsed.report, meta: parsed.meta, cached: true, stale: false });
      }
    }
  }
  const out = await agent.generateReport({ provider, ctx, month });
  const meta = {
    ...out.meta,
    generatedAt: new Date().toISOString(),
  };
  const nowBj = H.bjNow();
  await db.exec(
    `INSERT INTO ai_expense_reports
      (user_id, month, fingerprint, provider_id, provider_name, model, report_json, generated_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
       fingerprint = VALUES(fingerprint), provider_id = VALUES(provider_id),
       provider_name = VALUES(provider_name), model = VALUES(model),
       report_json = VALUES(report_json), generated_at = VALUES(generated_at)`,
    [req.userId, month, fp, provider.id, provider.name, provider.model, JSON.stringify({ report: out.report, meta }), nowBj]);
  await H.logOp(req.username, 'ai_report_generate', 'month=' + month + ' providerId=' + provider.id + ' model=' + provider.model, clientIP(req));
  res.json({ ok: true, month, report: out.report, meta, cached: false, stale: false });
}));

// ---- 追问对话（无状态，前端带有限历史）----
router.post('/ai/chat', wrap(async (req, res) => {
  if (!guardRate(req, res, 'ai', 60, 3600 * 1000, 60)) return;
  if (!guardRate(req, res, 'ai-minute', 10, 60 * 1000, 1)) return;
  const body = req.body || {};
  const question = String(body.question == null ? '' : body.question).trim();
  if (!question) return res.status(400).json({ ok: false, error: '请输入问题', code: 'EMPTY_QUESTION' });
  const ctx = await analytics.loadUserContext({ id: req.userId, username: req.username });
  const month = analytics.normalizeMonth(body.month || analytics.currentMonth(ctx.nowMs), ctx);
  const provider = await providers.resolveProvider(req.userId, body.providerId);
  const out = await agent.chatAnalysis({
    provider,
    ctx,
    month,
    question,
    history: body.history,
  });
  await H.logOp(req.username, 'ai_chat', 'month=' + month + ' providerId=' + provider.id + ' model=' + provider.model + ' qlen=' + question.length, clientIP(req));
  res.json({
    ok: true,
    month,
    answer: out.answer,
    meta: {
      ...out.meta,
      generatedAt: new Date().toISOString(),
    },
  });
}));

// 测试辅助：清空限流桶
router._resetRateLimits = () => rateBuckets.clear();
router._reportFingerprint = reportFingerprint;

module.exports = router;
