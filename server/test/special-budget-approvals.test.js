'use strict';
// 特殊预算 v3.2.1 服务层测试（只操作 purchase_app_test 隔离库）
// 覆盖：申请窗口/月度 800/周六追加/年度上限/大额分期与跨年/二次确认/并发超额/
//       配置修改（二次确认+理由+不低于占用+历史只读+版本+审计）/幂等/关联采购单/审计失败回滚/过期
// 用法: PURCHASE_DB_NAME=purchase_app_test node server/test/special-budget-approvals.test.js
process.env.PURCHASE_DB_NAME = 'purchase_app_test';
process.env.PURCHASE_SPECIAL_BUDGET = '1';

const path = require('path');
const { spawnSync } = require('child_process');
const cfg = require('../src/config');
const db = require('../src/db');
const tx = require('../src/lib/special-budget/tx');
const audit = require('../src/lib/special-budget/audit');
const A = require('../src/lib/special-budget/approvals');
const C = require('../src/lib/special-budget/config-service');
const S = require('../src/lib/special-budget/summary');
const R = require('../src/lib/special-budget/rules');
const F = require('../src/lib/special-budget/funds');
const L = require('../src/lib/special-budget/ledger');

const U = 'sb_svc_test';
const U2 = 'sb_svc_other';
const ROOT = path.join(__dirname, '..');

let passed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ok', name); }
  else { console.error('  FAIL', name, detail === undefined ? '' : '→ ' + detail); process.exitCode = 1; }
}
function at(s) { return new Date(s + (s.length === 16 ? ':00+08:00' : '+08:00')); }

async function err(fn) {
  try { await fn(); return { none: true }; }
  catch (e) { return { code: e.code, status: e.status, message: e.message }; }
}
function isErr(r, code) {
  return !r.none && (code === undefined || r.code === code);
}

function migrateApply() {
  const r = spawnSync(process.execPath, ['scripts/migrate-special-budget.js', '--apply'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PURCHASE_DB_NAME: 'purchase_app_test' }),
    encoding: 'utf8',
    timeout: 60000,
  });
  if (r.status !== 0) throw new Error('migrate failed: ' + ((r.stdout || '') + (r.stderr || '')));
}

async function fresh() {
  for (const t of ['special_budget_idempotency', 'special_budget_events', 'special_budget_schedules',
    'special_budget_links', 'special_budget_approvals', 'special_budget_snapshots', 'special_budget_rules']) {
    await db.exec(`DELETE FROM ${t}`);
  }
  migrateApply();
}

