'use strict';
// /api/push/report —— 周报/月报，直接从 MySQL 计算（不再经过飞书）
// GET ?mine=1 (登录用户)          → 我的最新报告
// GET ?period=weekly|monthly     → 生成全部用户报告并返回（CF 定时来源，内网令牌闸之后）
const express = require('express');
const db = require('../db');
const H = require('../lib/helpers');
const { requireAuth } = require('../middleware');

const router = express.Router();
const MS = 86400000, TZ = 8 * 3600000;
const ACTIVE_BUY = ['已下单', '已到', '已归档'];

// 分期采购的每月付款日：取购买日的「日」，超出当月天数则取月末；
// 起始月优先用 installment_start，缺失时退回购买月。
// 注意：已还清（installment_paid >= 期数）的历史分期不能整笔丢掉，
// 否则去重生成旧月报时该商品的月供会凭空消失；只排除尚未到来的月份。
function installmentEvents(pRecs, nowMs) {
  const out = [];
  const nowBj = new Date((nowMs || Date.now()) + TZ);
  const nowIdx = nowBj.getUTCFullYear() * 12 + nowBj.getUTCMonth();
  for (const r of pRecs) {
    const tp = Number(r.installments) || 0;
    if (tp <= 1 || !ACTIVE_BUY.includes(r.status)) continue;
    const dateMs = Number(r.date_ms) || 0;
    if (!dateMs) continue;
    const pd = new Date(dateMs + TZ);
    let start = String(r.installment_start || '');
    if (!/^\d{4}-\d{2}$/.test(start)) start = pd.getUTCFullYear() + '-' + String(pd.getUTCMonth() + 1).padStart(2, '0');
    const [sy, sm] = start.split('-').map(Number);
    if (!sy || !sm || sm < 1 || sm > 12) continue;
    const amount = Number(r.installment_amount) || Math.round(((Number(r.price) || 0) * (Number(r.qty) || 1)) / tp);
    if (amount <= 0) continue;
    const payDay = pd.getUTCDate() || 1;
    const cat = r.category || '其他';
    for (let k = 0; k < tp; k++) {
      const y = sy + Math.floor((sm - 1 + k) / 12);
      const m0 = (sm - 1 + k) % 12;
      if (y * 12 + m0 > nowIdx) continue; // 不把未来月份算进当前统计
      const dim = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
      out.push({ ts: Date.UTC(y, m0, Math.min(payDay, dim)) - TZ, amount, cat });
    }
  }
  return out;
}

// 与前端 getMonthWeeks / CF 同口径：整月切 4 段
function monthBlocks(y, m0) {
  const ld = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  const base = Math.floor(ld / 4), rem = ld % 4;
  const arr = []; let s = 1;
  for (let i = 0; i < 4; i++) { const days = base + (i < rem ? 1 : 0); arr.push({ num: i + 1, start: s, end: s + days - 1 }); s += days; }
  return arr;
}

