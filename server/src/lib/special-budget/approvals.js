'use strict';
// 特殊预算 v3.2.8 一体化：申请 / 批准 / 驳回 / 取消 / 关联 / 承诺调整
// 关键约束：
//  - 年度上限是全局额度（不按用户各算各的），审批聚合不带 username 过滤；username 只用于归属与操作权限。
//  - 审批通过只占额度（授权），不生成付款账单；付款排期金额取自承诺（Σ关联），关联时创建/同步。
//  - 大额多期（installments>1）保留真·时间分期：批准时按期生成计划。
//  - 承诺可随实付下调（adjust 事件）；refund 只留给真退货。
//  - 所有写入在事务内完成；审批并发按年度配置行 FOR UPDATE 串行，防止超额。
//  - 大额必须同账号二次确认；配置修改同样。
//  - 审计事件与业务写入同事务，失败即整笔回滚。
const crypto = require('crypto');
const db = require('../../db');
const H = require('../helpers');
const tx = require('./tx');
const R = require('./rules');
const SCH = require('./schedule');
const T = require('./time');
const audit = require('./audit');
const idem = require('./idempotency');
const { BizError } = require('./errors');

const TYPES = ['normal', 'additional', 'large'];
const STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'expired', 'closed'];

function pad(n) { return String(n).padStart(2, '0'); }
function qall(conn, sql, params) { return conn.query(sql, params).then(r => r[0]); }
function qone(conn, sql, params) { return qall(conn, sql, params).then(r => r[0] || null); }

function num(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

function requireId(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
  const m = /^(?:rec_)?(\d+)$/.exec(String(v == null ? '' : v));
  if (!m) throw new BizError('INVALID_ID', 'ID 格式无效', 400);
  return Number(m[1]);
}

function requireUsername(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > 64) throw new BizError('INVALID_USER', '用户无效', 400);
  return s;
}

function requireText(v, field, max, optional) {
  if (v === null || v === undefined || String(v).trim() === '') {
    if (optional) return null;
    throw new BizError('INVALID_' + field.toUpperCase(), `${field} 不能为空`, 400);
  }
  const s = String(v).trim();
  if (s.length > max) throw new BizError('INVALID_' + field.toUpperCase(), `${field} 不能超过 ${max} 字`, 400);
  return s;
}

function pickDetail(r) {
  const keys = ['window', 'shortfall', 'calculation', 'config', 'years', 'year', 'detail', 'first', 'last', 'segments'];
  const d = {};
  for (const k of keys) if (r && r[k] !== undefined) d[k] = r[k];
  return Object.keys(d).length ? d : null;
}

function ruleFail(r) {
  throw new BizError(r.code || 'RULE_FAILED', r.message || '规则校验未通过', 400, pickDetail(r));
}

function approvalView(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    approval_no: r.approval_no,
    username: r.username,
    type: r.type,
    purpose: r.purpose,
    requested_amount: R.round2(r.requested_amount),
    approved_amount: r.approved_amount == null ? null : R.round2(r.approved_amount),
    status: r.status,
    rule_version: r.rule_version,
    applied_at: T.bjDateTime(r.applied_at),
    approved_at: T.bjDateTime(r.approved_at),
    expires_at: T.bjDateTime(r.expires_at),
    second_confirmed_by: r.second_confirmed_by || null,
    second_confirmed_at: T.bjDateTime(r.second_confirmed_at),
    parent_id: r.parent_id == null ? null : Number(r.parent_id),
    note: r.note == null ? null : r.note,
    installments: Number(r.installments) || 1,
    first_year: r.first_year == null ? null : Number(r.first_year),
    first_month: r.first_month == null ? null : Number(r.first_month),
    created_at: T.bjDateTime(r.created_at),
    updated_at: T.bjDateTime(r.updated_at),
  };
}

function scheduleView(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    approval_id: Number(r.approval_id),
    order_id: r.order_id == null ? null : Number(r.order_id),
    seq: Number(r.seq),
    due_date: T.bjDate(r.due_date),
    year: Number(r.year),
    month: r.month == null ? null : Number(r.month),
    amount: R.round2(r.amount),
    status: r.status,
    paid_at: T.bjDateTime(r.paid_at),
    refunded_at: T.bjDateTime(r.refunded_at),
    refund_amount: R.round2(r.refund_amount || 0),
  };
}

function linkView(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    approval_id: Number(r.approval_id),
    order_id: Number(r.order_id),
    link_type: r.link_type,
    linked_amount: R.round2(r.linked_amount),
    status: r.status,
    linked_at: T.bjDateTime(r.linked_at),
    released_at: T.bjDateTime(r.released_at),
  };
}