async function committed(year) {
  return tx.withTransaction(conn => A.committedForYear(conn, year));
}
async function addYearConfig(year, cap, extra) {
  const e = extra || {};
  await db.exec(
    `INSERT INTO special_budget_rules
       (year, annual_cap, monthly_regular_cap, saturday_rate, large_threshold, cross_year_allowed,
        effective_from, rule_version, changed_by, change_reason)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [year, cap, e.monthly || 800, e.rate == null ? 0.1 : e.rate, e.threshold || 800,
      e.crossYear == null ? 1 : e.crossYear, `${year}-01-01 00:00:00`, `${year}-v1`,
      'test:seed', '测试年度配置']);
}
async function submit(type, amount, when, extra) {
  return A.submit(Object.assign({
    username: U, type, amount, purpose: '单测用途', installments: 1,
    now: at(when), idemKey: `k-${Math.random().toString(36).slice(2, 12)}`,
  }, extra || {}));
}
async function approve(id, when, extra) {
  return A.approve(Object.assign({
    username: U, id, now: at(when),
    idemKey: `k-${Math.random().toString(36).slice(2, 12)}`,
  }, extra || {}));
}
async function reject(id, when, reason, extra) {
  return A.reject(Object.assign({
    username: U, id, reason: reason || '单测驳回', now: at(when),
    idemKey: `k-${Math.random().toString(36).slice(2, 12)}`,
  }, extra || {}));
}
// 重提：默认沿用当前单的字段，只覆盖 fields 里给出的（v3.4.20）
async function resubmit(id, when, fields, extra) {
  const row = await db.one('SELECT * FROM special_budget_approvals WHERE id = ?', [id]);
  return A.resubmit(Object.assign({
    username: U, id, type: row.type, amount: row.requested_amount, purpose: row.purpose,
    installments: row.installments, note: row.note == null ? undefined : row.note,
    now: at(when), idemKey: `k-${Math.random().toString(36).slice(2, 12)}`,
  }, fields || {}, extra || {}));
}
async function count(table) {
  const r = await db.one(`SELECT COUNT(*) AS c FROM ${table}`);
  return Number(r.c);
}

(async () => {
  if (!cfg.SERVICE_TOKEN) {
    console.error('FAIL 缺少 SERVICE_TOKEN');
    process.exit(1);
  }
  let createdUsers = [];
  try {
    // ================= 1. 普通申请：提交→幂等→批准→单期计划→汇总→审计 =================
    await fresh();
    const sub = await submit('normal', 300, '2026-12-01T10:00');
    ok('普通申请 300 → 201 pending', sub.status === 201 && sub.body.approval.status === 'pending' &&
      sub.body.approval.requested_amount === 300, JSON.stringify(sub.body));
    ok('申请当月有效（到期=2026-12-31 23:59:59）',
      sub.body.approval.expires_at === '2026-12-31 23:59:59', sub.body.approval.expires_at);
    ok('普通申请 installments=1 / first 2026-12', sub.body.approval.installments === 1 &&
      sub.body.approval.first_year === 2026 && sub.body.approval.first_month === 12);

    const replayKey = 'idem-normal-300';
    const s1 = await submit('normal', 300, '2026-12-01T10:00', { idemKey: replayKey });
    const s2 = await submit('normal', 300, '2026-12-01T10:00', { idemKey: replayKey });
    ok('同键同参 → 重放同一审批单', s2.replayed === true && s2.status === 201 &&
      s2.body.approval.id === s1.body.approval.id, JSON.stringify(s2.body));
    const conflict = await err(() => submit('normal', 301, '2026-12-01T10:00', { idemKey: replayKey }));
    ok('同键换参数 → 409 IDEMPOTENCY_CONFLICT', isErr(conflict, 'IDEMPOTENCY_CONFLICT') && conflict.status === 409,
      JSON.stringify(conflict));
    ok('幂等重放不产生重复审批', await count('special_budget_approvals') === 2, `实际 ${await count('special_budget_approvals')}`);

    const id = sub.body.approval.id;
    const appr = await approve(id, '2026-12-01T10:05', { idemKey: 'idem-appr-1' });
    ok('批准 300 → 200 approved', appr.status === 200 && appr.body.approval.status === 'approved' &&
      appr.body.approval.approved_amount === 300, JSON.stringify(appr.body));
    ok('单期批准不生成账单（排期来自关联承诺）',
      appr.body.schedules.length === 0, JSON.stringify(appr.body.schedules));
    ok('普通类型无需二次确认', appr.body.second_confirmed === false);
    ok('年度占用 = 300', await committed(2026) === 300, String(await committed(2026)));

    const again = await err(() => approve(id, '2026-12-01T10:06'));
    ok('重复批准 → NOT_PENDING 409', isErr(again, 'NOT_PENDING') && again.status === 409, JSON.stringify(again));

    const detail = await A.getApproval(U, id);
    ok('详情归属正确且含计算（批准时尚无排期）', detail.approval.id === id && detail.schedules.length === 0 &&
      detail.calculation && detail.calculation.annual_cap === 1000, JSON.stringify(detail.calculation));
    const otherGet = await err(() => A.getApproval(U2, id));
    ok('他人查看 → 404', isErr(otherGet, 'APPROVAL_NOT_FOUND') && otherGet.status === 404);

    const evs = await A.getAudit(U, id);
    ok('审计事件 submit + approve', evs.events.map(e => e.event_type).join(',') === 'submit,approve',
      JSON.stringify(evs.events.map(e => e.event_type)));

    const sum = await S.getSummary(2026, 12);
    ok('汇总联动：月度常规已批 300 / 可批 500',
      sum.summary.monthly_regular_approved === 300 && sum.summary.monthly_regular_available === 500,
      JSON.stringify(sum.summary));
    ok('汇总联动：年度占用 300 / 剩余 700，审批 1 已批',
      sum.summary.annual_committed === 300 && sum.summary.annual_remaining === 700 &&
      sum.summary.approvals.approved === 1, JSON.stringify(sum.summary));

    // ================= 2. 月度 800 / 窗口 / 部分批准 =================
    await fresh();
    const big0 = await err(() => submit('normal', 801, '2026-12-01T09:00'));
    ok('单笔 >800 普通 → LARGE_REQUIRED', isErr(big0, 'LARGE_REQUIRED'), JSON.stringify(big0));
    let a = await submit('normal', 500, '2026-12-01T10:00');
    let ap = await approve(a.body.approval.id, '2026-12-01T10:05', { approvedAmount: 400 });
    ok('部分批准：申请 500 批准 400（无排期）', ap.body.approval.approved_amount === 400 &&
      ap.body.schedules.length === 0, JSON.stringify(ap.body.schedules));
    let b = await submit('normal', 400, '2026-12-01T10:10');
    await approve(b.body.approval.id, '2026-12-01T10:15');
    ok('本月常规累计 800', await committed(2026) === 800, String(await committed(2026)));
    const over = await err(() => submit('normal', 1, '2026-12-01T10:20'));
    ok('超过月度 800 → MONTHLY_CAP_EXCEEDED 400', isErr(over, 'MONTHLY_CAP_EXCEEDED') && over.status === 400,
      JSON.stringify(over));
    const win = await err(() => submit('normal', 10, '2026-12-02T10:00'));
    ok('非 1/15 号普通申请 → NOT_IN_WINDOW', isErr(win, 'NOT_IN_WINDOW'), JSON.stringify(win));
    const dec = await err(() => submit('normal', 10.001, '2026-12-15T10:00'));
    ok('三位小数 → INVALID_AMOUNT', isErr(dec, 'INVALID_AMOUNT'), JSON.stringify(dec));
    const inst = await err(() => submit('normal', 10, '2026-12-15T10:00', { installments: 2 }));
    ok('普通申请分期 → INVALID_INSTALLMENTS', isErr(inst, 'INVALID_INSTALLMENTS'), JSON.stringify(inst));

    // ================= 3. 周六追加：前置/单日上限/不占 800 =================
    await fresh();
    const early = await err(() => submit('additional', 50, '2026-12-05T10:00'));
    ok('800 未批完先申请周六追加 → MONTHLY_NOT_FULLY_APPROVED',
      isErr(early, 'MONTHLY_NOT_FULLY_APPROVED'), JSON.stringify(early));
    for (const [amt, t] of [[500, '2026-12-01T09:00'], [300, '2026-12-01T09:10']]) {
      const x = await submit('normal', amt, t);
      await approve(x.body.approval.id, t);
    }
    const add1 = await submit('additional', 50, '2026-12-05T10:00');
    ok('周六追加 50 提交成功', add1.status === 201 && add1.body.approval.type === 'additional');
    await approve(add1.body.approval.id, '2026-12-05T10:05');
    const addOver = await err(() => submit('additional', 51, '2026-12-05T10:10'));
    ok('周六单日超 100（2026 上限×10%）→ SATURDAY_CAP_EXCEEDED',
      isErr(addOver, 'SATURDAY_CAP_EXCEEDED'), JSON.stringify(addOver));
    const sunday = await err(() => submit('additional', 10, '2026-12-06T10:00'));
    ok('周日追加 → NOT_IN_WINDOW', isErr(sunday, 'NOT_IN_WINDOW'), JSON.stringify(sunday));
    ok('周六追加不占月度 800（年度 = 850）', await committed(2026) === 850, String(await committed(2026)));
    const sum3 = await S.getSummary(2026, 12);
    ok('汇总：月度常规仍 800 / 周六追加 50',
      sum3.summary.monthly_regular_approved === 800 && sum3.summary.monthly_additional_approved === 50,
      JSON.stringify(sum3.summary));

    // ================= 4. 大额 2026：阈值/不跨年/二次确认 =================
    await fresh();
    const small = await err(() => submit('large', 800, '2026-12-15T10:00'));
    ok('大额 800（未超过阈值）→ LARGE_THRESHOLD_NOT_MET', isErr(small, 'LARGE_THRESHOLD_NOT_MET'),
      JSON.stringify(small));
    const cross = await err(() => submit('large', 900, '2026-12-15T10:00', { installments: 2 }));
    ok('2026 大额分期 2 期 → CROSS_YEAR_NOT_ALLOWED', isErr(cross, 'CROSS_YEAR_NOT_ALLOWED'),
      JSON.stringify(cross));
    const badWin = await err(() => submit('large', 900, '2026-12-14T10:00'));
    ok('大额非窗口日 → NOT_IN_WINDOW', isErr(badWin, 'NOT_IN_WINDOW'), JSON.stringify(badWin));

    const l1 = await submit('large', 900, '2026-12-15T10:00');
    const noConfirm = await err(() => approve(l1.body.approval.id, '2026-12-15T10:05'));
    ok('大额未二次确认 → 428 SECOND_CONFIRM_REQUIRED',
      isErr(noConfirm, 'SECOND_CONFIRM_REQUIRED') && noConfirm.status === 428, JSON.stringify(noConfirm));
    ok('二次确认失败不落计划，审批仍 pending',
      await count('special_budget_schedules') === 0 &&
      (await A.getApproval(U, l1.body.approval.id)).approval.status === 'pending');
    const l1ok = await approve(l1.body.approval.id, '2026-12-15T10:06', { secondConfirm: true });
    ok('大额 900 二次确认后批准（单期无排期）', l1ok.status === 200 && l1ok.body.second_confirmed === true &&
      l1ok.body.approval.second_confirmed_by === U && l1ok.body.schedules.length === 0,
      JSON.stringify(l1ok.body.approval));
    ok('大额占用年度 900', await committed(2026) === 900, String(await committed(2026)));

    // ================= 5. 2027 大额 8000/24：7/12/5 分段、跨年、不占 800 =================
    await fresh();
    await addYearConfig(2028, 10000);
    await addYearConfig(2029, 10000);
    const big1 = await submit('large', 8000, '2027-06-15T10:00', { installments: 24 });
    const segs = big1.body.calculation.schedule.segments;
    ok('8000/24 分段 = 7/12/5（2027/2028/2029）',
      segs.length === 3 && segs.map(s => `${s.year}:${s.count}`).join(',') === '2027:7,2028:12,2029:5',
      JSON.stringify(segs));
    ok('分段金额合计 = 8000',
      Math.round(segs.reduce((s, x) => s + x.amount, 0) * 100) === 800000, JSON.stringify(segs));
    const bigAp = await approve(big1.body.approval.id, '2027-06-15T10:05', { secondConfirm: true });
    ok('2027 跨年分期批准 → 24 期计划', bigAp.status === 200 && bigAp.body.schedules.length === 24);
    ok('首期 2027-06-30 / 末期 2029-05-31，尾期吸收尾差',
      bigAp.body.schedules[0].due_date === '2027-06-30' &&
      bigAp.body.schedules[23].due_date === '2029-05-31' &&
      bigAp.body.schedules[23].amount === 333.41, JSON.stringify(bigAp.body.schedules.slice(-1)));
    ok('按年占用 2027=2333.31 / 2028=3999.96 / 2029=1666.73',
      await committed(2027) === 2333.31 && await committed(2028) === 3999.96 &&
      await committed(2029) === 1666.73,
      `${await committed(2027)}/${await committed(2028)}/${await committed(2029)}`);
    const n1 = await submit('normal', 100, '2027-07-15T10:00');
    const n1ap = await approve(n1.body.approval.id, '2027-07-15T10:05');
    ok('大额不占月度 800：同月普通 100 可批', n1ap.status === 200, JSON.stringify(n1ap.body.calculation));
    const yearOver = await err(() => submit('large', 8000, '2027-07-01T10:00', { installments: 6 }));
    ok('2027 再加大额挤爆年度 → ANNUAL_EXCEEDED',
      isErr(yearOver, 'ANNUAL_EXCEEDED'), JSON.stringify(yearOver));

    // ================= 6. 未来年度未配置 → YEAR_CONFIG_MISSING =================
    await fresh();
    const noCfg = await err(() => submit('large', 900, '2027-12-15T10:00', { installments: 2 }));
    ok('跨到未配置的 2028 → YEAR_CONFIG_MISSING', isErr(noCfg, 'YEAR_CONFIG_MISSING'), JSON.stringify(noCfg));

    // ================= 7. 并发批准同一新年度：只能成功一笔 =================
    await fresh();
    await addYearConfig(2030, 10000);
    const p1 = await submit('large', 6000, '2030-01-01T10:00');
    const p2 = await submit('large', 6000, '2030-01-01T10:01');
    const results = await Promise.allSettled([
      approve(p1.body.approval.id, '2030-01-01T10:05', { secondConfirm: true }),
      approve(p2.body.approval.id, '2030-01-01T10:06', { secondConfirm: true }),
    ]);
    const okCount = results.filter(r => r.status === 'fulfilled').length;
    const fail = results.find(r => r.status === 'rejected');
    ok('并发 6000+6000（上限 10000）只成功一笔', okCount === 1, JSON.stringify(results.map(r => r.status)));
    ok('另一笔 ANNUAL_EXCEEDED', fail && fail.reason && fail.reason.code === 'ANNUAL_EXCEEDED',
      fail && fail.reason && fail.reason.message);
    ok('年度占用 6000，单期批准无排期', await committed(2030) === 6000 &&
      await count('special_budget_schedules') === 0, String(await committed(2030)));

    // ================= 8. 配置修改：二次确认/理由/下限/版本/审计/历史只读 =================
    await fresh();
    const noSec = await err(() => C.updateConfig({
      username: U, year: 2026, annualCap: 1200, reason: '上调', now: at('2026-12-02T10:00'),
    }));
    ok('改年度上限未二次确认 → 428', isErr(noSec, 'SECOND_CONFIRM_REQUIRED') && noSec.status === 428,
      JSON.stringify(noSec));
    const noReason = await err(() => C.updateConfig({
      username: U, year: 2026, annualCap: 1200, reason: ' ', secondConfirm: true, now: at('2026-12-02T10:00'),
    }));
    ok('缺理由 → INVALID_REASON', isErr(noReason, 'INVALID_REASON'), JSON.stringify(noReason));

    // 先占用 300，验证调低下限
    const occ = await submit('normal', 300, '2026-12-01T10:00');
    await approve(occ.body.approval.id, '2026-12-01T10:05');
    const tooLow = await err(() => C.updateConfig({
      username: U, year: 2026, annualCap: 299.99, reason: '调低', secondConfirm: true, now: at('2026-12-02T10:00'),
    }));
    ok('调低到 299.99 < 占用 300 → CONFIG_TOO_LOW', isErr(tooLow, 'CONFIG_TOO_LOW'), JSON.stringify(tooLow));
    const atFloor = await C.updateConfig({
      username: U, year: 2026, annualCap: 300, reason: '调到占用下限', secondConfirm: true, now: at('2026-12-02T10:00'),
    });
    ok('调到占用下限 300 允许', atFloor.status === 200 && atFloor.body.config.annual_cap === 300 &&
      atFloor.body.config.rule_version === '2026-v2', JSON.stringify(atFloor.body.config));
    const up = await C.updateConfig({
      username: U, year: 2026, annualCap: 1200, reason: '试运行上调', secondConfirm: true,
      now: at('2026-12-03T10:00'), idemKey: 'cfg-up-1',
    });
    ok('上调 1200 → 200 / 版本 2026-v3 / 周六上限 120',
      up.status === 200 && up.body.config.annual_cap === 1200 &&
      up.body.config.rule_version === '2026-v3' && up.body.calculation.saturday_cap === 120,
      JSON.stringify(up.body));
    const upReplay = await C.updateConfig({
      username: U, year: 2026, annualCap: 1200, reason: '试运行上调', secondConfirm: true,
      now: at('2026-12-03T10:00'), idemKey: 'cfg-up-1',
    });
    ok('配置修改幂等重放', upReplay.replayed === true && upReplay.body.config.rule_version === '2026-v3');
    const cfgConflict = await err(() => C.updateConfig({
      username: U, year: 2026, annualCap: 1300, reason: '试运行上调', secondConfirm: true,
      now: at('2026-12-03T10:00'), idemKey: 'cfg-up-1',
    }));
    ok('配置幂等键换参数 → 409', isErr(cfgConflict, 'IDEMPOTENCY_CONFLICT'), JSON.stringify(cfgConflict));

    const hist = await C.getHistory(2026);
    ok('历史：3 条版本，最新 effective_to 为空，旧版本已截止',
      hist.length === 3 && hist[2].annual_cap === 1200 && !hist[2].effective_to &&
      hist[1].annual_cap === 300 && !!hist[1].effective_to, JSON.stringify(hist));
    const cfgEv = await count("special_budget_events WHERE event_type = 'config_update'");
    ok('配置修改写审计事件（2 条）', cfgEv === 2, `实际 ${cfgEv}`);

    const readonly = await err(() => C.updateConfig({
      username: U, year: 2026, annualCap: 1500, reason: '回改历史', secondConfirm: true, now: at('2027-01-05T10:00'),
    }));
    ok('历史年份只读 → HISTORY_READONLY', isErr(readonly, 'HISTORY_READONLY'), JSON.stringify(readonly));
    const future = await C.updateConfig({
      username: U, year: 2028, annualCap: 5500, reason: '预置未来年度', secondConfirm: true, now: at('2027-01-05T10:00'),
    });
    ok('未来年度首次配置 → 2028-v1 / 5500 / 可跨年',
      future.status === 200 && future.body.config.rule_version === '2028-v1' &&
      future.body.config.annual_cap === 5500 && future.body.config.cross_year_allowed === 1,
      JSON.stringify(future.body.config));

    // ================= 9. 关联采购单 =================
    await fresh();
    const uRow = await db.one('SELECT id FROM users WHERE username = ?', [U]);
    let userId = uRow && uRow.id;
    if (!userId) {
      const ins = await db.exec(
        'INSERT INTO users (username, password_hash, salt, hash_version, is_admin) VALUES (?,?,?,1,0)',
        [U, '0'.repeat(64), '0'.repeat(32)]);
      userId = ins.insertId;
      createdUsers.push(U);
    }
    const u2Row = await db.one('SELECT id FROM users WHERE username = ?', [U2]);
    let user2Id = u2Row && u2Row.id;
    if (!user2Id) {
      const ins = await db.exec(
        'INSERT INTO users (username, password_hash, salt, hash_version, is_admin) VALUES (?,?,?,1,0)',
        [U2, '0'.repeat(64), '0'.repeat(32)]);
      user2Id = ins.insertId;
      createdUsers.push(U2);
    }
    const need = await db.exec(
      "INSERT INTO purchase_needs (user_id, name, status) VALUES (?,?,?)", [userId, '单测关联采购', '已定点']);
    const needId = need.insertId;
    async function addOrder(uid, price, status, isQuick) {
      const r = await db.exec(
        `INSERT INTO purchase_orders
           (user_id, need_id, role, qty, price_paid, status, installments, installment_paid,
            is_quick, budget_type)
         VALUES (?,?, 'main', 1, ?, ?, 1, 0, ?, 'general')`,
        [uid, needId, price, status || '已到', isQuick ? 1 : 0]);
      return r.insertId;
    }
    const oA = await addOrder(userId, 300);
    const oB = await addOrder(userId, 100);
    const oC = await addOrder(userId, 300);
    const oD = await addOrder(userId, 50);
    const oArch = await addOrder(userId, 50, '已归档');
    const oOther = await addOrder(user2Id, 50);
    const oQuick = await addOrder(userId, 40, '已到', true);

    const nsub = await submit('normal', 300, '2026-12-01T10:00');
    const napp = await approve(nsub.body.approval.id, '2026-12-01T10:05');
    const good = await A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oA, now: at('2026-12-02T10:00'),
      idemKey: 'link-good-1',
    });
    ok('关联采购单成功，剩余 0', good.status === 200 && good.body.linked_total === 300 &&
      good.body.remaining === 0, JSON.stringify(good.body));
    const orderRow = await db.one('SELECT budget_type, special_approval_id FROM purchase_orders WHERE id = ?', [oA]);
    ok('采购单标记 special + 审批 ID', orderRow.budget_type === 'special' &&
      Number(orderRow.special_approval_id) === napp.body.approval.id, JSON.stringify(orderRow));

    const exceed = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oB, now: at('2026-12-02T10:01'),
    }));
    ok('超出批准金额 → LINK_EXCEEDS_APPROVED 409',
      isErr(exceed, 'LINK_EXCEEDS_APPROVED') && exceed.status === 409, JSON.stringify(exceed));
    const dup = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oA, now: at('2026-12-02T10:02'),
    }));
    ok('同一单重复关联 → ORDER_ALREADY_SPECIAL', isErr(dup, 'ORDER_ALREADY_SPECIAL'), JSON.stringify(dup));
    const mismatch = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oC, amount: 200, now: at('2026-12-02T10:03'),
    }));
    ok('关联金额≠订单总额 → LINK_AMOUNT_MISMATCH', isErr(mismatch, 'LINK_AMOUNT_MISMATCH'), JSON.stringify(mismatch));
    const archivedOver = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oArch, now: at('2026-12-02T10:04'),
    }));
    ok('已归档单不再因状态被拒（此处因额度已满 → LINK_EXCEEDS_APPROVED）',
      isErr(archivedOver, 'LINK_EXCEEDS_APPROVED'), JSON.stringify(archivedOver));
    const quick = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oQuick, now: at('2026-12-02T10:06'),
    }));
    ok('极速免审单 → ORDER_QUICK_EXEMPT 409',
      isErr(quick, 'ORDER_QUICK_EXEMPT') && quick.status === 409, JSON.stringify(quick));
    const others = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oOther, now: at('2026-12-02T10:05'),
    }));
    ok('他人采购单 → ORDER_NOT_FOUND', isErr(others, 'ORDER_NOT_FOUND'), JSON.stringify(others));
    const pendingSub = await submit('normal', 100, '2026-12-15T10:00');
    const pendingLink = await err(() => A.linkOrder({
      username: U, id: pendingSub.body.approval.id, orderId: oD, now: at('2026-12-15T10:05'),
    }));
    ok('pending 审批 → APPROVAL_NOT_APPROVED', isErr(pendingLink, 'APPROVAL_NOT_APPROVED'), JSON.stringify(pendingLink));
    const expiredLink = await err(() => A.linkOrder({
      username: U, id: napp.body.approval.id, orderId: oD, now: at('2027-01-01T00:00:01'),
    }));
    ok('审批过期后关联 → APPROVAL_EXPIRED', isErr(expiredLink, 'APPROVAL_EXPIRED'), JSON.stringify(expiredLink));
    const linkEvents = await count("special_budget_events WHERE event_type = 'link'");
    ok('关联写审计事件', linkEvents === 1, `实际 ${linkEvents}`);

    // 已归档「完成单」可关联：审批可能晚于采购完成，用于事后归集特殊预算。
    const archSub = await submit('normal', 50, '2026-12-15T10:00');
    const archAppr = await approve(archSub.body.approval.id, '2026-12-15T10:05');
    const archLink = await A.linkOrder({
      username: U, id: archAppr.body.approval.id, orderId: oArch, now: at('2026-12-03T10:00'),
      idemKey: 'link-archived-1',
    });
    ok('已归档单可关联成功', archLink.status === 200 && archLink.body.linked_total === 50,
      JSON.stringify(archLink.body));
    const archRow = await db.one('SELECT budget_type, status FROM purchase_orders WHERE id = ?', [oArch]);
    ok('已归档关联后标记 special 且归档状态不变',
      archRow.budget_type === 'special' && archRow.status === '已归档', JSON.stringify(archRow));

    // ================= 9b. 关联申请单（无采购单 → 按报价补建待下单正式单） =================
    const needSub = await submit('normal', 240, '2026-12-15T11:00');
    const needAppr = await approve(needSub.body.approval.id, '2026-12-15T11:05');
    const need2 = await db.exec(
      "INSERT INTO purchase_needs (user_id, name, status) VALUES (?,?,?)", [userId, '单测未下单申请', '对比中']);
    const sup2 = await db.exec(
      "INSERT INTO purchase_suppliers (user_id, need_id, name, price) VALUES (?,?,?,?)",
      [userId, need2.insertId, '小米', 230]);
    const needLink = await A.linkNeed({
      username: U, id: needAppr.body.approval.id, needId: need2.insertId, supplierId: sup2.insertId,
      now: at('2026-12-03T11:00'), idemKey: 'link-need-1',
    });
    ok('关联未下单申请单成功（按报价 230，剩余 10）', needLink.status === 200 &&
      needLink.body.linked_total === 230 && needLink.body.remaining === 10, JSON.stringify(needLink.body));
    const built = await db.one(
      'SELECT * FROM purchase_orders WHERE need_id = ? AND supplier_id = ?', [need2.insertId, sup2.insertId]);
    ok('补建待下单正式单并标记 special', !!built && built.status === '待下单' &&
      Number(built.price_paid) === 230 && built.budget_type === 'special' &&
      Number(built.special_approval_id) === needAppr.body.approval.id, JSON.stringify(built));
    const needAfter = await db.one(
      'SELECT status, selected_supplier_id FROM purchase_needs WHERE id = ?', [need2.insertId]);
    ok('申请单置已定点并选中供应商', needAfter.status === '已定点' &&
      Number(needAfter.selected_supplier_id) === sup2.insertId, JSON.stringify(needAfter));
    const replayNeed = await A.linkNeed({
      username: U, id: needAppr.body.approval.id, needId: need2.insertId, supplierId: sup2.insertId,
      now: at('2026-12-03T11:01'), idemKey: 'link-need-1',
    });
    const needOrders = await db.one(
      'SELECT COUNT(*) AS c FROM purchase_orders WHERE need_id = ?', [need2.insertId]);
    ok('申请单关联幂等重放不重复建单', replayNeed.replayed === true && Number(needOrders.c) === 1,
      JSON.stringify({ replayed: replayNeed.replayed, c: needOrders.c }));

    // 关联失败必须回滚补建单与需求定点状态
    const failSub = await submit('normal', 100, '2026-12-15T12:00');
    const failAppr = await approve(failSub.body.approval.id, '2026-12-15T12:05');
    const need3 = await db.exec(
      "INSERT INTO purchase_needs (user_id, name, status) VALUES (?,?,?)", [userId, '单测超额申请', '对比中']);
    const sup3 = await db.exec(
      "INSERT INTO purchase_suppliers (user_id, need_id, name, price) VALUES (?,?,?,?)",
      [userId, need3.insertId, '贵店', 500]);
    const failLink = await err(() => A.linkNeed({
      username: U, id: failAppr.body.approval.id, needId: need3.insertId, supplierId: sup3.insertId,
      now: at('2026-12-03T12:00'), idemKey: 'link-need-fail-1',
    }));
    ok('申请单报价超批准额 → LINK_EXCEEDS_APPROVED', isErr(failLink, 'LINK_EXCEEDS_APPROVED'),
      JSON.stringify(failLink));
    const failOrders = await db.one(
      'SELECT COUNT(*) AS c FROM purchase_orders WHERE need_id = ?', [need3.insertId]);
    const need3After = await db.one(
      'SELECT status, selected_supplier_id FROM purchase_needs WHERE id = ?', [need3.insertId]);
    ok('关联失败不残留补建单、不回写定点', Number(failOrders.c) === 0 &&
      need3After.status === '对比中' && need3After.selected_supplier_id == null,
      JSON.stringify({ failOrders, need3After }));

    // ================= 10. 审计失败 → 整笔回滚 =================
    await fresh();
    const origAppend = audit.appendEvent;
    audit.appendEvent = async () => { throw new Error('audit down'); };
    const failed = await err(() => submit('normal', 300, '2026-12-01T10:00', { idemKey: 'rollback-submit' }));
    audit.appendEvent = origAppend;
    ok('审计写入失败 → submit 抛错且不落审批/幂等行',
      !failed.none && await count('special_budget_approvals') === 0 &&
      await count('special_budget_idempotency') === 0,
      JSON.stringify(failed));

    const okSub = await submit('normal', 300, '2026-12-01T10:00');
    audit.appendEvent = async () => { throw new Error('audit down'); };
    const failedAp = await err(() => approve(okSub.body.approval.id, '2026-12-01T10:05', { idemKey: 'rollback-appr' }));
    audit.appendEvent = origAppend;
    const afterFail = await A.getApproval(U, okSub.body.approval.id);
    ok('审计失败 → approve 回滚：仍 pending / 无计划 / 无幂等行',
      !failedAp.none && afterFail.approval.status === 'pending' &&
      afterFail.schedules.length === 0 &&
      await count("special_budget_idempotency WHERE idem_key = 'rollback-appr'") === 0,
      JSON.stringify({ failedAp, status: afterFail.approval.status }));
    const retry = await approve(okSub.body.approval.id, '2026-12-01T10:06');
    ok('恢复后可用原业务参数重新批准', retry.status === 200 && retry.body.approval.status === 'approved');

    // ================= 11. 过期处理 =================
    await fresh();
    const pend = await submit('normal', 300, '2026-12-01T10:00');
    const expired = await err(() => approve(pend.body.approval.id, '2027-01-01T00:00:01'));
    ok('跨月未批 → APPROVAL_EXPIRED 409', isErr(expired, 'APPROVAL_EXPIRED') && expired.status === 409,
      JSON.stringify(expired));
    const expDetail = await A.getApproval(U, pend.body.approval.id);
    const expAudit = await A.getAudit(U, pend.body.approval.id);
    ok('状态置 expired 且写 expire 事件',
      expDetail.approval.status === 'expired' &&
      expAudit.events.some(e => e.event_type === 'expire'), JSON.stringify(expAudit.events.map(e => e.event_type)));
    ok('过期不占年度', await committed(2026) === 0, String(await committed(2026)));

    // ================= 12. 驳回 / 取消 / 归属 =================
    await fresh();
    const rj = await submit('normal', 100, '2026-12-01T10:00');
    const rejectNoReason = await err(() => A.reject({ username: U, id: rj.body.approval.id, now: at('2026-12-01T10:05') }));
    ok('驳回缺理由 → INVALID_REASON', isErr(rejectNoReason, 'INVALID_REASON'), JSON.stringify(rejectNoReason));
    const rjOther = await err(() => A.reject({
      username: U2, id: rj.body.approval.id, reason: '不是我的', now: at('2026-12-01T10:05'),
    }));
    ok('他人驳回 → 404', isErr(rjOther, 'APPROVAL_NOT_FOUND') && rjOther.status === 404);
    const rjOk = await A.reject({
      username: U, id: rj.body.approval.id, reason: '预算不合规', now: at('2026-12-01T10:06'),
    });
    ok('驳回成功 → rejected', rjOk.status === 200 && rjOk.body.approval.status === 'rejected');
    const rjApprove = await err(() => approve(rj.body.approval.id, '2026-12-01T10:07'));
    ok('已驳回不能再批 → NOT_PENDING', isErr(rjApprove, 'NOT_PENDING'));

    const cn = await submit('normal', 100, '2026-12-01T10:00');
    const cnOk = await A.cancel({ username: U, id: cn.body.approval.id, now: at('2026-12-01T10:05') });
    ok('取消成功 → cancelled', cnOk.status === 200 && cnOk.body.approval.status === 'cancelled');
    const cnAudit = await A.getAudit(U, cn.body.approval.id);
    ok('取消事件含默认理由', cnAudit.events.some(e => e.event_type === 'cancel' && e.reason === '申请人取消'),
      JSON.stringify(cnAudit.events));

    // ================= 13. 列表 =================
    await fresh();
    await submit('normal', 100, '2026-12-01T10:00');
    await submit('normal', 100, '2026-12-15T10:00');
    const otherSub = await submit('normal', 100, '2026-12-01T10:00', { username: U2 });
    ok('他人申请存在', otherSub.status === 201);
    const list = await A.listApprovals(U, { year: 2026, month: 12 });
    ok('列表只返回本人且按时间倒序', list.approvals.length === 2 &&
      list.approvals.every(x => x.username === U) &&
      list.approvals[0].applied_at.indexOf('2026-12-15') === 0, JSON.stringify(list.approvals));
    const inv = await err(() => A.listApprovals(U, { year: 2026, month: 13 }));
    ok('非法月份 → INVALID_MONTH', isErr(inv, 'INVALID_MONTH'), JSON.stringify(inv));

    // ================= 14. 驳回后重新提交（v3.4.20，§3.2.1）=================
    await fresh();
    // 12-01（窗口日）提交 300 → 12-02（非窗口日）驳回 → 当天修改金额后重提
    const rb0 = await submit('normal', 300, '2026-12-01T10:00');
    const rb0id = rb0.body.approval.id;
    const rb0no = rb0.body.approval.approval_no;
    await reject(rb0id, '2026-12-02T09:00', '金额偏高');

    const blockedAgain = await err(() => submit('normal', 100, '2026-12-02T09:30'));
    ok('对照：12-02 新提交普通申请仍 NOT_IN_WINDOW', isErr(blockedAgain, 'NOT_IN_WINDOW'), JSON.stringify(blockedAgain));

    const rb0rs = await resubmit(rb0id, '2026-12-02T10:00', {
      amount: 260, purpose: '单测用途（调低金额）', note: '按要求调低',
    }, { idemKey: 'k-rs-replay' });
    ok('驳回后非窗口日修改重提 → 200 pending / 260 / 编号不变',
      rb0rs.status === 200 && rb0rs.body.resubmitted === true && rb0rs.body.approval.status === 'pending' &&
      rb0rs.body.approval.requested_amount === 260 && rb0rs.body.approval.approval_no === rb0no &&
      rb0rs.body.approval.id === rb0id, JSON.stringify(rb0rs.body && rb0rs.body.approval));
    ok('重提后 applied_at=重提时间，expires_at 仍为当月月末',
      rb0rs.body.approval.applied_at === '2026-12-02 10:00:00' &&
      rb0rs.body.approval.expires_at === '2026-12-31 23:59:59',
      JSON.stringify({ a: rb0rs.body.approval.applied_at, e: rb0rs.body.approval.expires_at }));
    ok('重提计算标记 window.bypassed=true（只豁免窗口日期）',
      rb0rs.body.calculation.window && rb0rs.body.calculation.window.bypassed === true &&
      rb0rs.body.calculation.window.bypass_reason === 'resubmit',
      JSON.stringify(rb0rs.body.calculation.window));
    ok('重提后 pending 不占年度额度', await committed(2026) === 0, String(await committed(2026)));

    const rb0ev = await A.getAudit(U, rb0id);
    ok('事件链 submit,reject,resubmit', rb0ev.events.map(e => e.event_type).join(',') === 'submit,reject,resubmit',
      JSON.stringify(rb0ev.events.map(e => e.event_type)));
    const rsEv = rb0ev.events[2];
    ok('resubmit 事件：金额 260 / 变更摘要 / before=驳回单 / after=新值',
      rsEv.amount === 260 && /金额 300→260/.test(rsEv.reason || '') && /用途/.test(rsEv.reason || '') &&
      rsEv.before && rsEv.before.status === 'rejected' && rsEv.before.requested_amount === 300 &&
      rsEv.after && rsEv.after.approval && rsEv.after.approval.requested_amount === 260 &&
      rsEv.after.approval.status === 'pending', JSON.stringify({ reason: rsEv.reason }));
    const rb0detail = await A.getApproval(U, rb0id);
    ok('详情 calculation 取重提后的计算（含 window.bypassed）',
      rb0detail.calculation && rb0detail.calculation.window && rb0detail.calculation.window.bypassed === true,
      JSON.stringify(rb0detail.calculation && rb0detail.calculation.window));

    const rsReplay = await A.resubmit({
      username: U, id: rb0id, type: 'normal', amount: 260, purpose: '单测用途（调低金额）', installments: 1,
      note: '按要求调低', now: at('2026-12-02T10:00'), idemKey: 'k-rs-replay',
    });
    ok('重提幂等重放（同键同参）', rsReplay.replayed === true && rsReplay.status === 200 &&
      rsReplay.body.approval.id === rb0id, JSON.stringify(rsReplay.body && rsReplay.body.approval));
    const rsConflict = await err(() => A.resubmit({
      username: U, id: rb0id, type: 'normal', amount: 261, purpose: '单测用途（调低金额）', installments: 1,
      note: '按要求调低', now: at('2026-12-02T10:00'), idemKey: 'k-rs-replay',
    }));
    ok('重提同键换参 → 409 IDEMPOTENCY_CONFLICT', isErr(rsConflict, 'IDEMPOTENCY_CONFLICT') && rsConflict.status === 409,
      JSON.stringify(rsConflict));
    const rsNotRejected = await err(() => resubmit(rb0id, '2026-12-02T10:05', { amount: 200 }));
    ok('pending 再重提 → NOT_REJECTED 409', isErr(rsNotRejected, 'NOT_REJECTED') && rsNotRejected.status === 409,
      JSON.stringify(rsNotRejected));
    const rsOther = await err(() => resubmit(rb0id, '2026-12-02T10:05', { amount: 200 }, { username: U2 }));
    ok('他人重提 → 404 APPROVAL_NOT_FOUND', isErr(rsOther, 'APPROVAL_NOT_FOUND') && rsOther.status === 404,
      JSON.stringify(rsOther));

    const rb0ap = await approve(rb0id, '2026-12-02T11:00');
    ok('重提单在非窗口日批准 → 200 approved / 260',
      rb0ap.status === 200 && rb0ap.body.approval.status === 'approved' && rb0ap.body.approval.approved_amount === 260,
      JSON.stringify(rb0ap.body && rb0ap.body.approval));
    ok('重提批准后占用年度 260', await committed(2026) === 260, String(await committed(2026)));

    // 驳回 → 重提 → 再驳回 → 再重提；额度仍按重提时占用校验
    const rb1 = await submit('normal', 200, '2026-12-15T10:00');
    const rb1id = rb1.body.approval.id;
    await reject(rb1id, '2026-12-15T11:00', '先驳回');
    const rb1a = await resubmit(rb1id, '2026-12-16T09:00', { amount: 150, purpose: '第二次修改' });
    ok('12-16 非窗口日第一次重提 150 → pending',
      rb1a.status === 200 && rb1a.body.approval.status === 'pending' && rb1a.body.approval.requested_amount === 150,
      JSON.stringify(rb1a.body && rb1a.body.approval));
    await reject(rb1id, '2026-12-16T10:00', '还是不行');
    const rb1b = await resubmit(rb1id, '2026-12-16T11:00', { amount: 120, purpose: '第三次修改' });
    ok('再次驳回后再重提 120 → pending',
      rb1b.status === 200 && rb1b.body.approval.status === 'pending' && rb1b.body.approval.requested_amount === 120,
      JSON.stringify(rb1b.body && rb1b.body.approval));
    const rb1ev = await A.getAudit(U, rb1id);
    ok('可反复驳回重提：事件链 submit,reject,resubmit,reject,resubmit',
      rb1ev.events.map(e => e.event_type).join(',') === 'submit,reject,resubmit,reject,resubmit',
      JSON.stringify(rb1ev.events.map(e => e.event_type)));
    await approve(rb1id, '2026-12-16T12:00');
    ok('重提 120 批准后年度占用 380', await committed(2026) === 380, String(await committed(2026)));

    const rb2 = await submit('normal', 300, '2026-12-15T12:00');
    await approve(rb2.body.approval.id, '2026-12-15T12:05');
    ok('再批 300 → 本月常规已批 680 / 剩 120', await committed(2026) === 680, String(await committed(2026)));
    const rb3 = await submit('normal', 100, '2026-12-15T12:10');
    const rb3id = rb3.body.approval.id;
    await reject(rb3id, '2026-12-16T13:00', '额度调整');
    const rb3over = await err(() => resubmit(rb3id, '2026-12-16T13:30', { amount: 200 }));
    ok('重提仍受月度 800 约束：680+200 → MONTHLY_CAP_EXCEEDED 400',
      isErr(rb3over, 'MONTHLY_CAP_EXCEEDED') && rb3over.status === 400, JSON.stringify(rb3over));
    const rb3edge = await resubmit(rb3id, '2026-12-16T13:40', { amount: 120 });
    ok('重提刚好到 800（680+120）→ 200 pending',
      rb3edge.status === 200 && rb3edge.body.approval.requested_amount === 120, JSON.stringify(rb3edge.body && rb3edge.body.approval));

    // 普通驳回 → 改大额（跨年分期）重提；非窗口日（周日）批准生成 12 期计划
    await fresh();
    const lg0 = await submit('normal', 300, '2027-01-01T10:00');
    const lg0id = lg0.body.approval.id;
    await reject(lg0id, '2027-01-02T09:00', '应走大额采购');
    const lgBad = await err(() => resubmit(lg0id, '2027-01-03T09:30', { type: 'large', amount: 700, installments: 1 }));
    ok('重提改大额但金额 ≤800 → LARGE_THRESHOLD_NOT_MET', isErr(lgBad, 'LARGE_THRESHOLD_NOT_MET'), JSON.stringify(lgBad));
    const lg1 = await resubmit(lg0id, '2027-01-03T10:00', {
      type: 'large', amount: 1200, purpose: '改走大额分期', installments: 12,
    });
    ok('普通驳回 → 改大额 1200/12 期重提成功（2027-01-03 周日非窗口日）',
      lg1.status === 200 && lg1.body.approval.type === 'large' && lg1.body.approval.installments === 12 &&
      lg1.body.calculation.schedule && lg1.body.calculation.schedule.installments === 12,
      JSON.stringify(lg1.body && lg1.body.calculation && lg1.body.calculation.schedule));
    const lg1noConfirm = await err(() => approve(lg0id, '2027-01-03T10:30'));
    ok('改大额后批准仍需二次确认', isErr(lg1noConfirm, 'SECOND_CONFIRM_REQUIRED'), JSON.stringify(lg1noConfirm));
    const lg1ap = await approve(lg0id, '2027-01-03T10:40', { secondConfirm: true });
    ok('重提的大额在非窗口日二次确认后批准，生成 12 期计划',
      lg1ap.status === 200 && lg1ap.body.approval.status === 'approved' && lg1ap.body.schedules.length === 12,
      JSON.stringify(lg1ap.body && lg1ap.body.schedules && lg1ap.body.schedules.length));

    // 周六追加：周六提交被驳回 → 周日重提；单日 10% 上限照常校验
    await fresh();
    const an1 = await submit('normal', 500, '2026-12-01T09:00');
    await approve(an1.body.approval.id, '2026-12-01T09:05');
    const an2 = await submit('normal', 300, '2026-12-01T09:10');
    await approve(an2.body.approval.id, '2026-12-01T09:15');
    const ad1 = await submit('additional', 60, '2026-12-05T10:00');
    const ad1id = ad1.body.approval.id;
    await reject(ad1id, '2026-12-05T11:00', '金额偏高');
    const adOver = await err(() => resubmit(ad1id, '2026-12-06T10:00', { amount: 100.01 }));
    ok('周六追加重提超单日上限 → SATURDAY_CAP_EXCEEDED', isErr(adOver, 'SATURDAY_CAP_EXCEEDED'), JSON.stringify(adOver));
    const adRs = await resubmit(ad1id, '2026-12-06T10:10', { amount: 30, purpose: '周六追加重提' });
    ok('周六追加被驳回后周日重提 30 → 200 pending',
      adRs.status === 200 && adRs.body.approval.status === 'pending' && adRs.body.approval.type === 'additional',
      JSON.stringify(adRs.body && adRs.body.approval));
    const adAp = await approve(ad1id, '2026-12-06T10:30');
    ok('周日批准重提的周六追加 30 → 200 approved',
      adAp.status === 200 && adAp.body.approval.status === 'approved', JSON.stringify(adAp.body && adAp.body.approval));

    // 取消不可重提；跨月后不可重提；原申请月内最后时刻仍可重提
    await fresh();
    const cn0 = await submit('normal', 100, '2026-12-01T10:00');
    await A.cancel({ username: U, id: cn0.body.approval.id, now: at('2026-12-02T09:00') });
    const cn0rs = await err(() => resubmit(cn0.body.approval.id, '2026-12-02T10:00', { amount: 80 }));
    ok('已取消的申请不可重提 → NOT_REJECTED', isErr(cn0rs, 'NOT_REJECTED') && cn0rs.status === 409, JSON.stringify(cn0rs));

    const ex0 = await submit('normal', 100, '2026-12-15T10:00');
    const ex0id = ex0.body.approval.id;
    await reject(ex0id, '2026-12-31T20:00', '月底驳回');
    const exLate = await err(() => resubmit(ex0id, '2027-01-02T10:00', { amount: 80 }));
    ok('跨月后重提 → RESUBMIT_EXPIRED 409', isErr(exLate, 'RESUBMIT_EXPIRED') && exLate.status === 409, JSON.stringify(exLate));
    const exSame = await resubmit(ex0id, '2026-12-31T22:00', { amount: 80, purpose: '月末当天重提' });
    ok('原申请月内（12-31 22:00）仍可重提 → 200 pending',
      exSame.status === 200 && exSame.body.approval.status === 'pending', JSON.stringify(exSame.body && exSame.body.approval));

    // 列表 / 详情：reject_reason、last_rejection、can_resubmit
    await fresh();
    const d0 = await submit('normal', 100, '2026-12-01T10:00');
    const d0id = d0.body.approval.id;
    await reject(d0id, '2026-12-02T09:00', '预算不合规');
    const nowB = R.beijingParts(new Date());
    const decNow = nowB.year === 2026 && nowB.month === 12;
    const dList = await A.listApprovals(U, { year: 2026, month: 12 });
    const dItem = dList.approvals.find(x => x.id === d0id);
    ok('列表：rejected 项带驳回原因，can_resubmit 按当前是否仍在 2026-12 判定',
      dItem && dItem.reject_reason === '预算不合规' && dItem.can_resubmit === decNow, JSON.stringify(dItem));
    const dDetail = await A.getApproval(U, d0id);
    ok('详情：reject_reason / last_rejection / can_resubmit 与列表一致',
      dDetail.approval.reject_reason === '预算不合规' && dDetail.last_rejection &&
      dDetail.last_rejection.reason === '预算不合规' && dDetail.approval.can_resubmit === decNow,
      JSON.stringify(dDetail.last_rejection));
    // 用「当前真实月份」的种子驳回单验证 can_resubmit=true（用例结果不随运行日漂移）
    const mmB = String(nowB.month).padStart(2, '0');
    const lastDayB = new Date(Date.UTC(nowB.year, nowB.month, 0)).getUTCDate();
    const insB = await db.exec(
      `INSERT INTO special_budget_approvals
         (approval_no, username, type, purpose, requested_amount, status, rule_version,
          applied_at, expires_at, installments, first_year, first_month)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ['SBRSCUR' + Date.now(), U, 'normal', '当月种子驳回单', 100, 'rejected', `${nowB.year}-v1`,
        `${nowB.year}-${mmB}-01 00:00:00`,
        `${nowB.year}-${mmB}-${String(lastDayB).padStart(2, '0')} 23:59:59`,
        1, nowB.year, nowB.month]);
    const curId = Number(insB.insertId);
    const curDetail = await A.getApproval(U, curId);
    ok('详情：当月驳回单 can_resubmit=true（无驳回事件时 reject_reason=null）',
      curDetail.approval.can_resubmit === true && curDetail.approval.reject_reason === null,
      JSON.stringify(curDetail.approval));
    const curList = await A.listApprovals(U, { year: nowB.year, month: nowB.month });
    ok('列表：当月驳回单 can_resubmit=true',
      curList.approvals.some(x => x.id === curId && x.can_resubmit === true),
      JSON.stringify(curList.approvals.map(x => [x.id, x.can_resubmit])));

    // ================= 15. 实际采购追溯（v3.4.22） =================
    // 申请用途写「小米床头灯」，实际关联的是另外几张采购单；详情/记录/台账/时间线都要能看出买了什么、挂的哪张单。
    await fresh();
    const trUser = await db.one('SELECT id FROM users WHERE username = ?', [U]);
    let trUid = trUser && trUser.id;
    if (!trUid) {
      const ins = await db.exec(
        'INSERT INTO users (username, password_hash, salt, hash_version, is_admin) VALUES (?,?,?,1,0)',
        [U, '0'.repeat(64), '0'.repeat(32)]);
      trUid = ins.insertId;
      createdUsers.push(U);
    }
    const trNeed1 = await db.exec(
      "INSERT INTO purchase_needs (user_id, name, category, status) VALUES (?,?,?,?)",
      [trUid, '电热毯', '日用', '已定点']);
    const trSup1 = await db.exec(
      "INSERT INTO purchase_suppliers (user_id, need_id, name, platform, price) VALUES (?,?,?,?,?)",
      [trUid, trNeed1.insertId, '彩虹', '京东', 102]);
    const trNeed2 = await db.exec(
      "INSERT INTO purchase_needs (user_id, name, category, status) VALUES (?,?,?,?)",
      [trUid, '夜灯', '电子', '已定点']);
    const trSup2 = await db.exec(
      "INSERT INTO purchase_suppliers (user_id, need_id, name, platform, price) VALUES (?,?,?,?,?)",
      [trUid, trNeed2.insertId, '树色', '拼多多', 45]);
    const trNeed3 = await db.exec(
      "INSERT INTO purchase_needs (user_id, name, category, status) VALUES (?,?,?,?)",
      [trUid, '旧床头灯', '电子', '已定点']);
    const trSup3 = await db.exec(
      "INSERT INTO purchase_suppliers (user_id, need_id, name, platform, price) VALUES (?,?,?,?,?)",
      [trUid, trNeed3.insertId, '小米', '京东', 30]);
    async function trOrder(needId, supId, price) {
      const r = await db.exec(
        `INSERT INTO purchase_orders
           (user_id, need_id, supplier_id, role, qty, price_paid, status, budget_type)
         VALUES (?,?,?, 'formal', 1, ?, '待下单', 'general')`,
        [trUid, needId, supId, price]);
      return r.insertId;
    }
    const trOld = await trOrder(trNeed3.insertId, trSup3.insertId, 30);
    const trO1 = await trOrder(trNeed1.insertId, trSup1.insertId, 102);
    const trO2 = await trOrder(trNeed2.insertId, trSup2.insertId, 45);
    const trSub = await submit('normal', 240, '2026-12-01T10:00', { purpose: '小米米家床头灯 3' });
    const trId = trSub.body.approval.id;
    await approve(trId, '2026-12-01T10:05');
    await A.linkOrder({ username: U, id: trId, orderId: trOld, now: at('2026-12-02T10:00'), idemKey: 'trace-link-old' });
    await A.unlinkOrder({ username: U, id: trId, orderId: trOld, now: at('2026-12-10T10:00'), idemKey: 'trace-unlink-old' });
    await A.linkOrder({ username: U, id: trId, orderId: trO1, now: at('2026-12-11T10:00'), idemKey: 'trace-link-1' });
    await A.linkOrder({ username: U, id: trId, orderId: trO2, now: at('2026-12-12T10:00'), idemKey: 'trace-link-2' });
    const trScheds = await db.query(
      "SELECT * FROM special_budget_schedules WHERE approval_id = ? AND status = 'planned' ORDER BY seq", [trId]);
    ok('追溯夹具：2 期待付（按单各一条）', trScheds.length === 2, JSON.stringify(trScheds.map(s => [s.seq, s.order_id])));
    const trS1 = trScheds.find(s => Number(s.order_id) === trO1);
    const trS2 = trScheds.find(s => Number(s.order_id) === trO2);
    await F.paySchedule({ username: U, scheduleId: trS1.id, orderId: trO1, now: at('2026-12-24T10:00'), idemKey: 'trace-pay-1' });
    await F.paySchedule({ username: U, scheduleId: trS2.id, orderId: trO2, now: at('2026-12-24T10:05'), idemKey: 'trace-pay-2' });

    const trDetail = await A.getApproval(U, trId);
    ok('详情：已结清审批仍返回全部关联（含已解除原关联）',
      trDetail.approval.status === 'closed' && trDetail.links.length === 3 &&
      trDetail.links.filter(l => l.status === 'active').length === 2 &&
      trDetail.links.some(l => l.status === 'released' && Number(l.order_id) === trOld),
      JSON.stringify({ st: trDetail.approval.status, links: trDetail.links.map(l => [l.order_id, l.status]) }));
    const trLink1 = trDetail.links.find(l => Number(l.order_id) === trO1);
    const trLinkOld = trDetail.links.find(l => Number(l.order_id) === trOld);
    ok('详情：关联单带商品名称/供应商/平台/订单状态',
      trLink1 && trLink1.order && trLink1.order.name === '电热毯' && trLink1.order.supplier === '彩虹' &&
      trLink1.order.platform === '京东' && trLink1.order.total === 102 && !!trLink1.order.status,
      JSON.stringify(trLink1 && trLink1.order));
    ok('详情：已解除的历史关联同样带原采购商品信息',
      trLinkOld && trLinkOld.order && trLinkOld.order.name === '旧床头灯' && trLinkOld.order.supplier === '小米',
      JSON.stringify(trLinkOld && trLinkOld.order));
    const trPaidSched = trDetail.schedules.find(s => Number(s.order_id) === trO1);
    const trRelSched = trDetail.schedules.find(s => s.status === 'released');
    ok('详情：每期付款/释放排期带对应采购商品（不只显示金额）',
      trPaidSched && trPaidSched.order && trPaidSched.order.name === '电热毯' && trPaidSched.status === 'paid' &&
      trRelSched && trRelSched.order && trRelSched.order.name === '旧床头灯',
      JSON.stringify({ paid: trPaidSched && trPaidSched.order && trPaidSched.order.name, rel: trRelSched && trRelSched.order && trRelSched.order.name }));

    const trList = await A.listApprovals(U, { year: 2026, month: 12 });
    const trItem = trList.approvals.find(x => x.id === trId);
    const trNames = (trItem && trItem.actual_items || []).map(it => it.order && it.order.name).sort().join(',');
    ok('记录列表：actual_items 列出实际采购商品（含已解除，名称按订单）',
      trItem && trItem.actual_items.length === 3 && trNames === '夜灯,旧床头灯,电热毯' &&
      trItem.actual_items.find(it => Number(it.order_id) === trO1).order.supplier === '彩虹',
      JSON.stringify(trItem && trItem.actual_items && trItem.actual_items.map(it => [it.order_id, it.status, it.order && it.order.name])));

    const trLedger = await L.getLedger(U, { year: 2026, month: 12 });
    const trLg = trLedger.approvals.find(x => x.id === trId);
    ok('台账：审批追溯带实际采购商品与金额',
      trLg && trLg.actual_items.length === 3 &&
      trLg.actual_items.some(it => it.order && it.order.name === '电热毯' && it.linked_amount === 102 && it.status === 'active') &&
      trLg.actual_items.some(it => it.order && it.order.name === '旧床头灯' && it.status === 'released'),
      JSON.stringify(trLg && trLg.actual_items && trLg.actual_items.map(it => [it.order && it.order.name, it.linked_amount, it.status])));

    const trTl = await L.getTimeline(U, { year: 2026, month: 12, approvalId: trId, limit: 100 });
    const linkEv = trTl.events.filter(e => e.event_type === 'link');
    const evO1 = linkEv.find(e => Number(e.order_id) === trO1);
    ok('时间线：关联事件带采购商品，且事件快照固化了 order_info',
      linkEv.length === 3 && evO1 && evO1.order && evO1.order.name === '电热毯' &&
      evO1.after && evO1.after.order_info && evO1.after.order_info.name === '电热毯' && evO1.after.order_info.supplier === '彩虹',
      JSON.stringify(evO1 && { order: evO1.order && evO1.order.name, snap: evO1.after && evO1.after.order_info && evO1.after.order_info.name }));
    const unlinkEv = trTl.events.find(e => e.event_type === 'unlink');
    ok('时间线：解除关联事件也带原采购商品', unlinkEv && unlinkEv.order && unlinkEv.order.name === '旧床头灯',
      JSON.stringify(unlinkEv && unlinkEv.order));
    const trLedgerCsv = L.ledgerCsv(trLedger);
    const trTlCsv = L.timelineCsv(trTl);
    ok('台账 CSV 导出含实际采购列与商品（含已解除标记）',
      trLedgerCsv.includes('实际采购') && trLedgerCsv.includes('电热毯') && trLedgerCsv.includes('旧床头灯') &&
      trLedgerCsv.includes('[已解除]'), trLedgerCsv.split('\r\n').filter(l => l.includes('SB2036') || l.includes('actual') || l.includes('电热毯')).slice(0, 2).join(' | '));
    ok('审计 CSV 导出含采购单号与商品列',
      trTlCsv.includes('采购商品') && trTlCsv.includes('#') && trTlCsv.includes('电热毯'),
      trTlCsv.split('\r\n').slice(0, 3).join(' | '));
  } catch (e) {
    console.error('FAIL', e && e.stack || e);
    process.exitCode = 1;
  } finally {
    try {
      for (const u of createdUsers) await db.exec('DELETE FROM users WHERE username = ?', [u]);
      if (createdUsers.length) {
        await db.exec('DELETE po FROM purchase_orders po LEFT JOIN users u ON u.id = po.user_id WHERE u.id IS NULL');
        await db.exec('DELETE pn FROM purchase_needs pn LEFT JOIN users u ON u.id = pn.user_id WHERE u.id IS NULL');
      }
      for (const t of ['special_budget_idempotency', 'special_budget_events', 'special_budget_schedules',
        'special_budget_links', 'special_budget_approvals', 'special_budget_snapshots', 'special_budget_rules']) {
        await db.exec(`DELETE FROM ${t}`);
      }
      migrateApply();
      await db.exec("UPDATE purchase_orders SET budget_type = 'general', special_approval_id = NULL WHERE budget_type <> 'general'");
    } catch (e) {
      console.error('cleanup failed:', e.message);
    }
    await db.pool.end();
  }

  console.log(`\n${passed} passed${process.exitCode ? '（有失败）' : ''}`);
})();