function range(period, now) {
  if (period === 'weekly') {
    const bj = new Date(now + TZ);
    const y = bj.getUTCFullYear(), m = bj.getUTCMonth(), d = bj.getUTCDate();
    const endedList = [];
    monthBlocks(y, m).forEach(b => { if (b.end < d) endedList.push({ ...b, y, m }); });
    if (!endedList.length) {
      const pm = m === 0 ? { y: y - 1, m: 11 } : { y, m: m - 1 };
      monthBlocks(pm.y, pm.m).forEach(b => endedList.push({ ...b, y: pm.y, m: pm.m }));
    }
    const ended = endedList[endedList.length - 1];
    let prevB = null;
    if (endedList.length >= 2) prevB = endedList[endedList.length - 2];
    else {
      // endedList 为空的月份已补成上月 4 段（走上面的分支）；能到这里只可能是
      // 今天在当月第 2 段，ended 为当月第 1 段，上一段就是上月最后一段 pb[3]。
      const pm = ended.m === 0 ? { y: ended.y - 1, m: 11 } : { y: ended.y, m: ended.m - 1 };
      const pb = monthBlocks(pm.y, pm.m);
      prevB = { ...pb[3], y: pm.y, m: pm.m };
    }
    const start = Date.UTC(ended.y, ended.m, ended.start) - TZ;
    const end = Date.UTC(ended.y, ended.m, ended.end + 1) - TZ;
    const rangeText = (ended.m + 1) + '月' + ended.start + '日 - ' + (ended.m + 1) + '月' + ended.end + '日';
    const prevStart = prevB ? Date.UTC(prevB.y, prevB.m, prevB.start) - TZ : start - 7 * MS;
    const prevEnd = prevB ? Date.UTC(prevB.y, prevB.m, prevB.end + 1) - TZ : start;
    return { start, end, prevStart, prevEnd, label: '第' + ended.num + '周', prevLabel: '第' + prevB.num + '周', rangeText };
  }
  const bj = new Date(now + TZ);
  const y = bj.getUTCFullYear(), m = bj.getUTCMonth();
  const start = Date.UTC(y, m, 1) - TZ;
  const ps = Date.UTC(m === 0 ? y - 1 : y, m === 0 ? 11 : m - 1, 1) - TZ;
  const daysInPrev = Math.round((start - ps) / MS);
  const prevM = new Date(ps + TZ);
  // 环比窗口必须是「上上个月的 1 日 → 上个月 1 日」。之前用 ps-(start-ps)
  // 按天数倒推，遇到 30/31/28 天月份会把起点算到上上个月月底或 4 号。
  const ppm0 = prevM.getUTCMonth(), ppy = prevM.getUTCFullYear();
  const pps = Date.UTC(ppm0 === 0 ? ppy - 1 : ppy, ppm0 === 0 ? 11 : ppm0 - 1, 1) - TZ;
  const rangeText = (prevM.getUTCMonth() + 1) + '月1日 - ' + (prevM.getUTCMonth() + 1) + '月' + daysInPrev + '日';
  return { start: ps, end: start, prevStart: pps, prevEnd: ps,
    label: (prevM.getUTCMonth() + 1) + '月', prevLabel: ((prevM.getUTCMonth() === 0 ? 12 : prevM.getUTCMonth())) + '月', rangeText };
}