// 采购单商品信息：审批详情/记录/台账需要显示「这笔钱实际买了什么、挂在哪张采购单」，
// 不能只依赖前端缓存的 needsList（未加载时只剩采购单编号），也不能只展示金额。
async function orderInfoMap(orderIds, username) {
  const ids = Array.from(new Set((orderIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
  const out = {};
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(',');
  const params = ids.slice();
  let userJoin = '';
  if (username) {
    userJoin = ' JOIN users u ON u.id = o.user_id AND u.username = ?';
    params.unshift(username);
  }
  const rows = await db.query(
    `SELECT o.id, o.need_id, o.supplier_id, o.qty, o.price_paid, o.status, o.budget_type,
            o.special_approval_id, o.paid_at, o.refunded_at, o.refund_amount, o.date_ms,
            n.name AS need_name, n.category AS need_category,
            s.name AS supplier_name, s.platform AS supplier_platform
       FROM purchase_orders o${userJoin}
       LEFT JOIN purchase_needs n ON n.id = o.need_id
       LEFT JOIN purchase_suppliers s ON s.id = o.supplier_id
      WHERE o.id IN (${marks})`, params);
  for (const r of rows) {
    out[Number(r.id)] = {
      id: Number(r.id),
      need_id: r.need_id == null ? null : Number(r.need_id),
      supplier_id: r.supplier_id == null ? null : Number(r.supplier_id),
      name: r.need_name || '',
      category: r.need_category || '',
      supplier: r.supplier_name || '',
      platform: r.supplier_platform || '',
      price_paid: R.round2(r.price_paid || 0),
      qty: Number(r.qty) || 1,
      total: R.round2((Number(r.price_paid) || 0) * (Number(r.qty) || 1)),
      status: r.status || '',
      budget_type: r.budget_type || '',
      paid_at: T.bjDateTime(r.paid_at),
      refunded_at: T.bjDateTime(r.refunded_at),
      refund_amount: R.round2(r.refund_amount || 0),
    };
  }
  return out;
}

// 批量取每张审批单的关联采购单（含已解除的历史关联）+ 商品信息。用于记录列表与台账追溯。
async function actualItemsByApproval(approvalIds, username) {
  const ids = Array.from(new Set((approvalIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
  const out = {};
  if (!ids.length) return out;
  const marks = ids.map(() => '?').join(',');
  const links = await db.query(
    `SELECT approval_id, order_id, linked_amount, status, linked_at, released_at
       FROM special_budget_links WHERE approval_id IN (${marks}) ORDER BY id`, ids);
  if (!links.length) return out;
  const info = await orderInfoMap(links.map(l => l.order_id), username);
  for (const l of links) {
    const aid = Number(l.approval_id);
    if (!out[aid]) out[aid] = [];
    out[aid].push({
      order_id: Number(l.order_id),
      linked_amount: R.round2(l.linked_amount),
      status: l.status,
      linked_at: T.bjDateTime(l.linked_at),
      released_at: T.bjDateTime(l.released_at),
      order: info[Number(l.order_id)] || null,
    });
  }
  return out;
}

async function latestConfigRow(conn, year) {
  return qone(conn,
    'SELECT * FROM special_budget_rules WHERE year = ? ORDER BY effective_from DESC, id DESC LIMIT 1',
    [year]);
}

async function lockYear(conn, year) {
  await qall(conn, 'SELECT id FROM special_budget_rules WHERE year = ? ORDER BY id FOR UPDATE', [year]);
}

async function configsForYears(conn, years) {
  const list = Array.from(new Set(years.map(Number))).sort((a, b) => a - b);
  if (!list.length) return [];
  const rows = await qall(conn,
    `SELECT * FROM special_budget_rules WHERE year IN (${list.map(() => '?').join(',')})
      ORDER BY year, effective_from, id`, list);
  const latest = new Map();
  for (const r of rows) latest.set(Number(r.year), r); // 升序，后者覆盖前者
  return Array.from(latest.values());
}

// 年度已占用（一体化口径，v3.2.8）：
//  - 单期审批（installments<=1）仍 approved：占全额授权（first_year），不看排期金额；
//  - 单期已结清/已过期：只占已付未退（钱已出门，未承诺部分已在 close/expire 时 release）；
//  - 多期大额：仍按排期按年占用（SUM − 已释放 − 已退款），真·时间分期。
// 禁止把「仍 approved 的单期授权」与「其排期金额」相加，否则双计。
// username 可选：台账 self 口径只算本人占用；审批闸门仍传空 = 全局（年度上限共享）。
async function committedForYear(conn, year, username) {
  const uw = username ? ' AND a.username = ?' : '';
  const uwA = username ? ' AND username = ?' : '';
  const p = username ? [username] : [];
  const multi = await qone(conn,
    `SELECT COALESCE(SUM(s.amount), 0) AS total,
            COALESCE(SUM(CASE WHEN s.status = 'released' THEN s.amount ELSE 0 END), 0) AS released,
            COALESCE(SUM(s.refund_amount), 0) AS refunded
       FROM special_budget_schedules s
       JOIN special_budget_approvals a ON a.id = s.approval_id
      WHERE s.year = ? AND COALESCE(a.installments, 1) > 1${uw}`, [year].concat(p));
  const singleActive = await qone(conn,
    `SELECT COALESCE(SUM(approved_amount), 0) AS s
       FROM special_budget_approvals
      WHERE status = 'approved' AND COALESCE(installments, 1) <= 1
        AND first_year = ?${uwA}`, [year].concat(p));
  const singleSettled = await qone(conn,
    `SELECT COALESCE(SUM(s.amount - COALESCE(s.refund_amount, 0)), 0) AS s
       FROM special_budget_schedules s
       JOIN special_budget_approvals a ON a.id = s.approval_id
      WHERE s.year = ? AND COALESCE(a.installments, 1) <= 1
        AND a.status IN ('closed', 'expired')
        AND s.paid_at IS NOT NULL AND s.status <> 'released'${uw}`, [year].concat(p));
  const multiOcc = Math.max(0, Number(multi.total) - Number(multi.released) - Number(multi.refunded));
  return R.round2(multiOcc + Number(singleActive.s) + Number(singleSettled.s));
}

function nextScheduleSeq(conn, approvalId) {
  return qone(conn,
    'SELECT COALESCE(MAX(seq), 0) AS m FROM special_budget_schedules WHERE approval_id = ?',
    [approvalId]).then(r => Number(r && r.m) + 1);
}

async function releaseUnpaidSchedule(conn, sched, opts) {
  const o = opts || {};
  if (!sched || !['planned', 'overdue'].includes(sched.status)) return null;
  await conn.query("UPDATE special_budget_schedules SET status = 'released' WHERE id = ?", [sched.id]);
  const updated = await qone(conn, 'SELECT * FROM special_budget_schedules WHERE id = ?', [sched.id]);
  await audit.appendEvent(conn, {
    approvalId: sched.approval_id,
    orderId: sched.order_id == null ? null : sched.order_id,
    scheduleId: sched.id,
    eventType: 'release',
    amount: R.round2(sched.amount),
    actor: o.actor || 'system:link-sync',
    at: o.now instanceof Date ? o.now : new Date(),
    ip: o.ip,
    reason: o.reason || '承诺变更，释放待付排期',
    before: scheduleView(sched),
    after: scheduleView(updated),
    ruleVersion: o.ruleVersion || null,
  });
  return updated;
}

// 单期：付款排期金额 = Σ active 关联（承诺）。关联/解除/调整后调用，保证排期与承诺收敛。
async function syncCommitmentSchedules(conn, appr, opts) {
  const o = opts || {};
  if (!appr || Number(appr.installments || 1) > 1) return [];
  const links = await qall(conn,
    "SELECT * FROM special_budget_links WHERE approval_id = ? AND status = 'active' ORDER BY id",
    [appr.id]);
  const unpaid = await qall(conn,
    `SELECT * FROM special_budget_schedules
      WHERE approval_id = ? AND status IN ('planned', 'overdue') ORDER BY seq FOR UPDATE`,
    [appr.id]);
  const now = o.now instanceof Date ? o.now : new Date();
  const out = [];

  if (!links.length) {
    for (const s of unpaid) {
      const rel = await releaseUnpaidSchedule(conn, s, {
        now, ip: o.ip, actor: o.actor, ruleVersion: appr.rule_version,
        reason: '关联已全部解除，释放待付排期',
      });
      if (rel) out.push(rel);
    }
    return out;
  }

  // 多单：每张活关联对应一条待付排期（必挂订单）；单单：一条排期绑定该单。
  const byOrder = new Map();
  for (const l of links) byOrder.set(Number(l.order_id), R.round2(l.linked_amount));

  const unpaidByOrder = new Map();
  const unbound = [];
  for (const s of unpaid) {
    if (s.order_id != null) unpaidByOrder.set(Number(s.order_id), s);
    else unbound.push(s);
  }

  // 释放已无对应关联的待付排期
  for (const [oid, s] of unpaidByOrder) {
    if (!byOrder.has(oid)) {
      const rel = await releaseUnpaidSchedule(conn, s, {
        now, ip: o.ip, actor: o.actor, ruleVersion: appr.rule_version,
        reason: '关联已解除，释放对应待付排期',
      });
      if (rel) out.push(rel);
      unpaidByOrder.delete(oid);
    }
  }

  // 遗留无主排期（旧模型批准时生成、order_id 为空）：单关联时改绑，多关联时按承诺改额后由后续绑定消化
  if (unbound.length && byOrder.size === 1) {
    const only = unbound[0];
    const [oid, amt] = Array.from(byOrder.entries())[0];
    await conn.query(
      'UPDATE special_budget_schedules SET amount = ?, order_id = ?, due_date = ?, year = ?, month = ? WHERE id = ?',
      [amt, oid, T.monthEndDate(Number(appr.first_year) || new Date().getFullYear(),
        Number(appr.first_month) || (R.beijingParts(now).month)),
      Number(appr.first_year) || R.beijingParts(now).year,
      Number(appr.first_month) || R.beijingParts(now).month,
      only.id]);
    const upd = await qone(conn, 'SELECT * FROM special_budget_schedules WHERE id = ?', [only.id]);
    unpaidByOrder.set(oid, upd);
    out.push(upd);
    for (const extra of unbound.slice(1)) {
      const rel = await releaseUnpaidSchedule(conn, extra, {
        now, ip: o.ip, actor: o.actor, ruleVersion: appr.rule_version,
        reason: '承诺已由单条排期覆盖，释放多余待付排期',
      });
      if (rel) out.push(rel);
    }
  } else if (unbound.length && byOrder.size !== 1) {
    // 多单却只有无主排期：改为按各单建排期，旧无主排期先释放
    for (const s of unbound) {
      const rel = await releaseUnpaidSchedule(conn, s, {
        now, ip: o.ip, actor: o.actor, ruleVersion: appr.rule_version,
        reason: '多单拆付改为按单排期，释放无主待付排期',
      });
      if (rel) out.push(rel);
    }
  }

  const bj = R.beijingParts(now);
  const fy = Number(appr.first_year) || bj.year;
  const fm = Number(appr.first_month) || bj.month;
  const due = T.monthEndDate(fy, fm);

  for (const [oid, amt] of byOrder) {
    const existing = unpaidByOrder.get(oid);
    if (existing) {
      if (Math.abs(Number(existing.amount) - amt) > 0.005) {
        await conn.query('UPDATE special_budget_schedules SET amount = ? WHERE id = ?', [amt, existing.id]);
        const upd = await qone(conn, 'SELECT * FROM special_budget_schedules WHERE id = ?', [existing.id]);
        out.push(upd);
      }
    } else {
      // 该单已有已付排期则不再新建待付（避免重复收钱）
      const paid = await qone(conn,
        `SELECT id FROM special_budget_schedules
          WHERE approval_id = ? AND order_id = ? AND paid_at IS NOT NULL LIMIT 1`,
        [appr.id, oid]);
      if (paid) continue;
      const seq = await nextScheduleSeq(conn, appr.id);
      const [ins] = await conn.query(
        `INSERT INTO special_budget_schedules
           (approval_id, seq, due_date, year, month, amount, status, order_id)
         VALUES (?,?,?,?,?,?, 'planned', ?)`,
        [appr.id, seq, due, fy, fm, amt, oid]);
      const created = await qone(conn, 'SELECT * FROM special_budget_schedules WHERE id = ?', [Number(ins.insertId)]);
      out.push(created);
    }
  }
  return out;
}

// 某月已批普通 / 某日已批周六追加（全局额度，不含当前审批）
async function monthAgg(conn, year, month, dateStr, excludeId) {
  const b = T.monthBounds(year, month);
  const ex = excludeId ? ' AND id <> ?' : '';
  const p1 = [b.start, b.end].concat(excludeId ? [excludeId] : []);
  // closed（结清）仍占当月 800/周六名额，与 summary 同口径；同月退款恢复。
  const normal = await qone(conn,
    `SELECT COALESCE(SUM(approved_amount), 0) AS s FROM special_budget_approvals
      WHERE type = 'normal' AND status IN ('approved', 'closed')
        AND applied_at >= ? AND applied_at < ?${ex}`, p1);
  const dayStart = `${dateStr} 00:00:00`;
  const dayEnd = `${T.nextDate(dateStr)} 00:00:00`;
  const p2 = [dayStart, dayEnd].concat(excludeId ? [excludeId] : []);
  const sat = await qone(conn,
    `SELECT COALESCE(SUM(approved_amount), 0) AS s FROM special_budget_approvals
      WHERE type = 'additional' AND status IN ('approved', 'closed')
        AND applied_at >= ? AND applied_at < ?${ex}`, p2);
  // 同月退款恢复当月 800；跨月/跨年退款不恢复原月、不结转（§3.6）。
  const sameMonthRefund = await qone(conn,
    `SELECT COALESCE(SUM(e.amount), 0) AS s
       FROM special_budget_events e
       JOIN special_budget_schedules sc ON sc.id = e.schedule_id
       JOIN special_budget_approvals a ON a.id = e.approval_id
      WHERE e.event_type = 'refund' AND a.type = 'normal'
        AND a.status IN ('approved', 'closed')
        AND a.applied_at >= ? AND a.applied_at < ?
        AND e.at >= ? AND e.at < ?`,
    [b.start, b.end, b.start, b.end]);
  return {
    monthlyApproved: R.round2(Math.max(0, Number(normal.s) - Number(sameMonthRefund.s))),
    saturdayApproved: R.round2(sat.s),
  };
}

async function approvalRow(conn, id, username) {
  return qone(conn,
    `SELECT * FROM special_budget_approvals WHERE id = ?${username ? ' AND username = ?' : ''}`,
    username ? [id, username] : [id]);
}

async function lockApproval(conn, id, username) {
  const rows = await qall(conn,
    'SELECT * FROM special_budget_approvals WHERE id = ? AND username = ? FOR UPDATE',
    [id, username]);
  return rows[0] || null;
}

async function schedulesOf(conn, approvalId) {
  return qall(conn,
    'SELECT * FROM special_budget_schedules WHERE approval_id = ? ORDER BY seq', [approvalId]);
}

async function linksOf(conn, approvalId) {
  return qall(conn,
    'SELECT * FROM special_budget_links WHERE approval_id = ? ORDER BY id', [approvalId]);
}

function newApprovalNo(bj) {
  const rand = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `SB${bj.year}${pad(bj.month)}${pad(bj.day)}-${rand}`.slice(0, 32);
}

function planSummary(plan) {
  return {
    total: plan.total,
    installments: plan.installments_count,
    first: plan.first,
    last: plan.last,
    monthly_base: plan.monthly_base,
    monthly_last: plan.monthly_last,
    segments: plan.segments,
    cross_year_allowed: plan.cross_year_allowed,
    note: plan.note,
  };
}

function normalizeInstallments(v, type) {
  const n = v === undefined || v === null ? 1 : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > SCH.MAX_INSTALLMENTS) {
    throw new BizError('INVALID_INSTALLMENTS', `分期期数需为 1~${SCH.MAX_INSTALLMENTS} 的整数`, 400);
  }
  if (type !== 'large' && n !== 1) {
    throw new BizError('INVALID_INSTALLMENTS', '仅大额采购可以分期', 400);
  }
  return n;
}

function assertAmount(v, field) {
  const n = num(v);
  if (!Number.isFinite(n) || n <= 0) throw new BizError('INVALID_AMOUNT', `${field}必须大于 0`, 400);
  if (n > R.MAX_AMOUNT) throw new BizError('AMOUNT_TOO_LARGE', `${field}不能超过 ${R.MAX_AMOUNT}`, 400);
  if (!R.hasAtMost2Decimals(n)) throw new BizError('INVALID_AMOUNT', `${field}最多两位小数`, 400);
  return R.round2(n);
}

// ---------------- 提交 ----------------
async function submit(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const now = o.now instanceof Date ? o.now : new Date();
  const bj = R.beijingParts(now);
  const type = String(o.type || '');
  if (!TYPES.includes(type)) throw new BizError('INVALID_TYPE', '申请类型只能是 normal / additional / large', 400);
  const amount = assertAmount(o.amount, '申请金额');
  const purpose = requireText(o.purpose, 'purpose', 500);
  const installments = normalizeInstallments(o.installments, type);
  const note = o.note == null ? null : String(o.note).slice(0, 2000);

  const requestHash = idem.hash({ type, amount, purpose, installments, note });

  return idem.run({ username, scope: 'approval.submit', key: o.idemKey, requestHash }, async conn => {
    const cfgRow = await latestConfigRow(conn, bj.year);
    if (!cfgRow) throw new BizError('CONFIG_MISSING', `${bj.year} 年未配置特殊预算`, 400);
    const config = R.configView(cfgRow);
    const committed = await committedForYear(conn, bj.year);
    const agg = await monthAgg(conn, bj.year, bj.month, T.bjDate(now), null);

    let calc;
    const v = R.validateApplication({
      type, amount, at: now, config,
      monthlyApproved: agg.monthlyApproved,
      annualCommitted: committed,
      saturdayApprovedToday: agg.saturdayApproved,
    });
    if (!v.ok) ruleFail(v);
    if (type === 'large') {
      const plan = SCH.buildInstallmentSchedule({
        total: amount, installments,
        firstYear: bj.year, firstMonth: bj.month,
        crossYearAllowed: config.cross_year_allowed === 1,
      });
      if (!plan.ok) ruleFail(plan);
      const years = plan.segments.map(s => s.year);
      const configs = await configsForYears(conn, years);
      const yearlyCommitted = {};
      for (const y of years) yearlyCommitted[y] = await committedForYear(conn, y);
      const annual = R.checkAnnualAvailability({ segments: plan.segments, yearlyCommitted, configs });
      if (!annual.ok) ruleFail(annual);
      calc = Object.assign({}, v.calculation, { schedule: planSummary(plan), annual_years: annual.years });
    } else {
      calc = v.calculation;
    }

    const approvalNo = newApprovalNo(bj);
    const expiresAt = T.monthEndDateTime(bj.year, bj.month);
    const [ins] = await conn.query(
      `INSERT INTO special_budget_approvals
         (approval_no, username, type, purpose, requested_amount, status, rule_version,
          applied_at, expires_at, installments, first_year, first_month, note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [approvalNo, username, type, purpose, amount, 'pending', config.rule_version,
        T.bjDateTime(now), expiresAt, installments, bj.year, bj.month, note]);
    const id = Number(ins.insertId);
    const row = await approvalRow(conn, id);
    await audit.appendEvent(conn, {
      approvalId: id, eventType: 'submit', amount, actor: username, at: now, ip: o.ip,
      reason: null, before: null,
      after: { approval: approvalView(row), calculation: calc },
      ruleVersion: config.rule_version,
    });
    return {
      status: 201,
      body: { ok: true, approval: approvalView(row), calculation: calc },
      resourceId: id,
    };
  });
}

// ---------------- 驳回后重新提交（v3.4.20，§3.2.1） ----------------
const TYPE_TEXT = { normal: '普通申请', additional: '周六追加', large: '大额采购' };

// 自动生成变更摘要，写入 resubmit 事件 reason（便于时间线直接看出改了什么）
function resubmitDiff(appr, next) {
  const parts = [];
  const clip = s => { const t = String(s == null ? '' : s); return t.length > 30 ? t.slice(0, 30) + '…' : t; };
  if (appr.type !== next.type) parts.push(`类型 ${TYPE_TEXT[appr.type] || appr.type}→${TYPE_TEXT[next.type] || next.type}`);
  const oldAmt = R.round2(appr.requested_amount);
  if (Math.abs(oldAmt - next.amount) > 0.005) parts.push(`金额 ${oldAmt}→${next.amount}`);
  if (String(appr.purpose || '') !== String(next.purpose || '')) parts.push(`用途「${clip(appr.purpose)}」→「${clip(next.purpose)}」`);
  if ((Number(appr.installments) || 1) !== next.installments) parts.push(`分期 ${Number(appr.installments) || 1}→${next.installments} 期`);
  if (String(appr.note == null ? '' : appr.note) !== String(next.note == null ? '' : next.note)) parts.push('备注已修改');
  return (parts.length ? '修改：' + parts.join('；') : '内容未改，重新提交').slice(0, 500);
}

// 当前待审批周期是否来自「驳回后重新提交」：最近一次 submit/resubmit 事件为 resubmit 即视为重提单。
// 仅用于 approve 的窗口豁免判定（新提交的单最近事件一定是 submit）。
async function pendingCycleIsResubmit(conn, id) {
  const rows = await qall(conn,
    "SELECT event_type FROM special_budget_events WHERE approval_id = ? AND event_type IN ('submit','resubmit') ORDER BY id DESC LIMIT 1",
    [id]);
  return !!(rows[0] && rows[0].event_type === 'resubmit');
}

// 是否仍在「原申请当月」有效期内：已驳回 + 未过 expires_at + 当前年月等于原申请年月。
function canResubmitAt(row, now) {
  if (!row || row.status !== 'rejected' || !row.expires_at) return false;
  const ms = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(ms)) return false;
  const exp = row.expires_at instanceof Date ? row.expires_at.getTime() : new Date(row.expires_at).getTime();
  if (!Number.isFinite(exp) || ms > exp) return false;
  const bj = R.beijingParts(new Date(ms));
  if (!bj) return false;
  return Number(row.first_year) === bj.year && Number(row.first_month) === bj.month;
}

// 重新提交：同一张被驳回的申请单原地修改 → 回到 pending，approval_no 不变、事件链完整保留。
// 不受申请窗口日期限制；额度/门槛仍按重新提交时的占用重新校验（额度占用口径未变，驳回单本身不占额度）。
async function resubmit(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const now = o.now instanceof Date ? o.now : new Date();
  const bj = R.beijingParts(now);
  if (!bj) throw new BizError('INVALID_TIME', '时间格式无效', 400);
  const type = String(o.type || '');
  if (!TYPES.includes(type)) throw new BizError('INVALID_TYPE', '申请类型只能是 normal / additional / large', 400);
  const amount = assertAmount(o.amount, '申请金额');
  const purpose = requireText(o.purpose, 'purpose', 500);
  const installments = normalizeInstallments(o.installments, type);
  const note = o.note == null ? null : String(o.note).slice(0, 2000);

  const requestHash = idem.hash({ id, type, amount, purpose, installments, note });

  return idem.run({ username, scope: 'approval.resubmit', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    if (appr.status !== 'rejected') {
      throw new BizError('NOT_REJECTED', `审批单状态为 ${appr.status}，只有已驳回的申请可以修改后重新提交`, 409);
    }
    if (!canResubmitAt(appr, now)) {
      throw new BizError('RESUBMIT_EXPIRED', '原申请已过有效期（仅限原申请当月内修改后重新提交），请在新的申请窗口重新申请', 409);
    }

    const cfgRow = await latestConfigRow(conn, bj.year);
    if (!cfgRow) throw new BizError('CONFIG_MISSING', `${bj.year} 年未配置特殊预算`, 400);
    const config = R.configView(cfgRow);
    const committed = await committedForYear(conn, bj.year);
    const agg = await monthAgg(conn, bj.year, bj.month, T.bjDate(now), null);

    let calc;
    const v = R.validateApplication({
      type, amount, at: now, config, skipWindow: true,
      monthlyApproved: agg.monthlyApproved,
      annualCommitted: committed,
      saturdayApprovedToday: agg.saturdayApproved,
    });
    if (!v.ok) ruleFail(v);
    if (type === 'large') {
      const plan = SCH.buildInstallmentSchedule({
        total: amount, installments,
        firstYear: bj.year, firstMonth: bj.month,
        crossYearAllowed: config.cross_year_allowed === 1,
      });
      if (!plan.ok) ruleFail(plan);
      const years = plan.segments.map(s => s.year);
      const configs = await configsForYears(conn, years);
      const yearlyCommitted = {};
      for (const y of years) yearlyCommitted[y] = await committedForYear(conn, y);
      const annual = R.checkAnnualAvailability({ segments: plan.segments, yearlyCommitted, configs });
      if (!annual.ok) ruleFail(annual);
      calc = Object.assign({}, v.calculation, { schedule: planSummary(plan), annual_years: annual.years });
    } else {
      calc = Object.assign({}, v.calculation);
    }
    // 重提的审计留痕：记录窗口日期被豁免（window.bypassed=true），额度等校验结果与普通提交同口径
    calc.window = v.window;

    const expiresAt = T.monthEndDateTime(bj.year, bj.month);
    await conn.query(
      `UPDATE special_budget_approvals
          SET type = ?, purpose = ?, requested_amount = ?, status = 'pending', rule_version = ?,
              applied_at = ?, expires_at = ?, installments = ?, first_year = ?, first_month = ?, note = ?,
              approved_amount = NULL, approved_at = NULL, second_confirmed_by = NULL, second_confirmed_at = NULL
        WHERE id = ?`,
      [type, purpose, amount, config.rule_version, T.bjDateTime(now), expiresAt, installments,
        bj.year, bj.month, note, id]);
    const updated = await approvalRow(conn, id);
    await audit.appendEvent(conn, {
      approvalId: id, eventType: 'resubmit', amount, actor: username, at: now, ip: o.ip,
      reason: resubmitDiff(appr, { type, amount, purpose, installments, note }),
      before: approvalView(appr),
      after: { approval: approvalView(updated), calculation: calc },
      ruleVersion: config.rule_version,
    });
    return {
      status: 200,
      body: { ok: true, approval: approvalView(updated), calculation: calc, resubmitted: true },
      resourceId: id,
    };
  });
}

// ---------------- 过期处理 ----------------
// 申请只在申请当月有效；审批前若已过期，先落 expire 事件再拒绝，避免 pending 永久悬挂。
async function expireIfDue(opts) {
  const o = opts || {};
  const id = requireId(o.id);
  const username = requireUsername(o.username);
  const now = o.now instanceof Date ? o.now : new Date();
  return require('./tx').withTransaction(async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr || appr.status !== 'pending' || !appr.expires_at) return false;
    if (now.getTime() <= new Date(appr.expires_at).getTime()) return false;
    await conn.query("UPDATE special_budget_approvals SET status = 'expired' WHERE id = ?", [id]);
    await audit.appendEvent(conn, {
      approvalId: id, eventType: 'expire',
      amount: Number(appr.approved_amount == null ? appr.requested_amount : appr.approved_amount),
      actor: 'system:expire', at: now, ip: o.ip, reason: '申请当月未审批，自动过期',
      before: approvalView(appr), after: { status: 'expired' }, ruleVersion: appr.rule_version,
    });
    return true;
  });
}

// ---------------- 批准 ----------------
async function approve(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const now = o.now instanceof Date ? o.now : new Date();
  const secondConfirm = o.secondConfirm === true;
  const reason = o.reason == null || String(o.reason).trim() === '' ? null : String(o.reason).trim().slice(0, 500);
  const installmentsInput = o.installments === undefined ? null : o.installments;

  await expireIfDue({ id, username, now, ip: o.ip });

  const requestHash = idem.hash({
    id,
    approvedAmount: o.approvedAmount === undefined ? null : num(o.approvedAmount),
    installments: installmentsInput,
    secondConfirm, reason,
  });

  return idem.run({ username, scope: 'approval.approve', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    if (appr.status === 'expired') throw new BizError('APPROVAL_EXPIRED', '审批单已过期', 409);
    if (appr.status !== 'pending') throw new BizError('NOT_PENDING', `审批单状态为 ${appr.status}，不能批准`, 409);

    const bj = R.beijingParts(appr.applied_at);
    if (!bj) throw new BizError('INVALID_APPLIED_AT', '审批单申请时间异常', 500);

    const reviewedAmount = o.approvedAmount === undefined || o.approvedAmount === null
      ? R.round2(appr.requested_amount)
      : assertAmount(o.approvedAmount, '批准金额');
    const requested = R.round2(appr.requested_amount);
    if (reviewedAmount > requested + 0.005) {
      throw new BizError('APPROVAL_AMOUNT_EXCEEDED', `批准金额不能超过申请金额 ${requested}`, 400);
    }
    const type = appr.type;
    const installments = installmentsInput === null
      ? normalizeInstallments(appr.installments, type)
      : normalizeInstallments(installmentsInput, type);

    // 锁申请年度配置行（所有审批先锁本年度行，按年升序；与配置修改互斥）
    await lockYear(conn, bj.year);
    const cfgRow = await latestConfigRow(conn, bj.year);
    if (!cfgRow) throw new BizError('CONFIG_MISSING', `${bj.year} 年未配置特殊预算`, 400);
    const config = R.configView(cfgRow);

    if (type === 'large' && !secondConfirm) {
      throw new BizError('SECOND_CONFIRM_REQUIRED', '大额采购需要同一账号二次确认', 428);
    }

    let plan = null;
    let years = [bj.year];
    if (type === 'large') {
      plan = SCH.buildInstallmentSchedule({
        total: reviewedAmount, installments,
        firstYear: bj.year, firstMonth: bj.month,
        crossYearAllowed: config.cross_year_allowed === 1,
      });
      if (!plan.ok) ruleFail(plan);
      years = plan.segments.map(s => s.year);
      for (const y of years) {
        if (y !== bj.year) await lockYear(conn, y);
      }
    }

    const committed = await committedForYear(conn, bj.year);
    const agg = await monthAgg(conn, bj.year, bj.month, T.bjDate(appr.applied_at), id);
    // 驳回后重新提交的单：重提发生在非窗口日，批准时同样只跳过窗口日期校验（§3.2.1），额度等校验不变。
    const resubmittedCycle = await pendingCycleIsResubmit(conn, id);
    let calc;
    const v = R.validateApplication({
      type, amount: reviewedAmount, at: appr.applied_at, config,
      monthlyApproved: agg.monthlyApproved,
      annualCommitted: committed,
      saturdayApprovedToday: agg.saturdayApproved,
      skipWindow: resubmittedCycle,
    });
    if (!v.ok) ruleFail(v);

    if (type === 'large') {
      const configs = await configsForYears(conn, years);
      const yearlyCommitted = {};
      for (const y of years) yearlyCommitted[y] = await committedForYear(conn, y);
      const annual = R.checkAnnualAvailability({ segments: plan.segments, yearlyCommitted, configs });
      if (!annual.ok) ruleFail(annual);
      calc = Object.assign({}, v.calculation, { schedule: planSummary(plan), annual_years: annual.years });
    } else {
      calc = v.calculation;
    }

    await conn.query(
      `UPDATE special_budget_approvals
          SET approved_amount = ?, status = 'approved', approved_at = ?,
              rule_version = ?, installments = ?, first_year = ?, first_month = ?,
              second_confirmed_by = ?, second_confirmed_at = ?
        WHERE id = ?`,
      [reviewedAmount, T.bjDateTime(now), config.rule_version, installments, bj.year, bj.month,
        type === 'large' ? username : null, type === 'large' ? T.bjDateTime(now) : null, id]);

    // 一体化：批准只占额度，不生成付款账单。
    // 单期（installments<=1）排期在关联时按承诺（Σ关联）创建；
    // 仅大额多期（installments>1）保留真·时间分期，批准时按期生成。
    if (plan && installments > 1) {
      for (const e of plan.entries) {
        await conn.query(
          `INSERT INTO special_budget_schedules
             (approval_id, seq, due_date, year, month, amount, status)
           VALUES (?,?,?,?,?,?, 'planned')`,
          [id, e.seq, e.due_date, e.year, e.month, e.amount]);
      }
    }

    const updated = await approvalRow(conn, id);
    const schedules = await schedulesOf(conn, id);
    await audit.appendEvent(conn, {
      approvalId: id, eventType: 'approve', amount: reviewedAmount, actor: username, at: now, ip: o.ip,
      reason, before: approvalView(appr),
      after: {
        approval: approvalView(updated),
        schedules: schedules.map(scheduleView),
        calculation: calc,
      },
      ruleVersion: config.rule_version,
    });
    return {
      status: 200,
      body: {
        ok: true,
        approval: approvalView(updated),
        schedules: schedules.map(scheduleView),
        calculation: calc,
        second_confirmed: type === 'large',
      },
      resourceId: id,
    };
  });
}

// ---------------- 驳回 / 取消 ----------------
async function reject(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const now = o.now instanceof Date ? o.now : new Date();
  const reason = requireText(o.reason, 'reason', 500);
  const requestHash = idem.hash({ id, reason });
  return idem.run({ username, scope: 'approval.reject', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    if (appr.status !== 'pending') throw new BizError('NOT_PENDING', `审批单状态为 ${appr.status}，不能驳回`, 409);
    await conn.query("UPDATE special_budget_approvals SET status = 'rejected' WHERE id = ?", [id]);
    const updated = await approvalRow(conn, id);
    await audit.appendEvent(conn, {
      approvalId: id, eventType: 'reject', amount: Number(appr.requested_amount),
      actor: username, at: now, ip: o.ip, reason,
      before: approvalView(appr), after: approvalView(updated), ruleVersion: appr.rule_version,
    });
    return { status: 200, body: { ok: true, approval: approvalView(updated) }, resourceId: id };
  });
}

async function cancel(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const now = o.now instanceof Date ? o.now : new Date();
  const reason = o.reason == null || String(o.reason).trim() === '' ? '申请人取消' : String(o.reason).trim().slice(0, 500);
  const requestHash = idem.hash({ id, reason });
  return idem.run({ username, scope: 'approval.cancel', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    if (appr.status !== 'pending') throw new BizError('NOT_PENDING', `审批单状态为 ${appr.status}，不能取消`, 409);
    await conn.query("UPDATE special_budget_approvals SET status = 'cancelled' WHERE id = ?", [id]);
    const updated = await approvalRow(conn, id);
    await audit.appendEvent(conn, {
      approvalId: id, eventType: 'cancel', amount: Number(appr.requested_amount),
      actor: username, at: now, ip: o.ip, reason,
      before: approvalView(appr), after: approvalView(updated), ruleVersion: appr.rule_version,
    });
    return { status: 200, body: { ok: true, approval: approvalView(updated) }, resourceId: id };
  });
}

// ---------------- 关联采购单 ----------------
async function linkOrder(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const orderId = requireId(o.orderId);
  const now = o.now instanceof Date ? o.now : new Date();
  const amountInput = o.amount === undefined || o.amount === null ? null : num(o.amount);
  const requestHash = idem.hash({ id, orderId, amount: amountInput });

  return idem.run({ username, scope: 'approval.link', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    if (appr.status !== 'approved') {
      throw new BizError('APPROVAL_NOT_APPROVED', `审批单状态为 ${appr.status}，不能关联采购单`, 409);
    }
    if (appr.expires_at && now.getTime() > new Date(appr.expires_at).getTime()) {
      throw new BizError('APPROVAL_EXPIRED', '审批单已过期', 409);
    }

    const user = await qone(conn, 'SELECT id FROM users WHERE username = ?', [username]);
    if (!user) throw new BizError('USER_NOT_FOUND', '用户不存在', 404);

    const orders = await qall(conn,
      'SELECT * FROM purchase_orders WHERE id = ? AND user_id = ? FOR UPDATE', [orderId, user.id]);
    const order = orders[0];
    if (!order) throw new BizError('ORDER_NOT_FOUND', '采购单不存在', 404);
    // 已归档的「完成单」允许关联（审批可能发生在采购完成之后，用于事后归集特殊预算），
    // 仅取消/已退这类作废单不能关联。
    if (['已取消', '已退'].includes(order.status)) {
      throw new BizError('ORDER_NOT_LINKABLE', `采购单状态为 ${order.status}，不能关联`, 409);
    }
    // 极速免审单不走审批，业务上不可能进特殊预算；选择器同样过滤，这里兜底防直连 API。
    if (Number(order.is_quick) === 1) {
      throw new BizError('ORDER_QUICK_EXEMPT', '极速免审采购单不能关联特殊预算', 409);
    }
    if (order.budget_type !== 'general' || order.special_approval_id != null) {
      throw new BizError('ORDER_ALREADY_SPECIAL', '采购单已属于特殊预算', 409);
    }
    const active = await qone(conn,
      "SELECT id, approval_id FROM special_budget_links WHERE order_id = ? AND status = 'active' LIMIT 1",
      [orderId]);
    if (active) throw new BizError('ORDER_ALREADY_LINKED', '采购单已被特殊预算审批占用', 409);

    const orderTotal = R.round2((Number(order.price_paid) || 0) * (Number(order.qty) || 1));
    if (orderTotal <= 0) throw new BizError('ORDER_AMOUNT_INVALID', '采购单金额必须大于 0', 400);
    const linkedAmount = amountInput === null ? orderTotal : R.round2(amountInput);
    if (!Number.isFinite(linkedAmount) || linkedAmount <= 0) {
      throw new BizError('INVALID_AMOUNT', '关联金额必须大于 0', 400);
    }
    if (Math.abs(linkedAmount - orderTotal) > 0.005) {
      throw new BizError('LINK_AMOUNT_MISMATCH', `关联金额必须等于采购单总额 ${orderTotal}`, 400);
    }

    const sum = await qone(conn,
      "SELECT COALESCE(SUM(linked_amount), 0) AS s FROM special_budget_links WHERE approval_id = ? AND status = 'active'",
      [id]);
    const approved = R.round2(appr.approved_amount);
    const used = R.round2(sum.s);
    const remaining = R.round2(Math.max(0, approved - used));
    if (linkedAmount > remaining + 0.005) {
      throw new BizError('LINK_EXCEEDS_APPROVED', `超出批准金额：剩余可关联 ${remaining}`, 409, {
        approved_amount: approved, linked: used, remaining, order_total: orderTotal,
      });
    }

    // 多期（installments>1）保留时间分期：关联金额不得超过剩余待付。
    // 单期：关联即创建/同步付款排期（金额=Σ承诺），不再因「尚无排期」拒绝关联。
    if (Number(appr.installments || 1) > 1) {
      const payable = await qone(conn,
        `SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS c
           FROM special_budget_schedules
          WHERE approval_id = ? AND status IN ('planned', 'overdue')`,
        [id]);
      const payableTotal = R.round2(payable && payable.s);
      const payableCount = Number(payable && payable.c) || 0;
      if (payableCount === 0 || linkedAmount > payableTotal + 0.005) {
        throw new BizError('LINK_EXCEEDS_PAYABLE',
          payableCount === 0
            ? '该审批已无待付分期，关联后无法付款'
            : `该审批剩余待付分期仅 ${payableTotal}，关联金额 ${linkedAmount} 超出`,
          409, { payable_total: payableTotal, payable_count: payableCount, order_total: orderTotal });
      }
    }

    await conn.query(
      `INSERT INTO special_budget_links
         (approval_id, order_id, link_type, linked_amount, status, linked_at)
       VALUES (?,?,?,?, 'active', ?)`,
      [id, orderId, 'order', linkedAmount, T.bjDateTime(now)]);
    await conn.query(
      "UPDATE purchase_orders SET budget_type = 'special', special_approval_id = ? WHERE id = ?",
      [id, orderId]);
    // 单期：付款排期金额收敛为承诺（Σ active 关联），并绑定订单。
    const synced = await syncCommitmentSchedules(conn, appr, {
      now, ip: o.ip, actor: username, ruleVersion: appr.rule_version,
    });
    const newOrder = await qone(conn, 'SELECT * FROM purchase_orders WHERE id = ?', [orderId]);
    const link = await qone(conn,
      'SELECT * FROM special_budget_links WHERE approval_id = ? AND order_id = ?', [id, orderId]);
    // 关联时固化商品快照，后续商品改名也能追溯当时关联的是什么
    const linkedInfo = (await orderInfoMap([orderId], username))[Number(orderId)] || null;
    await audit.appendEvent(conn, {
      approvalId: id, orderId, eventType: 'link', amount: linkedAmount, actor: username, at: now, ip: o.ip,
      reason: null,
      before: { order: { id: orderId, budget_type: order.budget_type, special_approval_id: order.special_approval_id } },
      after: {
        link: linkView(link),
        order: { id: orderId, budget_type: newOrder.budget_type, special_approval_id: Number(newOrder.special_approval_id) },
        order_info: linkedInfo,
        remaining_after: R.round2(remaining - linkedAmount),
        schedules: synced.map(scheduleView),
      },
      ruleVersion: appr.rule_version,
    });
    const schedulesNow = await schedulesOf(conn, id);
    return {
      status: 200,
      body: {
        ok: true,
        approval: approvalView(appr),
        link: linkView(link),
        schedules: schedulesNow.map(scheduleView),
        approved_amount: approved,
        linked_total: R.round2(used + linkedAmount),
        remaining: R.round2(remaining - linkedAmount),
      },
      resourceId: id,
    };
  });
}

// ---------------- 关联申请单（按供应商报价补建正式单） ----------------
// 关联选择器现在会列出「还没有任何采购单」的非免审申请单（对比中/已定点）。
// 这类申请单没有 orderId 可关联：先按其供应商报价补建一张「待下单」正式单（同时定点该供应商），
// 再复用 linkOrder 的完整校验与入账逻辑；关联失败则删除补建单并回退需求状态，避免留下孤儿单。
async function linkNeed(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const needId = requireId(o.needId);
  const supplierId = requireId(o.supplierId);
  const now = o.now instanceof Date ? o.now : new Date();

  // 先做只读预检：明显不可关联时不要补建子单。
  const pre = await db.one(
    'SELECT status, expires_at FROM special_budget_approvals WHERE id = ? AND username = ?',
    [id, username]);
  if (!pre) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
  if (pre.status !== 'approved') {
    throw new BizError('APPROVAL_NOT_APPROVED', `审批单状态为 ${pre.status}，不能关联采购单`, 409);
  }
  if (pre.expires_at && now.getTime() > new Date(pre.expires_at).getTime()) {
    throw new BizError('APPROVAL_EXPIRED', '审批单已过期', 409);
  }

  const resolved = await tx.withTransaction(async conn => {
    const need = await qone(conn,
      `SELECT n.* FROM purchase_needs n JOIN users u ON u.id = n.user_id
        WHERE n.id = ? AND u.username = ? FOR UPDATE`, [needId, username]);
    if (!need) throw new BizError('NEED_NOT_FOUND', '申请单不存在', 404);
    if (Number(need.is_quick) === 1) {
      throw new BizError('NEED_QUICK_EXEMPT', '极速免审申请单不能关联特殊预算', 409);
    }
    if (['已完成', '已取消'].includes(need.status)) {
      throw new BizError('NEED_NOT_LINKABLE', `申请单状态为 ${need.status}，不能关联`, 409);
    }
    const sup = await qone(conn,
      'SELECT * FROM purchase_suppliers WHERE id = ? AND need_id = ? AND user_id = ?',
      [supplierId, needId, need.user_id]);
    if (!sup) throw new BizError('SUPPLIER_NOT_FOUND', '供应商不存在', 404);

    const formal = await qone(conn,
      `SELECT * FROM purchase_orders WHERE need_id = ? AND supplier_id = ? AND role = 'formal'
        ORDER BY id DESC LIMIT 1 FOR UPDATE`, [needId, supplierId]);
    if (formal && !['已取消', '已退'].includes(formal.status)) {
      return { orderId: formal.id, created: false, wasDecided: need.status === '已定点' };
    }
    const price = R.round2(Number(sup.price) || 0);
    if (!(price > 0)) {
      throw new BizError('ORDER_AMOUNT_INVALID', '该供应商报价必须大于 0 才能关联', 400);
    }
    const wasDecided = need.status === '已定点';
    const [ins] = await conn.query(
      `INSERT INTO purchase_orders (user_id,need_id,supplier_id,role,qty,price_paid,status,installments,installment_amount,
         installment_start,installment_paid,date_ms,image_ref,note,is_quick,created_at_text)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [need.user_id, needId, supplierId, 'formal', 1, price, '待下单', 0, 0, '', 0, null, '',
        '特殊预算关联补建', 0, H.bjNow()]);
    const orderId = ins.insertId;
    await conn.query(
      `UPDATE purchase_needs SET status = '已定点', selected_supplier_id = COALESCE(selected_supplier_id, ?),
         decided_at = COALESCE(decided_at, ?), updated_at = NOW() WHERE id = ?`,
      [supplierId, H.bjNow(), needId]);
    return { orderId, created: true, wasDecided };
  });

  try {
    return await linkOrder({
      username, id, orderId: resolved.orderId, idemKey: o.idemKey, ip: o.ip, now,
    });
  } catch (e) {
    if (resolved.created) {
      // 关联校验失败：撤掉刚补建的单；若该需求已无任何正式单，再把定点状态回退到对比中。
      try {
        await tx.withTransaction(async conn => {
          await conn.query(
            "DELETE FROM purchase_orders WHERE id = ? AND status = '待下单' AND budget_type = 'general' AND special_approval_id IS NULL",
            [resolved.orderId]);
          const cnt = await qone(conn,
            "SELECT COUNT(*) AS c FROM purchase_orders WHERE need_id = ? AND role = 'formal'", [needId]);
          if (!Number(cnt && cnt.c) && !resolved.wasDecided) {
            await conn.query(
              "UPDATE purchase_needs SET status = '对比中', selected_supplier_id = NULL, decided_at = NULL, updated_at = NOW() WHERE id = ? AND status = '已定点'",
              [needId]);
          }
        });
      } catch (x) {
        // 回滚失败也不能掩盖原始错误；孤儿待下单单可在采购页手动删除。
        console.error('linkNeed cleanup failed:', needId, resolved.orderId, x && x.message);
      }
    }
    throw e;
  }
}

// ---------------- 手动解除关联 ----------------
// 未绑定退款仍会因「还有生效关联」而无法释放未到期分期；这里提供一个显式出口。
// 只允许解除仍未有已付未退分期的订单，避免把付款留在已释放的关联上变成新的死路。
async function unlinkOrder(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const orderId = requireId(o.orderId);
  const now = o.now instanceof Date ? o.now : new Date();
  const reason = requireText(o.reason, 'reason', 500, true) || '手动解除关联';
  const requestHash = idem.hash({ id, orderId, reason });

  return idem.run({ username, scope: 'approval.unlink', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    // approved=正常解除；expired=过期后兜底清理；closed=结清后仍可能有活关联
// （已付未退会由下方 ORDER_HAS_PAID_SCHEDULE 拦住，不会把付款变孤儿）。
    if (!['approved', 'expired', 'closed'].includes(appr.status)) {
      throw new BizError('APPROVAL_NOT_APPROVED', `审批单状态为 ${appr.status}，不能解除关联`, 409);
    }
    const link = await qone(conn,
      `SELECT * FROM special_budget_links
        WHERE approval_id = ? AND order_id = ? AND status = 'active' FOR UPDATE`,
      [id, orderId]);
    if (!link) throw new BizError('LINK_NOT_FOUND', '生效关联不存在', 404);

    const paid = await qone(conn,
      `SELECT COUNT(*) AS c FROM special_budget_schedules
        WHERE approval_id = ? AND order_id = ? AND paid_at IS NOT NULL
          AND COALESCE(refund_amount, 0) < amount - 0.005`, [id, orderId]);
    if (Number(paid && paid.c) > 0) {
      throw new BizError('ORDER_HAS_PAID_SCHEDULE', '该采购单仍有已付未退分期，不能解除关联', 409, {
        order_id: orderId,
      });
    }
    // 未绑定已付分期（order_id IS NULL）无法归属到本单：解除后订单回一般报表，
    // 特殊预算现金仍计支出 → 同一笔钱重复计入。必须先按审批单退清未绑定分期。
    const unbound = await qone(conn,
      `SELECT COUNT(*) AS c FROM special_budget_schedules
        WHERE approval_id = ? AND order_id IS NULL AND paid_at IS NOT NULL
          AND COALESCE(refund_amount, 0) < amount - 0.005`, [id]);
    if (Number(unbound && unbound.c) > 0) {
      throw new BizError('APPROVAL_HAS_UNBOUND_PAID',
        '该审批单仍有未绑定的已付未退分期，解除关联会与特殊预算现金重复计入；请先按审批单退清未绑定分期', 409);
    }

    const order = await qone(conn,
      `SELECT id, status, budget_type, special_approval_id
         FROM purchase_orders WHERE id = ? FOR UPDATE`, [orderId]);
    await conn.query(
      "UPDATE special_budget_links SET status = 'released', released_at = ? WHERE id = ?",
      [T.bjDateTime(now), link.id]);
    if (order) {
      await conn.query(
        "UPDATE purchase_orders SET budget_type = 'general', special_approval_id = NULL WHERE id = ?",
        [orderId]);
    }
    // 单期：解除后同步释放/收敛该单待付排期（金额=Σ剩余承诺）
    const afterUnlink = await syncCommitmentSchedules(conn, appr, {
      now, ip: o.ip, actor: username, ruleVersion: appr.rule_version,
    });
    await audit.appendEvent(conn, {
      approvalId: id, orderId, eventType: 'unlink', amount: R.round2(link.linked_amount),
      actor: username, at: now, ip: o.ip, reason,
      before: {
        link: linkView(link),
        order: order ? {
          id: Number(order.id), status: order.status, budget_type: order.budget_type,
          special_approval_id: order.special_approval_id == null ? null : Number(order.special_approval_id),
        } : null,
      },
      after: {
        link: { id: Number(link.id), status: 'released' },
        order: order ? { id: orderId, budget_type: 'general', special_approval_id: null } : null,
        schedules: afterUnlink.map(scheduleView),
      },
      ruleVersion: appr.rule_version,
    });
    const newLink = await qone(conn, 'SELECT * FROM special_budget_links WHERE id = ?', [link.id]);
    const newOrder = order ? await qone(conn, 'SELECT * FROM purchase_orders WHERE id = ?', [orderId]) : null;
    return {
      status: 200,
      body: {
        ok: true,
        approval: approvalView(appr),
        released_link: linkView(newLink),
        restored_order: newOrder ? {
          order_id: Number(newOrder.id), status: newOrder.status,
          budget_type: newOrder.budget_type,
          special_approval_id: newOrder.special_approval_id == null ? null : Number(newOrder.special_approval_id),
        } : null,
        schedules: (await schedulesOf(conn, id)).map(scheduleView),
      },
      resourceId: Number(link.id),
    };
  });
}

// ---------------- 承诺调整（金额修正走 adjust，不走 refund） ----------------
// 下调某张已关联订单的承诺：link.linked_amount 与单期待付排期同步；不能低于该单已付未退。
async function adjust(opts) {
  const o = opts || {};
  const username = requireUsername(o.username);
  const id = requireId(o.id);
  const orderId = requireId(o.orderId);
  const now = o.now instanceof Date ? o.now : new Date();
  const newAmount = assertAmount(o.amount, '调整后承诺金额');
  const reason = o.reason == null || String(o.reason).trim() === ''
    ? '承诺随实付下调'
    : String(o.reason).trim().slice(0, 500);
  const requestHash = idem.hash({ id, orderId, amount: newAmount, reason });

  return idem.run({ username, scope: 'approval.adjust', key: o.idemKey, requestHash }, async conn => {
    const appr = await lockApproval(conn, id, username);
    if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
    if (appr.status !== 'approved') {
      throw new BizError('APPROVAL_NOT_APPROVED', `审批单状态为 ${appr.status}，不能调整承诺`, 409);
    }
    if (Number(appr.installments || 1) > 1) {
      throw new BizError('ADJUST_MULTI_UNSUPPORTED', '多期时间分期不支持按单调整承诺', 409);
    }
    const link = await qone(conn,
      `SELECT * FROM special_budget_links
        WHERE approval_id = ? AND order_id = ? AND status = 'active' FOR UPDATE`,
      [id, orderId]);
    if (!link) throw new BizError('LINK_NOT_FOUND', '生效关联不存在', 404);

    const oldAmount = R.round2(link.linked_amount);
    if (newAmount > oldAmount + 0.005) {
      throw new BizError('ADJUST_ONLY_DECREASE',
        `承诺只能下调：当前 ${oldAmount}，不能调到 ${newAmount}`, 409);
    }

    // 已付未退是现金底线，承诺不得低于已花的钱（假退款/超额退的另一面）
    const paidAgg = await qone(conn,
      `SELECT COALESCE(SUM(amount - COALESCE(refund_amount, 0)), 0) AS paid
         FROM special_budget_schedules
        WHERE approval_id = ? AND order_id = ? AND paid_at IS NOT NULL`,
      [id, orderId]);
    const paidNet = R.round2(paidAgg && paidAgg.paid);
    if (newAmount + 0.005 < paidNet) {
      throw new BizError('ADJUST_BELOW_PAID',
        `调整后承诺 ${newAmount} 不能低于该单已付未退 ${paidNet}`, 409, {
          paid_net: paidNet, new_amount: newAmount,
        });
    }

    // 多关联时下调后不得超过批准总额（总额本已 ≤ 批准，下调只会更松；仍兜底）
    const sum = await qone(conn,
      "SELECT COALESCE(SUM(linked_amount), 0) AS s FROM special_budget_links WHERE approval_id = ? AND status = 'active' AND id <> ?",
      [id, link.id]);
    const others = R.round2(sum.s);
    const approved = R.round2(appr.approved_amount);
    if (others + newAmount > approved + 0.005) {
      throw new BizError('LINK_EXCEEDS_APPROVED',
        `调整后合计 ${R.round2(others + newAmount)} 超出批准 ${approved}`, 409);
    }

    await conn.query(
      "UPDATE special_budget_links SET linked_amount = ? WHERE id = ?",
      [newAmount, link.id]);
    const synced = await syncCommitmentSchedules(conn, appr, {
      now, ip: o.ip, actor: username, ruleVersion: appr.rule_version,
    });
    const newLink = await qone(conn, 'SELECT * FROM special_budget_links WHERE id = ?', [link.id]);
    const schedules = await schedulesOf(conn, id);
    await audit.appendEvent(conn, {
      approvalId: id, orderId, eventType: 'adjust', amount: newAmount,
      actor: username, at: now, ip: o.ip, reason,
      before: { link: linkView(link), linked_amount: oldAmount },
      after: {
        link: linkView(newLink),
        linked_amount: newAmount,
        delta: R.round2(newAmount - oldAmount),
        schedules: schedules.map(scheduleView),
        synced: synced.map(scheduleView),
      },
      ruleVersion: appr.rule_version,
    });
    return {
      status: 200,
      body: {
        ok: true,
        approval: approvalView(appr),
        link: linkView(newLink),
        schedules: schedules.map(scheduleView),
        delta: R.round2(newAmount - oldAmount),
        linked_total: R.round2(others + newAmount),
        remaining: R.round2(approved - others - newAmount),
      },
      resourceId: Number(link.id),
    };
  });
}

// ---------------- 查询 ----------------
async function getApproval(username, id) {
  const u = requireUsername(username);
  const n = requireId(id);
  const appr = await db.one('SELECT * FROM special_budget_approvals WHERE id = ? AND username = ?', [n, u]);
  if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
  const schedules = await db.query('SELECT * FROM special_budget_schedules WHERE approval_id = ? ORDER BY seq', [n]);
  const links = await db.query('SELECT * FROM special_budget_links WHERE approval_id = ? ORDER BY id', [n]);
  const orderInfo = await orderInfoMap(
    schedules.map(s => s.order_id).concat(links.map(l => l.order_id)), u);
  const evs = await db.query(
    "SELECT after_json FROM special_budget_events WHERE approval_id = ? AND event_type IN ('approve','submit','resubmit') ORDER BY id DESC",
    [n]);
  let calculation = null;
  for (const e of evs) {
    let after = e.after_json;
    if (typeof after === 'string') { try { after = JSON.parse(after); } catch (err) { after = null; } }
    if (after && after.calculation) { calculation = after.calculation; break; }
  }
  const lastReject = await db.one(
    "SELECT reason, actor, at FROM special_budget_events WHERE approval_id = ? AND event_type = 'reject' ORDER BY id DESC LIMIT 1",
    [n]);
  const lastRejection = lastReject
    ? { reason: lastReject.reason, actor: lastReject.actor, at: T.bjDateTime(lastReject.at, true) }
    : null;
  const approval = Object.assign(approvalView(appr), {
    can_resubmit: canResubmitAt(appr, new Date()),
    reject_reason: lastRejection ? lastRejection.reason : null,
  });
  // 每期付款/每张关联单都带上实际采购商品与采购单信息（含已解除的历史关联），供审计追溯
  return {
    ok: true,
    approval,
    schedules: schedules.map(s => Object.assign(scheduleView(s), {
      order: s.order_id == null ? null : (orderInfo[Number(s.order_id)] || null),
    })),
    links: links.map(l => Object.assign(linkView(l), {
      order: orderInfo[Number(l.order_id)] || null,
    })),
    calculation,
    last_rejection: lastRejection,
  };
}

async function listApprovals(username, opts) {
  const u = requireUsername(username);
  const o = opts || {};
  const nowBj = R.beijingParts(new Date());
  const year = o.year === undefined || o.year === null || o.year === ''
    ? nowBj.year : Number(o.year);
  if (!Number.isInteger(year) || year < 2026 || year > 2100) {
    throw new BizError('INVALID_YEAR', 'year 需为 2026..2100 的整数', 400);
  }
  let month = null;
  if (o.month !== undefined && o.month !== null && o.month !== '') {
    month = Number(o.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new BizError('INVALID_MONTH', 'month 需为 1..12 的整数', 400);
    }
  }
  let status = null;
  if (o.status !== undefined && o.status !== null && o.status !== '') {
    status = String(o.status);
    if (!STATUSES.includes(status)) throw new BizError('INVALID_STATUS', 'status 无效', 400);
  }
  const params = [u];
  let where = 'username = ?';
  if (month) {
    const b = T.monthBounds(year, month);
    where += ' AND applied_at >= ? AND applied_at < ?';
    params.push(b.start, b.end);
  } else {
    where += ' AND applied_at >= ? AND applied_at < ?';
    params.push(`${year}-01-01 00:00:00`, `${year + 1}-01-01 00:00:00`);
  }
  if (status) { where += ' AND status = ?'; params.push(status); }
  const rows = await db.query(
    `SELECT * FROM special_budget_approvals WHERE ${where} ORDER BY applied_at DESC, id DESC LIMIT 200`,
    params);
  // 被驳回的单附带最近一次驳回原因 + 是否仍可修改后重新提交（当月有效期内）
  const rejectedIds = rows.filter(r => r.status === 'rejected').map(r => Number(r.id));
  const rejectBy = {};
  if (rejectedIds.length) {
    const marks = rejectedIds.map(() => '?').join(',');
    const revs = await db.query(
      `SELECT e.approval_id, e.reason, e.at, e.actor
         FROM special_budget_events e
         JOIN (SELECT approval_id, MAX(id) AS mid FROM special_budget_events
                WHERE event_type = 'reject' AND approval_id IN (${marks}) GROUP BY approval_id) x
           ON x.mid = e.id`,
      rejectedIds);
    for (const e of revs) {
      rejectBy[Number(e.approval_id)] = { reason: e.reason, at: T.bjDateTime(e.at, true), actor: e.actor };
    }
  }
  const now = new Date();
  const itemMap = await actualItemsByApproval(rows.map(r => r.id), u);
  return {
    ok: true, year, month, status,
    approvals: rows.map(r => Object.assign(approvalView(r), {
      can_resubmit: canResubmitAt(r, now),
      reject_reason: rejectBy[Number(r.id)] ? rejectBy[Number(r.id)].reason : null,
      actual_items: itemMap[Number(r.id)] || [],
    })),
  };
}

async function getAudit(username, id) {
  const u = requireUsername(username);
  const n = requireId(id);
  const appr = await db.one('SELECT * FROM special_budget_approvals WHERE id = ? AND username = ?', [n, u]);
  if (!appr) throw new BizError('APPROVAL_NOT_FOUND', '审批单不存在', 404);
  const events = await audit.listEvents(n);
  return { ok: true, approval: approvalView(appr), events };
}

module.exports = {
  TYPES,
  STATUSES,
  approvalView,
  scheduleView,
  linkView,
  orderInfoMap,
  actualItemsByApproval,
  latestConfigRow,
  committedForYear,
  submit,
  resubmit,
  approve,
  reject,
  cancel,
  linkOrder,
  linkNeed,
  unlinkOrder,
  adjust,
  expireIfDue,
  getApproval,
  listApprovals,
  getAudit,
};
