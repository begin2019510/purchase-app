// audit.js - 统计页「审计」全屏页（对账健康 → 差在哪 → 动过什么）
// A 档：只复用现有接口（special-budget recon/ledger/timeline/snapshots/monitor + op_logs 按天），不加后端。
// 关键：对账差异为 0 才算可信；差异≠0 顶部红色否决并提示停止付款。
(function () {
  'use strict';

  var AUDIT = {
    loading: false,
    error: null,
    off: false,
    unconfigured: false,
    recon: null,
    ledger: null,
    timeline: null,
    snaps: null,
    monitor: null,
    monitorForbidden: false,
    monitorError: null,
    logs: null,
    logsError: null,
    poolChecks: null,
    year: 0,
    month: 0 // 1-12
  };

  var ACTION_LABELS = {
    login: '🟢 登录',
    register: '🆕 注册',
    logout: '🔴 退出登录',
    delete_user: '🔴 删除用户',
    create_invite: '📧 创建邀请码',
    status_change: '📋 状态变更',
    decide: '📋 决策',
    undecided: '📋 待定',
    cancel: '📋 取消',
    quick_purchase: '⚡ 极速采购',
    export: '📤 导出',
    budget_create: '🎯 新建预算',
    budget_update: '🎯 修改预算',
    budget_delete: '🎯 删除预算',
    expense_create: '🧾 新增记账',
    expense_update: '🧾 修改记账',
    expense_delete: '🧾 删除记账',
    change_password: '🔑 修改密码',
    agent_ticket: '🎫 Agent 票据',
    work_mode_ticket: '🎫 工作模式票据'
  };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function bjDateStr(offsetDays) {
    var d = new Date(Date.now() + 8 * 3600000 - (offsetDays || 0) * 86400000);
    return d.toISOString().slice(0, 10);
  }

  function reconLabel(name) {
    if (typeof SB_RECON_LABEL !== 'undefined' && SB_RECON_LABEL && SB_RECON_LABEL[name]) {
      return SB_RECON_LABEL[name];
    }
    return name;
  }

  function money(n) {
    if (typeof sbY === 'function') return sbY(n);
    return '¥' + (Math.round((Number(n) || 0) * 100) / 100).toFixed(2);
  }

  function actionLabel(a) {
    return ACTION_LABELS[a] || a;
  }

  // ---- 预算池恒等式（客户端重算，纯函数） ----
  function auditPoolChecks(month) {
    if (typeof getBudgetPool !== 'function') return null;
    var p = getBudgetPool(month);
    if (!p) return null;
    var eps = 0.005;
    function ok(a, b) { return Math.abs((Number(a) || 0) - (Number(b) || 0)) < eps; }
    var rows = [
      {
        name: '可用 = 预算 − 固定 − 分期',
        expect: Math.max((p.totalBudget || 0) - (p.fixedDeduction || 0) - (p.installmentDeduction || 0), 0),
        actual: p.available
      },
      {
        name: '一般已用 = 直购 + 记账',
        expect: (p.directPurchaseSpend || 0) + (p.expenseSpend || 0),
        actual: p.generalUsed
      },
      {
        name: '一般剩余 = 可用 − 一般已用',
        expect: (p.available || 0) - (p.generalUsed || 0),
        actual: p.generalRemaining
      },
      {
        name: '总支出 = 直购 + 分期 + 记账 + 特批',
        expect: (p.directPurchaseSpend || 0) + (p.installmentDeduction || 0) + (p.expenseSpend || 0) + (p.specialSpend || 0),
        actual: p.totalSpend
      }
    ];
    rows.forEach(function (r) { r.pass = ok(r.expect, r.actual); });
    return { pool: p, rows: rows, allPass: rows.every(function (r) { return r.pass; }) };
  }

  // ---- 近 N 日操作日志（list-logs 按天，客户端循环） ----
  async function auditFetchLogs(days) {
    var n = days || 7;
    var dates = [];
    for (var i = 0; i < n; i++) dates.push(bjDateStr(i));
    try {
      var results = await Promise.all(dates.map(async function (date) {
        try {
          var r = await fetch(API_BASE + '/api/auth?action=list-logs&date=' + date, {
            headers: { 'Authorization': 'Bearer ' + (typeof getPin === 'function' ? getPin() : '') },
            cache: 'no-store'
          });
          var d = null;
          try { d = await r.json(); } catch (e) { d = null; }
          if (!d || !d.ok) return [];
          return (d.logs || []).map(function (log) {
            log._date = date;
            return log;
          });
        } catch (e) { return []; }
      }));
      var all = [];
      results.forEach(function (arr) { all = all.concat(arr); });
      all.sort(function (a, b) {
        var ta = String(a.ts || a._date || '');
        var tb = String(b.ts || b._date || '');
        return ta < tb ? 1 : ta > tb ? -1 : 0;
      });
      return all.slice(0, 50);
    } catch (e) {
      throw e;
    }
  }

  // ---- 并行加载 ----
  async function auditLoad(force) {
    if (AUDIT.loading) return;
    AUDIT.loading = true;
    if (force) {
      AUDIT.recon = null;
      AUDIT.ledger = null;
      AUDIT.timeline = null;
      AUDIT.snaps = null;
      AUDIT.monitor = null;
      AUDIT.monitorForbidden = false;
      AUDIT.monitorError = null;
      AUDIT.logs = null;
      AUDIT.logsError = null;
      AUDIT.error = null;
      AUDIT.off = false;
      AUDIT.unconfigured = false;
    }
    var vm = (typeof getViewMonth === 'function') ? getViewMonth() : '';
    var y = Number(String(vm).slice(0, 4)) || new Date(Date.now() + 8 * 3600000).getUTCFullYear();
    var m = Number(String(vm).slice(5, 7)) || (new Date(Date.now() + 8 * 3600000).getUTCMonth() + 1);
    AUDIT.year = y;
    AUDIT.month = m;
    auditRender();

    var rs = await Promise.all([
      sbApi('GET', '/reconciliation?year=' + y + '&month=' + m),
      sbApi('GET', '/ledger?year=' + y + '&month=' + m),
      sbApi('GET', '/timeline?year=' + y + '&limit=50'),
      sbApi('GET', '/snapshots?year=' + y),
      sbApi('GET', '/monitor?year=' + y + '&month=' + m),
      auditFetchLogs(7).then(function (logs) { return { ok: true, logs: logs }; })
        .catch(function (e) { return { ok: false, err: e }; })
    ]);

    var anyOff = false;
    var anyConfigMissing = false;
    var hardErrors = [];

    function take(i, key, onOk) {
      var r = rs[i];
      if (r && r.off) { anyOff = true; return; }
      if (r && !r.ok) {
        if (r.code === 'CONFIG_MISSING') { anyConfigMissing = true; return; }
        if (key === 'monitor') {
          if (r.status === 403) { AUDIT.monitorForbidden = true; return; }
          AUDIT.monitorError = (typeof sbErrMsg === 'function') ? sbErrMsg(r) : (r.message || '加载失败');
          return;
        }
        if (key === 'logs') { AUDIT.logsError = true; return; }
        hardErrors.push(key + ':' + (r.message || r.code || r.status));
        return;
      }
      if (key === 'logs') { AUDIT.logs = r.logs; return; }
      onOk(r.data);
    }

    take(0, 'recon', function (d) { AUDIT.recon = d; });
    take(1, 'ledger', function (d) { AUDIT.ledger = d; });
    take(2, 'timeline', function (d) { AUDIT.timeline = d; });
    take(3, 'snaps', function (d) { AUDIT.snaps = d; });
    take(4, 'monitor', function (d) { AUDIT.monitor = d; });
    take(5, 'logs', function () {});

    AUDIT.off = anyOff && !AUDIT.recon && !AUDIT.ledger;
    AUDIT.unconfigured = anyConfigMissing && !AUDIT.recon;
    if (!AUDIT.recon && !AUDIT.off && !AUDIT.unconfigured && hardErrors.length) {
      AUDIT.error = hardErrors.join('；');
    }

    try { AUDIT.poolChecks = auditPoolChecks(y + '-' + pad2(m)); }
    catch (e) { AUDIT.poolChecks = null; }

    AUDIT.loading = false;
    auditRender();
  }

  // ---- ① 对账健康 ----
  function auditRenderHealth() {
    var h = '';
    var recon = AUDIT.recon;
    var diff = recon ? Number(recon.difference) || 0 : 0;
    var reconciled = recon ? !!recon.reconciled : false;

    if (recon) {
      if (!reconciled) {
        h += '<div class="sb-err" role="alert" style="margin-bottom:12px">'
          + '⚠ 对账差异 <b>' + money(diff) + '</b>，账实不符 —— <b>请立即停止付款操作</b>，'
          + '先在下方「② 差在哪」定位差异项，修复并对平后再继续。</div>';
      } else {
        h += '<div class="sb-ok" style="margin-bottom:12px">'
          + '✓ 对账通过：计划 / 付款事件 / 退款事件 / 释放事件差异为 ' + money(0) + '</div>';
      }
    }

    h += '<div class="sb-section-title">① 对账健康</div><div class="sb-card">';

    if (AUDIT.off) {
      h += '<div class="sb-note">特殊预算未开启，仅显示一般预算自洽与操作日志。</div>';
    } else if (AUDIT.unconfigured) {
      h += '<div class="sb-note">该年度未配置特殊预算；下方显示预算池自洽与操作日志。</div>';
    } else if (!recon) {
      h += '<div class="sb-empty">对账数据加载中…</div>';
    } else {
      var ann = recon.annual || {};
      var ap = recon.approvals || {};
      var lk = recon.links || {};
      h += '<div class="sb-grid">'
        + '<div class="sb-metric"><span class="sb-mini">对账差异</span><b class="' + (reconciled ? '' : 'sb-bad') + '">' + money(diff) + '</b></div>'
        + '<div class="sb-metric"><span class="sb-mini">年度已占用</span><b>' + money(ann.annual_committed) + '</b></div>'
        + '<div class="sb-metric"><span class="sb-mini">年度剩余</span><b>' + money(ann.annual_remaining) + '</b></div>'
        + '<div class="sb-metric"><span class="sb-mini">本月审批</span><b>' + (ap.count || 0) + ' 笔 · ' + money(ap.approved_amount) + '</b></div>'
        + '<div class="sb-metric"><span class="sb-mini">关联</span><b>' + (lk.count || 0) + ' 笔 · ' + money(lk.linked_amount) + '</b></div>'
        + '<div class="sb-metric"><span class="sb-mini">截至</span><b class="sb-mini">' + esc(String(recon.as_of || '')) + '</b></div>'
        + '</div>';
      if (recon.config && recon.config.scope) {
        h += '<div class="sb-note" style="margin-top:8px">口径：'
          + esc(typeof sbScopeText === 'function' ? sbScopeText(recon.config.scope) : recon.config.scope) + '</div>';
      }
    }

    // 预算池自洽
    if (AUDIT.poolChecks) {
      var pc = AUDIT.poolChecks;
      h += '<div class="sb-section-title" style="margin-top:12px">预算池自洽（一般预算）</div>';
      h += pc.allPass
        ? '<div class="sb-ok">✓ 恒等式全部成立</div>'
        : '<div class="sb-warn">⚠ 存在不一致的恒等式，见「② 差在哪」</div>';
    }

    // 快照
    if (!AUDIT.off && AUDIT.snaps) {
      var miss = AUDIT.snaps.missing_months || [];
      var exp = AUDIT.snaps.expected_months || [];
      h += '<div class="sb-section-title" style="margin-top:12px">月度快照</div>';
      if (miss.length) {
        h += '<div class="sb-warn">应有 ' + exp.length + ' 个；缺失 ' + miss.length + ' 个：'
          + esc(miss.map(function (m) { return AUDIT.year + '-' + pad2(m); }).join('、')) + '</div>';
      } else {
        h += '<div class="sb-ok">✓ 应有 ' + exp.length + ' 个，无缺失</div>';
      }
    }

    // 试运行健康度（管理员）
    if (AUDIT.monitorForbidden) {
      h += '<div class="sb-note" style="margin-top:8px">仅管理员可查看全局限额监控。</div>';
    } else if (AUDIT.monitor) {
      var v = AUDIT.monitor.verdict || '';
      var cls = v === 'PASS' ? 'green' : (v === 'WARN' ? 'amber' : 'red');
      h += '<div style="margin-top:10px"><span class="sb-chip ' + cls + '">试运行健康度 '
        + esc(v || '—') + '</span></div>';
    }

    h += '</div>';
    return h;
  }

  // ---- ② 差在哪 ----
  function auditRenderDiff() {
    var h = '<div class="sb-section-title">② 差在哪</div>';
    var body = '';

    var recon = AUDIT.recon;
    if (recon && Array.isArray(recon.checks) && recon.checks.length) {
      body += '<div class="sb-card"><div class="sb-section-title" style="margin-top:0">对账检查项</div>'
        + '<table class="sb-table"><thead><tr><th>检查</th><th>应有</th><th>实际</th><th>差异</th></tr></thead><tbody>';
      recon.checks.forEach(function (c) {
        var bad = Math.abs(Number(c.difference) || 0) >= 0.005;
        body += '<tr><td>' + esc(reconLabel(c.name)) + '</td>'
          + '<td class="n">' + money(c.expected) + '</td>'
          + '<td class="n">' + money(c.actual) + '</td>'
          + '<td class="n"' + (bad ? ' style="color:#dc2626;font-weight:800"' : '') + '>'
          + money(c.difference) + '</td></tr>';
      });
      body += '</tbody></table></div>';

      var cf = recon.cash_flow;
      if (cf) {
        body += '<div class="sb-card" style="margin-top:10px"><div class="sb-section-title" style="margin-top:0">现金流拆分</div>'
          + '<table class="sb-table"><tbody>'
          + '<tr><td>一般采购</td><td class="n">' + money(cf.general && cf.general.amount) + '</td></tr>'
          + '<tr><td>特殊实付</td><td class="n">' + money(cf.special && cf.special.paid) + '</td></tr>'
          + '<tr><td>特殊退款</td><td class="n">' + money(cf.special && cf.special.refunded) + '</td></tr>'
          + '<tr><td>特殊净现金</td><td class="n">' + money(cf.special && cf.special.net) + '</td></tr>'
          + '<tr><td><b>合计</b></td><td class="n"><b>' + money(cf.total) + '</b></td></tr>'
          + '</tbody></table>'
          + (cf.note ? '<div class="sb-note" style="margin-top:6px">' + esc(cf.note) + '</div>' : '')
          + '</div>';
      }
    } else if (!AUDIT.off && !AUDIT.unconfigured && !AUDIT.loading) {
      body += '<div class="sb-card"><div class="sb-empty">对账检查项暂不可用</div></div>';
    }

    // 预算池恒等式
    if (AUDIT.poolChecks) {
      body += '<div class="sb-card" style="margin-top:10px"><div class="sb-section-title" style="margin-top:0">预算池恒等式</div>'
        + '<table class="sb-table"><thead><tr><th>恒等式</th><th>应有</th><th>实际</th><th></th></tr></thead><tbody>';
      AUDIT.poolChecks.rows.forEach(function (r) {
        body += '<tr><td>' + esc(r.name) + '</td>'
          + '<td class="n">' + money(r.expect) + '</td>'
          + '<td class="n">' + money(r.actual) + '</td>'
          + '<td>' + (r.pass ? '✓' : '<span style="color:#dc2626;font-weight:800">✗</span>') + '</td></tr>';
      });
      body += '</tbody></table></div>';
    }

    // 监控 19 项
    if (AUDIT.monitorForbidden) {
      body += '<div class="sb-card" style="margin-top:10px"><div class="sb-note">仅管理员可查看全局限额监控。</div></div>';
    } else if (AUDIT.monitor && Array.isArray(AUDIT.monitor.checks)) {
      body += '<div class="sb-card" style="margin-top:10px"><div class="sb-section-title" style="margin-top:0">试运行检查项</div>'
        + '<div class="sb-monitor-checks">'
        + AUDIT.monitor.checks.map(function (x) {
          var cls = x.status === 'pass' ? 'ok' : (x.status === 'warn' ? 'warn' : 'fail');
          var mark = x.status === 'pass' ? '✓' : (x.status === 'warn' ? '!' : '✕');
          return '<span class="sb-monitor-pill ' + cls + '" title="'
            + esc(typeof x.detail === 'string' ? x.detail : JSON.stringify(x.detail || '')) + '">'
            + mark + ' ' + esc(x.label || x.key || '') + '</span>';
        }).join('')
        + '</div></div>';
    }

    // 指纹
    if (AUDIT.ledger && AUDIT.ledger.fingerprint) {
      body += '<div class="sb-card" style="margin-top:10px"><div class="sb-section-title" style="margin-top:0">审计指纹</div>'
        + '<div class="sb-fingerprint">' + esc(AUDIT.ledger.fingerprint) + '</div>'
        + '<div class="sb-note">由台账数字确定性计算；导出 CSV 含同一指纹，可核对页面与导出是否一致。</div></div>';
    }

    if (!body) body = '<div class="sb-card"><div class="sb-empty">暂无差异数据</div></div>';
    return h + body;
  }

  // ---- ③ 动过什么 ----
  function auditRenderTrail() {
    var h = '<div class="sb-section-title">③ 动过什么</div>';

    // 事件时间线
    var tl = AUDIT.timeline;
    if (AUDIT.off) {
      h += '<div class="sb-card"><div class="sb-note">特殊预算未开启，无审计事件时间线。</div></div>';
    } else if (!tl) {
      h += '<div class="sb-card"><div class="sb-empty">' + (AUDIT.loading ? '时间线加载中…' : '时间线暂无数据') + '</div></div>';
    } else {
      var evs = tl.events || [];
      if (!evs.length) {
        h += '<div class="sb-card"><div class="sb-empty">本年度暂无审计事件。</div></div>';
      } else {
        h += '<div class="sb-note" style="margin-bottom:8px">共 ' + (tl.total != null ? tl.total : evs.length)
          + ' 条，显示最近 ' + Math.min(evs.length, 30) + ' 条（倒序）。</div>';
        h += evs.slice(0, 30).map(function (e) {
          var cls = e.event_type === 'config_update' || e.event_type === 'refund' ? 'warn'
            : (e.event_type === 'pay' ? 'ok' : '');
          var amount = e.amount == null ? '' : money(e.amount);
          var detail = '<details><summary>查看变更前 / 后</summary><pre class="sb-code">'
            + esc(JSON.stringify({ before: e.before, after: e.after }, null, 2)) + '</pre></details>';
          return '<div class="sb-event ' + cls + '">'
            + '<div class="sb-event-head"><b>' + esc(e.event_label || e.event_type || '') + '</b>'
            + '<span class="sb-event-amount">' + amount + '</span></div>'
            + '<div class="sb-event-meta">' + esc(e.at || '') + ' · ' + esc(e.actor || '')
            + ' · ' + esc(e.rule_version || '—') + (e.ip ? ' · IP ' + esc(e.ip) : '') + '</div>'
            + (e.reason ? '<div class="sb-event-meta">原因：' + esc(e.reason) + '</div>' : '')
            + detail + '</div>';
        }).join('');
        if (tl.has_more) h += '<div class="sb-note">还有更早事件未显示。</div>';
      }
    }

    // 配置变更历史
    var hist = (tl && tl.config_history) || [];
    if (!AUDIT.off && hist.length) {
      h += '<div class="sb-section-title">配置变更历史（只读）</div><div class="sb-card"><div class="sb-history">'
        + hist.slice().reverse().map(function (x) {
          return '<div><b>' + esc(x.rule_version || '') + '</b> · 上限 ' + money(x.annual_cap)
            + ' · ' + esc(x.changed_by || 'seed') + ' · ' + esc(x.created_at || '')
            + (x.change_reason ? '<br>' + esc(x.change_reason) : '') + '</div>';
        }).join('')
        + '</div></div>';
    }

    // 近 7 日操作日志
    h += '<div class="sb-section-title">近 7 日操作日志</div>';
    if (AUDIT.logsError) {
      h += '<div class="sb-card"><div class="sb-warn">操作日志加载失败</div></div>';
    } else if (!AUDIT.logs) {
      h += '<div class="sb-card"><div class="sb-empty">' + (AUDIT.loading ? '日志加载中…' : '暂无日志') + '</div></div>';
    } else if (!AUDIT.logs.length) {
      h += '<div class="sb-card"><div class="sb-empty">近 7 日暂无操作日志</div></div>';
    } else {
      h += '<div class="sb-note" style="margin-bottom:8px">显示最近 ' + AUDIT.logs.length
        + ' 条；完整历史见 设置 → 操作日志。</div>';
      h += '<div class="sb-card">' + AUDIT.logs.map(function (log) {
        var who = log.username ? esc(log.username) + ' · ' : '';
        var detail = '';
        try {
          detail = (typeof formatLogDetail === 'function')
            ? formatLogDetail(log)
            : esc(String(log.details || ''));
        } catch (e) { detail = esc(String(log.details || '')); }
        return '<div class="sb-event">'
          + '<div class="sb-event-head"><b>' + esc(actionLabel(log.action)) + '</b>'
          + '<span class="sb-event-amount sb-mini">' + esc(log.ts || log._date || '') + '</span></div>'
          + '<div class="sb-event-meta">' + who + (log.ip ? 'IP ' + esc(log.ip) : '') + '</div>'
          + (detail ? '<div class="sb-event-meta">' + detail + '</div>' : '')
          + '</div>';
      }).join('') + '</div>';
    }

    return h;
  }

  // ---- 总渲染 ----
  function auditRender() {
    var body = document.getElementById('auditBody');
    if (!body) return;

    if (AUDIT.loading && !AUDIT.recon && !AUDIT.poolChecks && !AUDIT.logs) {
      body.innerHTML = '<div class="sb-card"><div class="sb-empty">审计加载中…</div></div>';
      return;
    }

    var h = '';
    if (AUDIT.error && !AUDIT.recon) {
      h += '<div class="sb-warn" style="margin-bottom:12px">' + esc(AUDIT.error) + '</div>';
    }
    h += auditRenderHealth();
    h += auditRenderDiff();
    h += auditRenderTrail();
    body.innerHTML = h;
  }

  // ---- 开关 ----
  function openAudit() {
    try {
      var ov = document.getElementById('auditOverlay');
      if (!ov) return;
      AUDIT.loading = false;
      AUDIT.error = null;
      ov.classList.add('active');
      document.body.classList.add('audit-open');
      auditLoad(true);
    } catch (e) {
      console.error('openAudit', e);
      if (typeof toast === 'function') toast('审计打开失败');
    }
  }

  function closeAudit() {
    var ov = document.getElementById('auditOverlay');
    if (ov) ov.classList.remove('active');
    document.body.classList.remove('audit-open');
    try {
      if (typeof currentTab !== 'undefined' && currentTab === 'stats' && typeof renderStats === 'function') {
        renderStats();
      }
    } catch (e) {}
  }

  window.openAudit = openAudit;
  window.closeAudit = closeAudit;
  window.auditLoad = auditLoad;

  if (typeof App !== 'undefined') {
    App.audit = {
      open: openAudit,
      close: closeAudit,
      load: auditLoad,
      render: auditRender,
      poolChecks: auditPoolChecks,
      state: AUDIT
    };
  }
})();