async function computeForUser(u, period) {
  // 数据源=子采购单（唯一记账单元）；金额=price_paid×qty；口径 ACTIVE_BUY 在代码里再滤一遍
  // 特殊预算单从一般采购排除；特批净现金（pay−refund 按发生时刻）单独成行，只进合计不进 buy。
  // 预算已用% = (直购+一般记) / (一般预算−固定−一般分期)，与前端 getBudgetPool 一致。
  const [pRecs, eRecs, specialCashEvents] = await Promise.all([
    db.query(
      `SELECT o.*, o.price_paid AS price, n.name, n.category
       FROM purchase_orders o JOIN purchase_needs n ON n.id = o.need_id
       WHERE o.user_id = ? AND o.budget_type <> 'special'`, [u.id]),
    db.query('SELECT * FROM expenses WHERE user_id = ?', [u.id]),
    db.query(
      `SELECT e.event_type, e.amount, e.at
         FROM special_budget_events e
         JOIN special_budget_approvals a ON a.id = e.approval_id
        WHERE a.username = ? AND e.event_type IN ('pay', 'refund')`,
      [u.username]),
  ]);
  const instEvents = installmentEvents(pRecs);
  function specialCashIn(start, end) {
    let cash = 0, n = 0;
    for (const ev of specialCashEvents) {
      const raw = String(ev.at == null ? '' : ev.at);
      const at = ev.at instanceof Date ? ev.at.getTime()
        : Date.parse(raw.includes('T') || /[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)
          ? raw : raw.replace(' ', 'T') + '+08:00');
      if (!Number.isFinite(at) || at < start || at >= end) continue;
      const amt = Number(ev.amount) || 0;
      cash += ev.event_type === 'pay' ? amt : -amt;
      n += 1;
    }
    return { cash: Math.round(cash * 100) / 100, n };
  }
  function aggregate(start, end) {
    let buy = 0, exp = 0, count = 0;
    const byCat = {}, days = {};
    for (const r of pRecs) {
      if (!ACTIVE_BUY.includes(r.status)) continue;
      if ((Number(r.installments) || 0) > 1) continue; // 分期采购按每月付款日单独计入
      const ts = Number(r.date_ms) || 0;
      if (ts < start || ts >= end) continue;
      const amt = (Number(r.price) || 0) * (Number(r.qty) || 1);
      if (amt <= 0) continue;
      buy += amt; count++;
      const cat = r.category || '其他';
      byCat[cat] = (byCat[cat] || 0) + amt;
    }
    for (const ev of instEvents) {
      if (ev.ts < start || ev.ts >= end) continue;
      buy += ev.amount; count++;
      byCat[ev.cat] = (byCat[ev.cat] || 0) + ev.amount;
    }
    // 特殊=特批：只进「特批/合计」，不并入一般采购 buy（与预算池 totalSpend 一致）
    const sc = specialCashIn(start, end);
    if (sc.n > 0 && Math.abs(sc.cash) > 0.004) {
      count += sc.n;
      byCat['特殊预算'] = (byCat['特殊预算'] || 0) + sc.cash;
    }
    for (const e of eRecs) {
      if ((e.type || '支出') !== '支出') continue;
      const note = String(e.note || '');
      if (note.includes('[固定]') || note.includes('[采购]') || note.includes('[采购分期]')) continue;
      const ts = Number(e.date_ms) || 0;
      if (ts < start || ts >= end) continue;
      const amt = Number(e.amount) || 0;
      if (amt <= 0) continue;
      exp += amt; count++;
      const cat = e.category || '其他';
      byCat[cat] = (byCat[cat] || 0) + amt;
      const dk = new Date(ts + TZ).toISOString().slice(5, 10);
      days[dk] = (days[dk] || 0) + amt;
    }
    let topDay = null;
    for (const kv of Object.entries(days)) if (!topDay || kv[1] > topDay[1]) topDay = kv;
    // 合计 = 一般采（直购+月供）+ 一般记 + 特批净现金；与前端 totalSpend+installment 同口径
    return {
      buy, exp,
      total: buy + exp + sc.cash,
      count,
      specialCash: sc.cash,
      topCats: Object.entries(byCat).sort((a, b) => b[1] - a[1]).slice(0, 3),
      topDay,
    };
  }

  const R = range(period, Date.now());
  const cur = aggregate(R.start, R.end);
  const prev = aggregate(R.prevStart, R.prevEnd);

  let deltaText = '持平', deltaGood = null;
  if (prev.total > 0) {
    const d = Math.round((cur.total - prev.total) / prev.total * 100);
    deltaText = d > 0 ? '↑' + d + '%' : d < 0 ? '↓' + Math.abs(d) + '%' : '持平';
    deltaGood = d < 0 ? true : d > 0 ? false : null;
  } else if (cur.total > 0) { deltaText = '新增'; deltaGood = null; }

  const yuan = n => '¥' + Math.round(n).toLocaleString('zh-CN');
  let topDayText = null;
  if (cur.topDay) {
    const sd = new Date(R.start + TZ);
    let year = sd.getUTCFullYear();
    // 跨年周（如 12/29-1/4）的最高消费日可能落在下一年
    if (Number(cur.topDay[0].slice(0, 2)) < sd.getUTCMonth() + 1) year += 1;
    const dt = new Date(Date.parse(year + '-' + cur.topDay[0] + 'T00:00:00+08:00') || 0);
    const w = ['日', '一', '二', '三', '四', '五', '六'][dt.getUTCDay()];
    topDayText = (dt.getUTCMonth() + 1) + '月' + dt.getUTCDate() + '日 周' + w;
  }

  let budgetInfo = null;
  if (period === 'monthly') {
    const bjS = new Date(R.start + TZ);
    const bkey = bjS.getUTCFullYear() + '-' + String(bjS.getUTCMonth() + 1).padStart(2, '0');
    const [brow, recRow] = await Promise.all([
      db.one('SELECT data FROM budgets WHERE user_id = ?', [u.id]),
      db.one('SELECT data FROM recurring WHERE user_id = ?', [u.id]),
    ]);
    const bRaw = brow ? (typeof brow.data === 'string' ? JSON.parse(brow.data) : brow.data) : null;
    const mb = bRaw && bRaw[bkey];
    const budget = typeof mb === 'number' ? mb : (mb && mb.total) || 0;
    if (budget > 0) {
      // 与前端 getBudgetPool 对齐：
      //   可用池 = 一般预算 − 固定 − 一般分期
      //   一般已用 = 直购 + 一般记（不含特批、不含 [固定]/[采购] 镜像）
      //   已用% = 一般已用 / 可用池（特批单独成行，不进分子）
      const recData = recRow
        ? (typeof recRow.data === 'string' ? JSON.parse(recRow.data) : recRow.data)
        : null;
      const recurringFixed = (recData && Array.isArray(recData.items)
        ? recData.items.filter(i => i && i.active).reduce((s, i) => s + (Number(i.amount) || 0), 0)
        : 0);
      let fixedNotes = 0;
      for (const e of eRecs) {
        if ((e.type || '支出') !== '支出') continue;
        if (!String(e.note || '').includes('[固定]')) continue;
        const ts = Number(e.date_ms) || 0;
        if (ts < R.start || ts >= R.end) continue;
        fixedNotes += Number(e.amount) || 0;
      }
      const fixed = Math.max(recurringFixed, fixedNotes);
      let installment = 0;
      for (const ev of instEvents) {
        if (ev.ts >= R.start && ev.ts < R.end) installment += ev.amount;
      }
      const available = Math.max(budget - fixed - installment, 0);
      const generalUsed = cur.buy + cur.exp; // buy 已不含特批
      const pct = available > 0
        ? Math.min(Math.round(generalUsed / available * 100), 999)
        : (generalUsed > 0 ? 999 : 0);
      budgetInfo = {
        total: budget,
        fixed,
        installment,
        available,
        generalUsed: Math.round(generalUsed),
        special: Math.round(cur.specialCash * 100) / 100,
        pct,
      };
    }
  }

  const lines = [];
  const specialPart = Math.abs(cur.specialCash) > 0.004 ? ` 特${yuan(cur.specialCash)}` : '';
  lines.push(`${R.label}支出 ${yuan(cur.total)}（较${R.prevLabel}${deltaText}）· 采${yuan(cur.buy)} 记${yuan(cur.exp)}${specialPart} · ${cur.count}笔`);
  if (cur.topCats.length) lines.push('Top: ' + cur.topCats.map(c => c[0] + ' ' + yuan(c[1])).join(' · '));
  if (topDayText) lines.push('最高一天：' + topDayText + ' ' + yuan(cur.topDay[1]));
  if (budgetInfo) {
    lines.push(`预算 ¥${budgetInfo.total} · 一般已用 ${budgetInfo.pct}%（可用池 ¥${Math.round(budgetInfo.available)} · 一般已用 ¥${budgetInfo.generalUsed}${budgetInfo.special ? ` · 特批 ¥${Math.round(budgetInfo.special)}` : ''}）`);
  }

  const data = {
    period,
    rangeText: R.rangeText,
    generatedAt: Date.now(),
    label: R.label, prevLabel: R.prevLabel,
    total: Math.round(cur.total), buy: Math.round(cur.buy), exp: Math.round(cur.exp),
    special: Math.round(cur.specialCash * 100) / 100,
    count: cur.count, deltaText, deltaGood,
    topCats: cur.topCats.map(c => [c[0], Math.round(c[1])]),
    topDay: cur.topDay ? { text: topDayText, val: Math.round(cur.topDay[1]) } : null,
    budget: budgetInfo,
  };
  const title = '📊 ' + R.label + '账单';
  const report = { period, generatedAt: Date.now(), title, body: lines.join('\n'), url: '/', data };

  try {
    await db.exec(
      'INSERT INTO reports (user_id, period, rtype, data, generated_at) VALUES (?,?,?,?, NOW())',
      [u.id, period, period === 'monthly' ? 'month' : 'week', JSON.stringify(report)]);
  } catch (e) { console.error('report store:', e.message); }
  return report;
}

// "YYYY-MM-DD HH:mm"（北京时间，H.bjNow / 旧 purchases.arrived_at 同格式）→ epoch ms
function parseBjTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(String(s || ''));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) - 8 * 3600 * 1000;
}

// 归档检查（CF cron → /api/push/archive-check?token=CRON_SECRET 反代而来，已过 X-Service-Token 闸）
// 口径：子单状态 ∈ 已到/已退 且到货超 3 天未归档；卡片组装与飞书 webhook 仍在 CF 侧
router.get('/push/archive-check', async (req, res, next) => {
  try {
    const rows = await db.query(
      `SELECT o.status, o.arrived_at, n.name
         FROM purchase_orders o
         JOIN purchase_needs n ON n.id = o.need_id
        WHERE o.status IN ('已到','已退')
          AND o.arrived_at IS NOT NULL AND o.arrived_at <> ''`);
    const now = Date.now(), THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
    const items = [];
    for (const r of rows) {
      const ms = parseBjTime(r.arrived_at);
      if (ms == null) continue;
      const elapsed = now - ms;
      if (elapsed <= THREE_DAYS_MS) continue;
      items.push({
        name: r.name || '未知商品',
        status: r.status,
        arriveTime: r.arrived_at,
        days: Math.floor(elapsed / (24 * 60 * 60 * 1000)),
      });
    }
    res.json({ ok: true, count: items.length, items });
  } catch (e) { next(e); }
});

// 我的最新报告
router.get('/push/report', async (req, res, next) => {
  try {
    if (req.query.mine === '1') {
      if (!req.user || !req.user.username) return res.status(401).json({ error: 'Unauthorized' });
      const u = await db.one('SELECT id FROM users WHERE username = ?', [req.user.username]);
      if (!u) return res.json({ ok: true, report: null });
      const period = req.query.period === 'monthly' ? 'monthly' : req.query.period === 'weekly' ? 'weekly' : null;
      const row = period
        ? await db.one('SELECT data FROM reports WHERE user_id = ? AND period = ? ORDER BY generated_at DESC, id DESC LIMIT 1', [u.id, period])
        : await db.one('SELECT data FROM reports WHERE user_id = ? ORDER BY generated_at DESC, id DESC LIMIT 1', [u.id]);
      const rep = row ? (typeof row.data === 'string' ? JSON.parse(row.data) : row.data) : null;
      return res.json({ ok: true, report: rep });
    }
    // 定时生成（已过 X-Service-Token 闸）
    const period = req.query.period === 'monthly' ? 'monthly' : 'weekly';
    const users = await db.query('SELECT id, username FROM users');
    const reports = [];
    for (const u of users) {
      try {
        const rep = await computeForUser(u, period);
        reports.push({ username: u.username, title: rep.title, body: rep.body, url: rep.url, data: rep.data });
      } catch (e) { console.error('report user ' + u.username + ':', e.message); }
    }
    res.json({ ok: true, period, reports });
  } catch (e) { next(e); }
});

module.exports = router;
// 纯函数导出，供回归测试直接校验日期窗口/分期事件
module.exports._range = range;
module.exports._monthBlocks = monthBlocks;
module.exports._installmentEvents = installmentEvents;
module.exports._computeForUser = computeForUser;
