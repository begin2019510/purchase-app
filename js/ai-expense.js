// ai-expense.js — AI 支出分析（月度报告 + 追问）与模型供应商设置
// 依赖：utils.js（esc/toast/getViewMonth）、auth.js（getPin/refreshAccessToken）、api.js（API_BASE）
// 所有请求走同源 /api/ai/*；API Key 仅在保存时提交，不在前端保存/回显明文。

var AIX_STORAGE_PROVIDER = 'ai_provider_id';
var AIX_DEFAULT_QUESTIONS = [
  '本月支出主要花在哪里？',
  '和上个月相比有什么变化？',
  '预算执行得怎么样？有哪些可以省？',
  '特殊预算现在还剩多少？'
];

var AIX = {
  providers: null,
  providersLoading: false,
  providersPromise: null,
  providersErr: null,
  presets: [],
  month: null,
  repMonth: null,
  report: null,
  reportCollapsed: null,
  reportToolsOpen: null,
  meta: null,
  stale: false,
  repLoading: false,
  reportErr: null,
  genLoading: false,
  genForce: false,
  providerId: null,
  convos: {},
  convoLoaded: {},
  convoLoading: {},
  convoErrByMonth: {},
  convoPromises: {},
  convoSaving: {},
  convoDirty: {},
  convoSaveErrByMonth: {},
  chatLoadingMonth: null,
  chatErrByMonth: {},
  draft: '',
  seq: 0,
  set: null,
  review: null,
  // AI 助手工作台（独立全屏页，v3.4.19）：与统计页共用 AIX 数据与接口
  wbOpen: false,
  wbSideOpen: false,
  wbToolsOpen: {},
  wbLastMsgCount: 0
};

// 管理员可见性：AI 功能当前仅 admin 账号可用（服务端 /api/ai/* 同样 403 兜底）
function aixIsAdmin() {
  try {
    var f = localStorage.getItem('auth_is_admin');
    if (f === '1') return true;
    if (f === '0') return false;
    return localStorage.getItem('auth_user') === 'admin';
  } catch (e) { return false; }
}
function aiSyncAdminVis() {
  var el = document.getElementById('settingsItemAi');
  if (el) el.style.display = aixIsAdmin() ? '' : 'none';
  var hb = document.getElementById('aixHeaderBtn');
  if (hb) hb.style.display = aixIsAdmin() ? '' : 'none';
}
(function () {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', aiSyncAdminVis);
  else aiSyncAdminVis();
})();

function aixBjNowMonth() {
  try { return getThisMonth(); } catch (e) { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7); }
}

function aixFmtTime(iso) {
  try {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  } catch (e) { return ''; }
}

function aixErrMsg(r) {
  if (!r) return '请求失败';
  if (r.code === 'NO_PROVIDER') return '请先配置 AI 模型供应商';
  if (r.status === 401) return '登录已失效，请重新登录';
  return r.error || '请求失败，请稍后重试';
}

async function aixFetch(method, path, body, timeoutMs) {
  if (!aixIsAdmin()) return { ok: false, status: 403, code: 'AI_ADMIN_ONLY', error: 'AI 功能仅限管理员使用' };
  var url = API_BASE + '/api/ai' + path;
  var headers = { 'Authorization': 'Bearer ' + getPin() };
  var opts = { method: method, headers: headers, cache: 'no-store' };
  if (method !== 'GET' && body !== undefined) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  var ctl = null, timer = null;
  if (typeof AbortController !== 'undefined') {
    ctl = new AbortController();
    opts.signal = ctl.signal;
    timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, timeoutMs || 30000);
  }
  try {
    var r = await fetch(url, opts);
    if (r.status === 401) {
      var nt = typeof refreshAccessToken === 'function' ? await refreshAccessToken() : null;
      if (nt) {
        headers['Authorization'] = 'Bearer ' + nt;
        r = await fetch(url, opts);
      }
      if (r.status === 401) {
        if (typeof clearTokens === 'function') clearTokens();
        if (typeof setAuthLocked === 'function') setAuthLocked(true);
      }
    }
    var data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    if (!r.ok) {
      return {
        ok: false, status: r.status,
        code: (data && data.code) || '',
        error: (data && (data.error || data.message)) || ('请求失败（HTTP ' + r.status + '）'),
        data: data
      };
    }
    return { ok: true, status: r.status, data: data || {} };
  } catch (e) {
    if (e && e.name === 'AbortError') return { ok: false, status: 0, code: 'TIMEOUT', error: '请求超时，请稍后重试' };
    return { ok: false, status: 0, code: 'NETWORK', error: '网络错误，请检查网络后重试' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------- 供应商列表 ----------
function aixApplyProviderList(data) {
  AIX.providers = Array.isArray(data.providers) ? data.providers : [];
  AIX.presets = Array.isArray(data.presets) ? data.presets : [];
  AIX.providersErr = null;
  var valid = null;
  for (var i = 0; i < AIX.providers.length; i++) {
    if (String(AIX.providers[i].id) === String(AIX.providerId)) { valid = AIX.providers[i]; break; }
  }
  if (!valid) {
    var saved = '';
    try { saved = localStorage.getItem(AIX_STORAGE_PROVIDER) || ''; } catch (e) {}
    for (var j = 0; j < AIX.providers.length; j++) {
      if (String(AIX.providers[j].id) === String(saved)) { valid = AIX.providers[j]; break; }
    }
  }
  if (!valid) {
    for (var k = 0; k < AIX.providers.length; k++) {
      if (AIX.providers[k].isDefault) { valid = AIX.providers[k]; break; }
    }
  }
  if (!valid && AIX.providers.length) valid = AIX.providers[0];
  AIX.providerId = valid ? valid.id : null;
}

function aixLoadProviders(force) {
  if (AIX.providers && !force) return Promise.resolve(true);
  if (AIX.providersPromise) return AIX.providersPromise;
  AIX.providersLoading = true;
  AIX.providersPromise = aixFetch('GET', '/providers', undefined, 15000).then(function (r) {
    AIX.providersLoading = false;
    AIX.providersPromise = null;
    if (!r.ok) {
      AIX.providersErr = aixErrMsg(r);
      return false;
    }
    aixApplyProviderList(r.data);
    return true;
  }, function () {
    AIX.providersLoading = false;
    AIX.providersPromise = null;
    AIX.providersErr = '加载失败';
    return false;
  });
  return AIX.providersPromise;
}

function aixSelectedProvider() {
  if (!AIX.providers || !AIX.providers.length) return null;
  for (var i = 0; i < AIX.providers.length; i++) {
    if (String(AIX.providers[i].id) === String(AIX.providerId)) return AIX.providers[i];
  }
  for (var j = 0; j < AIX.providers.length; j++) {
    if (AIX.providers[j].isDefault) { AIX.providerId = AIX.providers[j].id; return AIX.providers[j]; }
  }
  AIX.providerId = AIX.providers[0].id;
  return AIX.providers[0];
}

function aixSelectProvider(id) {
  var changed = String(AIX.providerId) !== String(id);
  AIX.providerId = Number(id) || id;
  try { localStorage.setItem(AIX_STORAGE_PROVIDER, String(AIX.providerId)); } catch (e) {}
  if (changed) AIX.chatErrByMonth = {};
  aixRender();
}

// ---------- 月度报告 ----------
async function aixLoadReport(month) {
  if (!month) return;
  var seq = ++AIX.seq;
  AIX.repMonth = month;
  AIX.repLoading = true;
  AIX.report = null;
  AIX.meta = null;
  AIX.stale = false;
  AIX.reportErr = null;
  AIX.genLoading = false;
  aixRender();
  var r = await aixFetch('GET', '/reports?month=' + encodeURIComponent(month), undefined, 25000);
  if (seq !== AIX.seq || AIX.repMonth !== month) return;
  AIX.repLoading = false;
  if (!r.ok) {
    AIX.reportErr = { kind: 'load', message: aixErrMsg(r) };
    aixRender();
    return;
  }
  var d = r.data || {};
  AIX.report = d.report || null;
  AIX.meta = d.meta || null;
  AIX.stale = !!d.stale;
  aixRender();
}

function aixGenerateReport(force) {
  if (AIX.genLoading) return;
  var prov = aixSelectedProvider();
  if (!prov) { toast('请先配置 AI 模型供应商'); openAiSettings(); return; }
  var month = AIX.month || aixBjNowMonth();
  var seq = ++AIX.seq;
  AIX.repMonth = month;
  AIX.genLoading = true;
  AIX.genForce = !!force;
  AIX.reportErr = null;
  aixRender();
  aixFetch('POST', '/reports/generate', {
    month: month,
    providerId: prov.id,
    force: !!force
  }, 90000).then(function (r) {
    if (seq !== AIX.seq || AIX.repMonth !== month) return;
    AIX.genLoading = false;
    AIX.genForce = false;
    if (!r.ok) {
      AIX.reportErr = { kind: 'gen', message: aixErrMsg(r) };
      if (r.code === 'NO_PROVIDER') { aixLoadProviders(true).then(aixRender); }
      aixRender();
      return;
    }
    var d = r.data || {};
    AIX.report = d.report || null;
    AIX.meta = d.meta || null;
    AIX.stale = !!d.stale;
    AIX.repLoading = false;
    aixSetReportCollapsed(false);
    if (typeof toast === 'function') toast(d.cached ? '已使用缓存报告' : '报告已生成');
    aixRender();
  });
}

// ---------- 追问对话 ----------
function aixConvo(month) {
  var m = month || AIX.month || aixBjNowMonth();
  if (!AIX.convos[m]) AIX.convos[m] = [];
  return AIX.convos[m];
}
function aixChatLoading() { return AIX.chatLoadingMonth === (AIX.month || aixBjNowMonth()); }
function aixChatErr() { return AIX.chatErrByMonth[AIX.month || aixBjNowMonth()] || null; }

var AIX_CONVO_MAX_MESSAGES = 200;

function aixNormalizeConvo(input) {
  if (!Array.isArray(input)) return [];
  var arr = input.filter(function (m) {
    return m && typeof m === 'object' && (m.role === 'user' || m.role === 'assistant');
  }).slice(-AIX_CONVO_MAX_MESSAGES);
  arr.forEach(function (m) {
    if (m.role !== 'assistant' || !Array.isArray(m.proposals)) return;
    m.proposals.forEach(function (p) {
      // 页面在写入账本中途关闭时，下次打开把「记账中」还原为待确认，避免草稿卡死
      if (p && p._status === 'saving') p._status = 'pending';
    });
  });
  return arr;
}

function aixLoadConvo(month, force) {
  var m = month || AIX.month || aixBjNowMonth();
  if (AIX.convoPromises[m] && !force) return AIX.convoPromises[m];
  if (AIX.convoLoaded[m] && !force) return Promise.resolve(true);
  AIX.convoLoading[m] = true;
  delete AIX.convoErrByMonth[m];
  var p = aixFetch('GET', '/conversations?month=' + encodeURIComponent(m), undefined, 15000).then(function (r) {
    if (AIX.convoPromises[m] === p) delete AIX.convoPromises[m];
    AIX.convoLoading[m] = false;
    if (!r || !r.ok) {
      AIX.convoErrByMonth[m] = aixErrMsg(r);
      if (AIX.month === m) aixRender();
      return false;
    }
    AIX.convos[m] = aixNormalizeConvo((r.data || {}).messages);
    AIX.convoLoaded[m] = true;
    delete AIX.convoErrByMonth[m];
    delete AIX.convoSaveErrByMonth[m];
    if (AIX.month === m) aixRender();
    return true;
  });
  AIX.convoPromises[m] = p;
  if (AIX.month === m) aixRender();
  return p;
}

function aixRetryLoadConvo() {
  var m = AIX.month || aixBjNowMonth();
  aixLoadConvo(m, true);
}

function aixPersistConvo(month) {
  var m = month || AIX.month || aixBjNowMonth();
  if (!AIX.convoLoaded[m]) return Promise.resolve(false);
  if (AIX.convoSaving[m]) {
    AIX.convoDirty[m] = true;
    return AIX.convoSaving[m];
  }
  AIX.convoDirty[m] = false;
  var hadSaveErr = !!AIX.convoSaveErrByMonth[m];
  var snapshot = [];
  try { snapshot = JSON.parse(JSON.stringify(AIX.convos[m] || [])); }
  catch (e) { snapshot = (AIX.convos[m] || []).slice(); }
  var p = aixFetch('PUT', '/conversations', { month: m, messages: snapshot }, 20000).then(function (r) {
    if (AIX.convoSaving[m] === p) delete AIX.convoSaving[m];
    if (!r || !r.ok) {
      AIX.convoDirty[m] = true;
      AIX.convoSaveErrByMonth[m] = aixErrMsg(r);
      if (AIX.month === m) aixRender();
      return false;
    }
    if (hadSaveErr) {
      delete AIX.convoSaveErrByMonth[m];
      if (AIX.month === m) aixRender();
    }
    if (AIX.convoDirty[m]) return aixPersistConvo(m);
    return true;
  });
  AIX.convoSaving[m] = p;
  return p;
}

function aixRetrySaveConvo() {
  var m = AIX.month || aixBjNowMonth();
  if (!AIX.convoLoaded[m]) return;
  aixPersistConvo(m);
}

function aixClearChat() {
  var m = AIX.month || aixBjNowMonth();
  if (aixChatLoading()) { toast('正在回答中，请稍候再清空'); return; }
  if (!AIX.convoLoaded[m]) return;
  AIX.convos[m] = [];
  delete AIX.chatErrByMonth[m];
  delete AIX.convoSaveErrByMonth[m];
  AIX.draft = '';
  aixRender();
  aixPersistConvo(m);
}

function aixAskPreset(q) {
  if (AIX.chatLoadingMonth) return;
  aixSendChat(q);
}

function aixSendChat(text) {
  var q = String(text !== undefined ? text : AIX.draft).trim();
  var month = AIX.month || aixBjNowMonth();
  if (!q || aixChatLoading()) return;
  if (!AIX.convoLoaded[month]) { toast('对话记录尚在加载，请稍候'); return; }
  if (q.length > 1000) { toast('问题最多 1000 字'); return; }
  var prov = aixSelectedProvider();
  if (!prov) { toast('请先配置 AI 模型供应商'); openAiSettings(); return; }
  var conv = aixConvo(month);
  if (conv.length + 2 > AIX_CONVO_MAX_MESSAGES) { toast('对话记录已达 ' + AIX_CONVO_MAX_MESSAGES + ' 条上限，请清空后再继续'); return; }
  var history = conv.slice(-12).map(function (m) { return { role: m.role, content: m.content }; });
  conv.push({ role: 'user', content: q, at: new Date().toISOString() });
  AIX.draft = '';
  AIX.chatLoadingMonth = month;
  delete AIX.chatErrByMonth[month];
  aixRender();
  aixPersistConvo(month);
  var provId = prov.id;
  aixFetch('POST', '/chat', {
    month: month,
    providerId: provId,
    question: q,
    history: history
  }, 75000).then(function (r) {
    if (AIX.chatLoadingMonth === month) AIX.chatLoadingMonth = null;
    if (!r.ok) {
      AIX.chatErrByMonth[month] = aixErrMsg(r);
      // 失败时撤回本次未获回答的提问，并把问题放回输入框，避免把失败提问带进下一轮上下文
      var cc = aixConvo(month);
      if (cc.length && cc[cc.length - 1].role === 'user' && cc[cc.length - 1].content === q) cc.pop();
      aixPersistConvo(month);
      if (AIX.month === month) {
        if (!AIX.draft) AIX.draft = q;
        aixRender();
      }
      return;
    }
    var d = r.data || {};
    var props = Array.isArray(d.proposals) ? d.proposals.map(function (p) {
      if (!p || typeof p !== 'object') return null;
      var copy = {};
      for (var k in p) { if (Object.prototype.hasOwnProperty.call(p, k)) copy[k] = p[k]; }
      copy._status = 'pending';
      return copy;
    }).filter(Boolean) : [];
    var c = aixConvo(month);
    c.push({
      role: 'assistant',
      content: String(d.answer || ''),
      meta: d.meta || null,
      proposals: props,
      at: new Date().toISOString()
    });
    aixPersistConvo(month);
    if (AIX.month === month) aixRender();
  });
}

function aixRender() {
  var mount = document.getElementById('aiExpenseMount');
  if (mount) mount.innerHTML = aixSectionHtml();
  if (AIX.wbOpen) aixWbRender();
}

function aixListHtml(items, cls) {
  if (!Array.isArray(items) || !items.length) return '';
  return '<ul class="aix-list ' + (cls || '') + '">' + items.map(function (x) {
    return '<li>' + esc(x) + '</li>';
  }).join('') + '</ul>';
}

function aixIsReportCollapsed() {
  if (AIX.reportCollapsed === null || AIX.reportCollapsed === undefined) {
    try { AIX.reportCollapsed = localStorage.getItem('aix_report_collapsed') === '1'; }
    catch (e) { AIX.reportCollapsed = false; }
  }
  return !!AIX.reportCollapsed;
}

function aixSetReportCollapsed(v) {
  AIX.reportCollapsed = !!v;
  try { localStorage.setItem('aix_report_collapsed', AIX.reportCollapsed ? '1' : '0'); } catch (e) {}
}

function aixToggleReport() {
  aixSetReportCollapsed(!aixIsReportCollapsed());
  aixRender();
}

function aixToolsOpen() {
  if (AIX.reportToolsOpen === null || AIX.reportToolsOpen === undefined) {
    try { AIX.reportToolsOpen = localStorage.getItem('aix_tools_open') === '1'; }
    catch (e) { AIX.reportToolsOpen = false; }
  }
  return !!AIX.reportToolsOpen;
}

function aixSetToolsOpen(v) {
  AIX.reportToolsOpen = !!v;
  try { localStorage.setItem('aix_tools_open', AIX.reportToolsOpen ? '1' : '0'); } catch (e) {}
}

function aixToggleTools() {
  aixSetToolsOpen(!aixToolsOpen());
  aixRender();
}

function aixFmtToolPreview(s) {
  if (s === null || s === undefined || s === '') return '';
  try { return JSON.stringify(JSON.parse(s), null, 2); } catch (e) { return String(s); }
}

function aixToolCallsHtml(tcs) {
  if (!Array.isArray(tcs) || !tcs.length) return '';
  var html = '';
  tcs.forEach(function (tc, idx) {
    if (!tc || typeof tc !== 'object') return;
    if (tc.fallback) {
      var label = tc.fallback === 'compact_retry' ? '精简模式重试（未调用工具）' : String(tc.fallback);
      html += '<div class="aix-tool-item"><div class="aix-tool-head"><span class="aix-tool-idx">' + (idx + 1) + '</span><span class="aix-tool-cmd">' + esc(label) + '</span></div></div>';
      return;
    }
    var ok = tc.ok !== false;
    var cmd = tc.command !== undefined && tc.command !== null && tc.command !== ''
      ? String(tc.command)
      : (tc.tool ? String(tc.tool) : '（空命令）');
    html += '<div class="aix-tool-item">'
      + '<div class="aix-tool-head"><span class="aix-tool-idx">' + (idx + 1) + '</span>'
      + '<span class="aix-tool-status ' + (ok ? 'ok' : 'fail') + '">' + (ok ? '成功' : '失败') + '</span>'
      + '<code class="aix-tool-cmd">' + esc(cmd) + '</code></div>';
    if (tc.preview) {
      html += '<pre class="aix-tool-preview">' + esc(aixFmtToolPreview(tc.preview)) + (tc.truncated ? '\n…（内容过长，已截断）' : '') + '</pre>';
    } else {
      html += '<div class="aix-tool-empty">旧记录未保存返回内容</div>';
    }
    html += '</div>';
  });
  return html;
}

function aixReportHtml() {
  var month = AIX.month || aixBjNowMonth();
  var html = '';
  if (AIX.repLoading) {
    return '<div class="aix-loading"><span class="aix-spin"></span>正在读取 ' + esc(month) + ' 的分析报告…</div>';
  }
  if (AIX.reportErr && AIX.reportErr.kind === 'load') {
    html += '<div class="aix-err">报告读取失败：' + esc(AIX.reportErr.message) + '</div>';
    html += '<div class="aix-btn-row"><button class="aix-btn sm" onclick="aixReloadReport()">重试</button></div>';
    return html;
  }
  if (AIX.genLoading) {
    html += '<div class="aix-report-empty">'
      + '<div class="aix-loading" style="justify-content:center;padding:4px 0 8px"><span class="aix-spin"></span>' + (AIX.genForce ? '正在重新生成' : '正在生成') + ' ' + esc(month) + ' 报告…</div>'
      + '<div class="s">模型会读取本月的只读汇总快照，必要时通过只读 CLI 查询明细；通常需要 10–40 秒。</div>'
      + '<button class="aix-btn block" disabled>生成中，请稍候…</button>'
      + '</div>';
    if (AIX.report) html += '<div class="aix-note">上次生成的报告仍可在下方查看，完成后会自动更新。</div>';
    return html;
  }
  if (AIX.reportErr && AIX.reportErr.kind === 'gen') {
    html += '<div class="aix-err">生成失败：' + esc(AIX.reportErr.message) + '</div>';
  }
  if (!AIX.report) {
    html += '<div class="aix-report-empty">'
      + '<div class="t">还没有 ' + esc(month) + ' 的 AI 分析报告</div>'
      + '<div class="s">基于当前账本数据生成结构化月度报告：总体结论、亮点、分类解读、预算执行、风险与建议。只读分析，不会修改任何记录。</div>'
      + '<button class="aix-btn pri block" onclick="aixGenerateReport(false)">✨ 生成 ' + esc(month) + ' 分析报告</button>'
      + '</div>';
    return html;
  }
  var rep = AIX.report;
  var meta = AIX.meta || {};
  var m = String(month).slice(5).replace(/^0/, '');
  html += '<div class="aix-meta-line">';
  html += '<span class="aix-pill pri">' + esc(m) + ' 月报告</span>';
  if (meta.providerName) html += '<span>' + esc(meta.providerName) + '</span>';
  if (meta.model) html += '<span>' + esc(meta.model) + '</span>';
  if (meta.generatedAt) html += '<span>' + esc(aixFmtTime(meta.generatedAt)) + '</span>';
  if (Array.isArray(meta.toolCalls) && meta.toolCalls.length) html += '<span>只读查询 ' + meta.toolCalls.length + ' 次</span>';
  var collapsed = aixIsReportCollapsed();
  html += '<button type="button" class="aix-collapse-btn" onclick="aixToggleReport()" aria-expanded="' + (collapsed ? 'false' : 'true') + '">'
    + (collapsed ? '展开 ▼' : '收起 ▲') + '</button>';
  html += '</div>';
  if (collapsed) {
    if (rep.summary) html += '<div class="aix-collapsed-summary">' + esc(rep.summary) + '</div>';
    return html;
  }
  if (Array.isArray(meta.toolCalls) && meta.toolCalls.length) {
    var toolsOpen = aixToolsOpen();
    html += '<div class="aix-tools">'
      + '<button type="button" class="aix-tools-toggle" onclick="aixToggleTools()" aria-expanded="' + (toolsOpen ? 'true' : 'false') + '">'
      + '🔧 工具调用详情（' + meta.toolCalls.length + ' 次）' + (toolsOpen ? ' ▲' : ' ▼') + '</button>';
    if (toolsOpen) html += '<div class="aix-tools-panel">' + aixToolCallsHtml(meta.toolCalls) + '</div>';
    html += '</div>';
  }
  if (AIX.stale) {
    html += '<div class="aix-warn">账本数据或模型配置在这份报告生成后有变化，建议重新生成以获得最新结论。</div>';
  }
  html += '<div class="aix-report">';
  if (rep.summary) {
    html += '<div class="aix-block"><div class="aix-block-title">📌 总体结论</div><div class="aix-block-text">' + esc(rep.summary) + '</div></div>';
  }
  if (Array.isArray(rep.highlights) && rep.highlights.length) {
    html += '<div class="aix-block"><div class="aix-block-title">✨ 亮点与异常</div>' + aixListHtml(rep.highlights) + '</div>';
  }
  if (Array.isArray(rep.categoryAnalysis) && rep.categoryAnalysis.length) {
    html += '<div class="aix-block"><div class="aix-block-title">📂 分类解读</div>';
    rep.categoryAnalysis.forEach(function (c) {
      var name = c && c.name ? esc(c.name) : '其他';
      var obs = c && c.observation ? esc(c.observation) : '';
      html += '<div class="aix-cat-row"><div class="aix-cat-name">' + name + '</div><div class="aix-cat-obs">' + obs + '</div></div>';
    });
    html += '</div>';
  }
  if (rep.budget) {
    html += '<div class="aix-block"><div class="aix-block-title">🎯 预算执行</div><div class="aix-block-text small">' + esc(rep.budget) + '</div></div>';
  }
  if (Array.isArray(rep.risks) && rep.risks.length) {
    html += '<div class="aix-block"><div class="aix-block-title">⚠️ 需要留意</div>' + aixListHtml(rep.risks, 'risk') + '</div>';
  }
  if (Array.isArray(rep.suggestions) && rep.suggestions.length) {
    html += '<div class="aix-block"><div class="aix-block-title">✅ 建议</div>' + aixListHtml(rep.suggestions, 'sugg') + '</div>';
  }
  html += '</div>';
  html += '<div class="aix-btn-row" style="margin-top:9px">'
    + '<button class="aix-btn sm block" onclick="aixGenerateReport(true)">🔄 重新生成</button>'
    + '<button class="aix-btn sm block" onclick="aixReloadReport()">↻ 刷新缓存</button>'
    + '</div>';
  return html;
}

function aixChatHtml(wb) {
  var month = AIX.month || aixBjNowMonth();
  var conv = aixConvo(month);
  var loading = aixChatLoading();
  var err = aixChatErr();
  var openMap = (wb && AIX.wbToolsOpen[month]) || {};
  var html = '<div class="aix-chat-wrap">';
  if (!AIX.convoLoaded[month]) {
    html += '<div class="aix-chat-title"><span>💬 针对 ' + esc(month) + ' 继续追问</span></div>';
    if (AIX.convoErrByMonth[month]) {
      html += '<div class="aix-err">读取历史对话失败：' + esc(AIX.convoErrByMonth[month]) + '</div>';
      html += '<div class="aix-btn-row"><button type="button" class="aix-btn sm" onclick="aixRetryLoadConvo()">重试读取</button></div>';
    } else {
      html += '<div class="aix-loading"><span class="aix-spin"></span>正在读取历史对话…</div>';
    }
    html += '</div>';
    return html;
  }
  html += '<div class="aix-chat-title"><span>💬 针对 ' + esc(month) + ' 继续追问</span>'
    + (conv.length ? '<button type="button" onclick="aixClearChat()">清空对话</button>' : '') + '</div>';
  if (!conv.length && !loading) {
    html += '<div class="aix-presets">' + AIX_DEFAULT_QUESTIONS.map(function (q) {
      return '<button type="button" class="aix-preset-chip" data-q="' + escAttr(q) + '" onclick="aixAskPreset(this.dataset.q)">' + esc(q) + '</button>';
    }).join('') + '</div>';
  }
  html += '<div class="aix-chat-list" id="aixChatList">';
  conv.forEach(function (m, idx) {
    var midxAttr = wb ? ' data-midx="' + idx + '"' : '';
    if (m.role === 'user') {
      html += '<div class="aix-msg user"' + midxAttr + '>' + esc(m.content) + '</div>';
    } else {
      var mm = m.meta || {};
      var metaBits = [];
      if (mm.model) metaBits.push(mm.model);
      var hasTools = Array.isArray(mm.toolCalls) && mm.toolCalls.length > 0;
      if (hasTools) metaBits.push('只读查询 ' + mm.toolCalls.length + ' 次');
      var msgTools = '';
      if (hasTools) {
        var detAttrs = wb
          ? ' data-midx="' + idx + '" ontoggle="aixWbToolToggle(this)"' + (openMap[idx] ? ' open' : '')
          : '';
        msgTools = '<details class="aix-msg-tools"' + detAttrs + '><summary>🔧 工具调用记录（' + mm.toolCalls.length + ' 次）</summary>'
          + aixToolCallsHtml(mm.toolCalls) + '</details>';
      }
      html += '<div class="aix-msg assistant"' + midxAttr + '>' + esc(m.content)
        + aixProposalsHtml(m)
        + (metaBits.length ? '<span class="aix-msg-meta">' + esc(metaBits.join(' · ')) + '</span>' : '')
        + msgTools
        + '</div>';
    }
  });
  if (loading) {
    html += '<div class="aix-msg assistant loading"><span class="aix-spin"></span><span>正在分析并查询账本，请稍候…</span></div>';
  }
  html += '</div>';
  if (err) html += '<div class="aix-err">' + esc(err) + '</div>';
  if (AIX.convoSaveErrByMonth[month]) {
    html += '<div class="aix-err">对话记录保存失败：' + esc(AIX.convoSaveErrByMonth[month])
      + ' <button type="button" class="aix-btn sm" onclick="aixRetrySaveConvo()">重试保存</button></div>';
  }
  if (!wb) {
    var disabled = loading ? ' disabled' : '';
    html += '<div class="aix-chat-input-row">'
      + '<textarea class="aix-textarea" id="aixChatInput" rows="1" maxlength="1000" placeholder="例如：记一笔午饭 25 元 / 评审最近一条采购需求 / 10 月牛肉面花了几次？" oninput="AIX.draft=this.value" onkeydown="aixChatKeydown(event)">' + esc(AIX.draft) + '</textarea>'
      + '<button class="aix-send-btn" onclick="aixSendChat()"' + disabled + '>' + (loading ? '…' : '发送') + '</button>'
      + '</div>';
    html += '<div class="aix-note" style="margin-top:5px">Enter 发送，Shift+Enter 换行 · 对话按月份保存到账号，重新打开或换设备登录后可继续查看</div>';
  }
  html += '</div>';
  return html;
}

function aixChatKeydown(e) {
  if (!e) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    aixSendChat();
  }
}

// ---------- 记账草稿卡片（模型只生成草稿，用户确认后才写入） ----------
function aixFindProposal(id) {
  var months = Object.keys(AIX.convos || {});
  for (var i = 0; i < months.length; i++) {
    var arr = AIX.convos[months[i]] || [];
    for (var j = 0; j < arr.length; j++) {
      var ps = arr[j] && arr[j].proposals;
      if (!Array.isArray(ps)) continue;
      for (var k = 0; k < ps.length; k++) {
        if (ps[k] && ps[k].id === id) return { month: months[i], message: arr[j], proposal: ps[k] };
      }
    }
  }
  return null;
}

function aixFmtDateTime(v) {
  var s = String(v || '').trim();
  return s ? s.replace('T', ' ').slice(0, 16) : '';
}

function aixProposalsHtml(m) {
  if (!m || !Array.isArray(m.proposals) || !m.proposals.length) return '';
  var html = '';
  m.proposals.forEach(function (p) {
    if (!p || typeof p !== 'object') return;
    if (p.action === 'create_project') { html += aixProjectProposalHtml(p); return; }
    var pl = p.payload || {};
    var st = p._status || 'pending';
    var badge = st === 'done' ? '<span class="aix-prop-status done">✅ 已记账</span>'
      : st === 'saving' ? '<span class="aix-prop-status">⏳ 记账中…</span>'
      : st === 'cancelled' ? '<span class="aix-prop-status muted">已取消</span>'
      : st === 'error' ? '<span class="aix-prop-status err">写入失败</span>'
      : '<span class="aix-prop-status warn">待确认</span>';
    html += '<div class="aix-prop" data-prop="' + escAttr(p.id || '') + '">'
      + '<div class="aix-prop-head"><span class="aix-prop-title">📝 记账草稿</span>' + badge + '</div>'
      + '<div class="aix-prop-grid">'
      + '<div><span>类型</span><b>' + esc(pl.type || '支出') + '</b></div>'
      + '<div><span>金额</span><b>' + esc('¥' + Number(pl.amount || 0).toFixed(2)) + '</b></div>'
      + '<div><span>日期时间</span><b>' + esc(aixFmtDateTime(pl.date) || '') + '</b></div>'
      + '<div><span>分类</span><b>' + esc(pl.category || '其他') + '</b></div>'
      + (pl.note ? '<div class="wide"><span>备注</span><b>' + esc(pl.note) + '</b></div>' : '')
      + (pl.projectId ? '<div class="wide"><span>关联项目</span><b>' + esc(pl.projectId) + '</b></div>' : '')
      + '</div>';
    if (st === 'pending') {
      html += '<div class="aix-prop-note">确认前不会写入账本；确认后将按上方字段记入你的账本。</div>'
        + '<div class="aix-prop-actions">'
        + '<button type="button" class="aix-btn pri sm" onclick="aixConfirmProposal(\'' + escAttr(p.id || '') + '\')">✅ 确认记账</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixCancelProposal(\'' + escAttr(p.id || '') + '\')">取消</button>'
        + '</div>';
    } else if (st === 'saving') {
      html += '<div class="aix-prop-note"><span class="aix-spin"></span> 正在写入账本，请稍候…</div>';
    } else if (st === 'done') {
      html += '<div class="aix-prop-note">已写入账本' + (p.savedId ? '（记录 ' + esc(p.savedId) + '）' : '') + '。</div>';
    } else if (st === 'cancelled') {
      html += '<div class="aix-prop-note">草稿已取消，未写入任何数据。</div>';
    } else if (st === 'error') {
      html += '<div class="aix-prop-error">' + esc(p.error || '写入失败，请重试') + '</div>';
      if (p._retryable !== false) {
        html += '<div class="aix-prop-actions">'
          + '<button type="button" class="aix-btn pri sm" onclick="aixRetryProposal(\'' + escAttr(p.id || '') + '\')">重试确认</button>'
          + '<button type="button" class="aix-btn sm" onclick="aixCancelProposal(\'' + escAttr(p.id || '') + '\')">放弃草稿</button>'
          + '</div>';
      }
    }
    html += '</div>';
  });
  return html;
}

function aixRetryProposal(id) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  hit.proposal._status = 'pending';
  hit.proposal.error = null;
  aixPersistConvo(hit.month);
  aixRender();
  aixConfirmProposal(id);
}

async function aixConfirmProposal(id) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  var p = hit.proposal;
  if (p._status === 'saving' || p._status === 'done') return;
  var pl = p.payload || {};
  if (!(Number(pl.amount) > 0)) { toast('草稿金额无效'); return; }
  p._status = 'saving';
  p.error = null;
  aixRender();
  try {
    var body = {
      amount: Number(pl.amount),
      type: pl.type || '支出',
      date: pl.date || '',
      category: pl.category || '其他',
      note: pl.note || '',
      projectId: pl.projectId || '',
      phaseIdx: (pl.phaseIdx === undefined ? null : pl.phaseIdx)
    };
    var res = typeof expenseApi === 'function' ? await expenseApi('POST', body) : { error: '记账接口不可用' };
    if (res && (res.error || res.ok === false)) {
      p._status = 'error';
      p.error = String(res.error || '写入失败，请稍后重试');
      p._retryable = true;
      aixPersistConvo(hit.month);
      aixRender();
      toast('记账失败：' + p.error);
      return;
    }
    p._status = 'done';
    p.savedId = (res && (res.id || (res.data && res.data.id))) || '';
    aixPersistConvo(hit.month);
    aixRender();
    toast('已记账，已写入账本');
    try {
      var fresh = await expenseApi('GET');
      if (Array.isArray(fresh)) {
        expenses = fresh;
        if (typeof setCachedData === 'function') setCachedData('expenses', fresh);
      }
    } catch (e) {}
    if (typeof render === 'function') {
      try { render(); } catch (e) {}
    }
    if (pl.projectId && typeof refreshProjectsAfterLinkedMoney === 'function') {
      try { await refreshProjectsAfterLinkedMoney(); } catch (e) {}
    }
    if (AIX.repMonth === (AIX.month || aixBjNowMonth())) {
      try { aixLoadReport(AIX.month || aixBjNowMonth()); } catch (e) {}
    }
  } catch (e) {
    if (p._status === 'done') return;
    p._status = 'error';
    p.error = (e && e.message) ? String(e.message) : '网络异常，写入失败';
    p._retryable = true;
    aixPersistConvo(hit.month);
    aixRender();
    toast('记账失败：' + p.error);
  }
}

function aixCancelProposal(id) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  if (hit.proposal._status === 'saving' || hit.proposal._status === 'done') return;
  hit.proposal._status = 'cancelled';
  aixPersistConvo(hit.month);
  aixRender();
}

// ---------- 项目立项草稿（create_project） ----------
function aixProjStepsTotal(pl) {
  var t = 0;
  (Array.isArray(pl && pl.steps) ? pl.steps : []).forEach(function (s) {
    var n = Number(s && s.budget);
    if (Number.isFinite(n) && n > 0) t += n;
  });
  return Math.round(t * 100) / 100;
}

function aixProjInput(pid, path, value, type) {
  return '<input class="aix-prop-input" type="' + escAttr(type || 'text') + '" value="' + escAttr(String(value == null ? '' : value)) + '" onchange="aixProjDraftField(\'' + escAttr(pid) + '\',\'' + escAttr(path) + '\',this.value)">';
}

function aixProjectProposalHtml(p) {
  var pl = p.payload || {};
  var st = p._status || 'pending';
  var editable = st === 'pending';
  var badge = st === 'done' ? '<span class="aix-prop-status done">✅ 已创建</span>'
    : st === 'saving' ? '<span class="aix-prop-status">⏳ 创建中…</span>'
    : st === 'cancelled' ? '<span class="aix-prop-status muted">已取消</span>'
    : st === 'error' ? '<span class="aix-prop-status err">创建失败</span>'
    : '<span class="aix-prop-status warn">待确认</span>';
  var steps = Array.isArray(pl.steps) ? pl.steps : [];
  var stepsTotal = aixProjStepsTotal(pl);
  var mismatch = pl.budget != null && stepsTotal > 0 && Math.abs(stepsTotal - Number(pl.budget)) > 0.005;
  var html = '<div class="aix-prop" data-prop="' + escAttr(p.id || '') + '">'
    + '<div class="aix-prop-head"><span class="aix-prop-title">🏗️ 项目立项草稿</span>' + badge + '</div>'
    + '<div class="aix-prop-grid">'
    + '<div class="wide"><span>项目名</span>' + (editable ? aixProjInput(p.id, 'name', pl.name || '', 'text') : '<b>' + esc(pl.name || '') + '</b>') + '</div>'
    + '<div><span>总预算</span>' + (editable ? aixProjInput(p.id, 'budget', pl.budget == null ? '' : pl.budget, 'number') : '<b>¥' + Number(pl.budget || 0).toFixed(2) + '</b>') + '</div>'
    + '<div><span>截止</span>' + (editable ? aixProjInput(p.id, 'dueDate', pl.dueDate || '', 'date') : '<b>' + esc(pl.dueDate || '未填') + '</b>') + '</div>'
    + (pl.description ? '<div class="wide"><span>描述</span><b>' + esc(pl.description) + '</b></div>' : '')
    + '</div>';
  if (steps.length) {
    html += '<div class="aix-proj-steps">';
    steps.forEach(function (s, i) {
      html += '<div class="aix-proj-step">'
        + '<span class="aix-proj-step-idx">第' + (i + 1) + '步</span>'
        + (editable ? aixProjInput(p.id, 'steps.' + i + '.name', s.name || '', 'text')
          : '<b>' + esc(s.name || ('第' + (i + 1) + '步')) + '</b>')
        + (editable ? aixProjInput(p.id, 'steps.' + i + '.budget', s.budget == null ? '' : s.budget, 'number')
          : '<b>' + (s.budget != null ? '¥' + Number(s.budget).toFixed(2) : '—') + '</b>')
        + '<span class="aix-proj-step-days">' + (s.plannedDays ? s.plannedDays + '天' : '') + '</span>'
        + '</div>';
    });
    html += '</div>'
      + '<div class="aix-prop-note">阶段合计 ¥' + stepsTotal.toFixed(2) + (mismatch ? ' ⚠️ 与总预算不一致，确认前请核对' : '') + '；创建后第一步=P0、最后一步=P5，中间依次占 P1~P4。</div>';
  }
  if (pl.basis) html += '<div class="aix-prop-note">💡 预算依据：' + esc(pl.basis) + '</div>';
  if (Array.isArray(pl.assumptions) && pl.assumptions.length) {
    html += '<div class="aix-proj-extra"><div class="aix-proj-extra-t">📌 假设与口径</div>'
      + pl.assumptions.map(function (x) { return '<div class="aix-proj-extra-i">' + esc(x) + '</div>'; }).join('')
      + '</div>';
  }
  if (Array.isArray(pl.considerations) && pl.considerations.length) {
    html += '<div class="aix-proj-extra"><div class="aix-proj-extra-t">🤔 AI 额外考虑的点</div>'
      + pl.considerations.map(function (x) { return '<div class="aix-proj-extra-i">' + esc(x) + '</div>'; }).join('')
      + '</div>';
  }
  if (p.review) {
    var v = String(p.review.verdict || '');
    var vcls = v === '支持' ? 'ok' : v === '不建议' ? 'bad' : v === '谨慎支持' ? 'warn' : 'muted';
    html += '<div class="aix-proj-review"><span class="aix-review-verdict ' + vcls + '"><span class="v">' + esc(v || '未评审') + '</span><span class="s">' + (p.review.score != null ? '评分 ' + esc(String(p.review.score)) + '/100' : '') + '</span></span>'
      + (p.review.summary ? '<div class="aix-proj-review-sum">' + esc(p.review.summary) + '</div>' : '')
      + (Array.isArray(p.review.blockers) && p.review.blockers.length ? '<div class="aix-prop-error">硬门槛：' + esc(p.review.blockers.join('；')) + '</div>' : '')
      + '</div>';
  }
  if (st === 'pending') {
    var blocked = p.review && p.review.verdict === '不建议' && !p._override;
    html += '<div class="aix-prop-note">确认后才会创建项目；可先在上方修改预算与阶段，建议先 AI 评审。</div>'
      + '<div class="aix-prop-actions">'
      + '<button type="button" class="aix-btn sm" onclick="aixReviewProject(\'' + escAttr(p.id || '') + '\')">🤖 AI 评审</button>'
      + (blocked
        ? '<button type="button" class="aix-btn danger sm" onclick="aixOverrideProject(\'' + escAttr(p.id || '') + '\')">⚠️ 评审不建议 · 人工覆盖后创建</button>'
        : '<button type="button" class="aix-btn pri sm" onclick="aixConfirmProject(\'' + escAttr(p.id || '') + '\')">✅ 确认立项</button>')
      + '<button type="button" class="aix-btn sm" onclick="aixCancelProposal(\'' + escAttr(p.id || '') + '\')">取消</button>'
      + '</div>';
  } else if (st === 'saving') {
    html += '<div class="aix-prop-note"><span class="aix-spin"></span> 正在创建项目，请稍候…</div>';
  } else if (st === 'done') {
    html += '<div class="aix-prop-note">项目已创建' + (p.savedId ? '（ID ' + esc(String(p.savedId)) + '）' : '') + '，可在项目页查看。</div>';
  } else if (st === 'cancelled') {
    html += '<div class="aix-prop-note">立项草稿已取消，未创建任何项目。</div>';
  } else if (st === 'error') {
    html += '<div class="aix-prop-error">' + esc(p.error || '创建失败，请重试') + '</div>';
    if (p._retryable !== false) {
      html += '<div class="aix-prop-actions">'
        + '<button type="button" class="aix-btn pri sm" onclick="aixRetryProject(\'' + escAttr(p.id || '') + '\')">重试创建</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixCancelProposal(\'' + escAttr(p.id || '') + '\')">放弃草稿</button>'
        + '</div>';
    }
  }
  html += '</div>';
  return html;
}

function aixProjDraftField(id, path, value) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  var st = hit.proposal._status || 'pending';
  if (st !== 'pending') return;
  var pl = hit.proposal.payload || (hit.proposal.payload = {});
  if (path === 'name') pl.name = String(value || '').trim().slice(0, 100);
  else if (path === 'budget') {
    var v = String(value == null ? '' : value).trim();
    pl.budget = v === '' ? null : Math.round(Number(v) * 100) / 100;
  } else if (path === 'dueDate') pl.dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(value == null ? '' : value).trim()) ? String(value).trim() : '';
  else if (path.indexOf('steps.') === 0) {
    var m = /^steps\.(\d+)\.(name|budget)$/.exec(path);
    var idx = m ? Number(m[1]) : -1;
    if (m && Array.isArray(pl.steps) && pl.steps[idx]) {
      if (m[2] === 'name') pl.steps[idx].name = String(value || '').trim().slice(0, 50);
      else {
        var v2 = String(value == null ? '' : value).trim();
        pl.steps[idx].budget = v2 === '' ? null : Math.round(Number(v2) * 100) / 100;
      }
    }
  }
  aixPersistConvo(hit.month);
  aixRender();
}

function aixReviewProject(id) {
  if (!aixIsAdmin()) { toast('AI 功能仅限管理员使用'); return; }
  var hit = aixFindProposal(id);
  if (!hit) return;
  var curSt = hit.proposal._status || 'pending';
  if (curSt !== 'pending') { toast('草稿已处理，无法评审'); return; }
  aixEnsureReviewOverlay();
  AIX.review = {
    kind: 'project', id: hit.proposal.id, title: (hit.proposal.payload && hit.proposal.payload.name) || '项目立项',
    loading: false, error: null, data: null, providerId: null,
    proposalId: id, draft: JSON.parse(JSON.stringify(hit.proposal.payload || {}))
  };
  var ov = document.getElementById('aixReviewOverlay');
  if (ov) ov.classList.add('active');
  aixRenderReview();
  aixLoadProviders(false).then(function () {
    if (!AIX.review) return;
    var prov = aixSelectedProvider();
    if (prov) {
      AIX.review.providerId = prov.id;
      if (!AIX.review.data && !AIX.review.loading) aixRunReview();
    } else {
      aixRenderReview();
    }
  });
}

function aixOverrideProject(id) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  var rv = hit.proposal.review || {};
  var msg = 'AI 评审结论为「' + (rv.verdict || '不建议') + '」' + (Array.isArray(rv.blockers) && rv.blockers.length ? '（' + rv.blockers[0] + '）' : '') + '。确认人工覆盖评审结论并允许创建该项目？';
  if (!confirm(msg)) return;
  hit.proposal._override = true;
  aixPersistConvo(hit.month);
  aixRender();
  toast('已人工覆盖评审结论，可确认立项');
}

async function aixConfirmProject(id) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  var p = hit.proposal;
  if (p._status === 'saving' || p._status === 'done') return;
  var pl = p.payload || {};
  if (!String(pl.name || '').trim()) { toast('项目名称不能为空'); return; }
  if (p.review && p.review.verdict === '不建议' && !p._override) {
    toast('AI 评审结论为「不建议」，请先查看评审意见或人工覆盖');
    return;
  }
  if (p.review && p.review.verdict === '信息不足' && !p._override) {
    if (!confirm('AI 评审认为信息不足，仍要创建该项目？')) return;
    p._override = true;
  }
  if (!p.review) {
    if (!confirm('尚未进行 AI 评审，建议先评审再创建。仍要直接创建吗？')) return;
  }
  p._status = 'saving';
  p.error = null;
  aixPersistConvo(hit.month);
  aixRender();
  try {
    var data = {
      name: String(pl.name || '').trim(),
      description: String(pl.description || ''),
      dueDate: pl.dueDate ? pl.dueDate : null,
      budget: pl.budget != null ? Number(pl.budget) : null,
      projectType: 'plan'
    };
    if (Array.isArray(pl.steps) && pl.steps.length) {
      data.steps = pl.steps
        .filter(function (s) { return s && String(s.name || '').trim(); })
        .map(function (s) {
          return {
            name: String(s.name).trim(),
            budget: s.budget != null ? Number(s.budget) : null,
            plannedDays: s.plannedDays != null ? Number(s.plannedDays) : null
          };
        });
    }
    if (typeof projectApi !== 'function') throw new Error('项目接口不可用');
    var r = await projectApi('POST', data);
    if (!r || !r.ok || !r.id) throw new Error((r && r.error) || '服务端未返回项目 ID');
    p._status = 'done';
    p.savedId = r.id;
    aixPersistConvo(hit.month);
    aixRender();
    toast('✅ 项目已创建');
    if (typeof loadProjects === 'function') {
      try { await loadProjects(); } catch (e) {}
    }
    if (typeof render === 'function') {
      try { render(); } catch (e) {}
    }
  } catch (e) {
    if (p._status === 'done') return;
    p._status = 'error';
    p.error = (e && e.message) ? String(e.message) : '网络异常，创建失败';
    p._retryable = true;
    aixPersistConvo(hit.month);
    aixRender();
    toast('立项失败：' + p.error);
  }
}

function aixRetryProject(id) {
  var hit = aixFindProposal(id);
  if (!hit) return;
  hit.proposal._status = 'pending';
  hit.proposal.error = null;
  aixPersistConvo(hit.month);
  aixRender();
  return aixConfirmProject(id);
}

// ---------- AI 评审（采购需求 / 特殊预算申请） ----------
function aixEnsureReviewOverlay() {
  if (document.getElementById('aixReviewOverlay')) return;
  var html = '<div class="modal-overlay" id="aixReviewOverlay" onclick="if(event.target===this)aixCloseReview()">'
    + '<div class="modal aix-review-modal" role="dialog" aria-modal="true" aria-label="AI 评审">'
    + '<div class="aix-set-head"><h2 id="aixReviewTitle">🤖 AI 评审</h2><button type="button" class="aix-set-close" onclick="aixCloseReview()" aria-label="关闭">✕</button></div>'
    + '<div id="aixReviewBox"></div></div></div>';
  var wrap = document.createElement('div');
  wrap.innerHTML = html;
  while (wrap.firstChild) document.body.appendChild(wrap.firstChild);
}

function openAiReview(kind, id, title) {
  if (!aixIsAdmin()) { toast('AI 功能仅限管理员使用'); return; }
  aixEnsureReviewOverlay();
  AIX.review = {
    kind: String(kind || ''), id: String(id || ''), title: String(title || ''),
    loading: false, error: null, data: null, providerId: null,
    precheck: false, proposal: null, actionLabel: '', resolve: null
  };
  var ov = document.getElementById('aixReviewOverlay');
  if (ov) ov.classList.add('active');
  aixRenderReview();
  aixLoadProviders(false).then(function () {
    if (!AIX.review) return;
    var prov = aixSelectedProvider();
    if (prov) {
      AIX.review.providerId = prov.id;
      if (!AIX.review.data && !AIX.review.loading) aixRunReview();
    } else {
      aixRenderReview();
    }
  });
}

// 提交前 AI 前置校验：返回 Promise<{proceed, data?, skipped?, cancelled?}>。
// 非管理员没有 AI 入口，直接放行；管理员可人工覆盖「不建议/信息不足」或跳过不可用的校验。
function aixPrecheckReview(kind, id, title, proposal, actionLabel) {
  if (!aixIsAdmin()) return Promise.resolve({ proceed: true, skipped: true, reason: 'non_admin' });
  aixEnsureReviewOverlay();
  return new Promise(function (resolve) {
    var st = {
      kind: String(kind || ''), id: String(id || ''), title: String(title || ''),
      loading: false, error: null, data: null, providerId: null,
      precheck: true, proposal: proposal || null, actionLabel: String(actionLabel || '继续'), resolve: resolve
    };
    AIX.review = st;
    var ov = document.getElementById('aixReviewOverlay');
    if (ov) ov.classList.add('active');
    aixRenderReview();
    aixLoadProviders(false).then(function () {
      if (AIX.review !== st) return;
      var prov = aixSelectedProvider();
      if (prov) {
        st.providerId = prov.id;
        if (!st.data && !st.loading) aixRunReview();
      } else {
        aixRenderReview();
      }
    });
  });
}

function aixPrecheckChoose(proceed) {
  var st = AIX.review;
  if (!st || !st.precheck) return;
  if (proceed) {
    var rev = st.data && st.data.review;
    var verdict = rev ? String(rev.verdict || '') : '';
    if (verdict === '不建议' || verdict === '信息不足') {
      var label = st.actionLabel || '继续';
      var msg = verdict === '不建议'
        ? 'AI 前置校验结论为「不建议」' + (rev && rev.blockers && rev.blockers.length ? '（' + rev.blockers[0] + '）' : '') + '。仍要人工覆盖并继续' + label + '？'
        : 'AI 前置校验认为信息不足，仍要跳过补充并继续' + label + '？';
      if (!confirm(msg)) return;
    }
  }
  var resolve = st.resolve;
  AIX.review = null;
  var ov = document.getElementById('aixReviewOverlay');
  if (ov) ov.classList.remove('active');
  if (typeof resolve === 'function') {
    resolve(proceed ? { proceed: true, data: st.data || null } : { proceed: false, cancelled: true });
  }
}

function aixCloseReview() {
  var st = AIX.review;
  if (st && st.precheck) { aixPrecheckChoose(false); return; }
  var ov = document.getElementById('aixReviewOverlay');
  if (ov) ov.classList.remove('active');
}

function aixReviewProviderChange(v) {
  if (!AIX.review) return;
  AIX.review.providerId = v;
  for (var i = 0; i < (AIX.providers || []).length; i++) {
    if (String(AIX.providers[i].id) === String(v)) {
      AIX.providerId = AIX.providers[i].id;
      try { localStorage.setItem(AIX_STORAGE_PROVIDER, String(AIX.providers[i].id)); } catch (e) {}
      break;
    }
  }
}

function aixRunReview() {
  var st = AIX.review;
  if (!st) return;
  if (!aixIsAdmin()) { st.error = 'AI 功能仅限管理员使用'; aixRenderReview(); return; }
  var prov = null;
  for (var i = 0; i < (AIX.providers || []).length; i++) {
    if (String(AIX.providers[i].id) === String(st.providerId)) { prov = AIX.providers[i]; break; }
  }
  if (!prov) prov = aixSelectedProvider();
  if (!prov) { st.error = '请先配置 AI 模型供应商'; aixRenderReview(); return; }
  st.providerId = prov.id;
  st.loading = true;
  st.error = null;
  st.data = null;
  aixRenderReview();
  var payload = {
    kind: st.kind,
    id: st.id,
    providerId: prov.id
  };
  if (st.proposal) payload.proposal = st.proposal;
  if (st.kind === 'project' && st.draft) payload.draft = st.draft;
  aixFetch('POST', '/review', payload, 80000).then(function (r) {
    if (AIX.review !== st) return;
    st.loading = false;
    if (!r.ok) {
      st.error = aixErrMsg(r);
      aixRenderReview();
      return;
    }
    st.data = r.data || null;
    // 立项评审：把结论写回草稿卡，供确认立项时阻断/提示
    if (st.kind === 'project' && st.proposalId) {
      var hit = aixFindProposal(st.proposalId);
      var hpSt = hit && hit.proposal ? (hit.proposal._status || 'pending') : null;
      if (hit && hit.proposal && hpSt === 'pending' && r.data && r.data.review) {
        var rev = r.data.review;
        hit.proposal.review = {
          verdict: rev.verdict || '信息不足',
          score: rev.score,
          summary: rev.summary || '',
          blockers: Array.isArray(rev.blockers) ? rev.blockers : []
        };
        hit.proposal._override = false;
        aixPersistConvo(hit.month);
        aixRender();
      }
    }
    aixRenderReview();
  }, function () {
    if (AIX.review !== st) return;
    st.loading = false;
    st.error = '网络异常，评审失败';
    aixRenderReview();
  });
}

function aixReviewList(title, cls, items) {
  if (!Array.isArray(items) || !items.length) return '';
  return '<div class="aix-review-block"><div class="aix-review-block-title">' + esc(title) + '</div><ul class="aix-list ' + esc(cls || '') + '">'
    + items.map(function (x) { return '<li>' + esc(String(x)) + '</li>'; }).join('') + '</ul></div>';
}

function aixRenderReview() {
  var box = document.getElementById('aixReviewBox');
  var st = AIX.review;
  if (!box || !st) return;
  var isPre = !!st.precheck;
  var head = document.getElementById('aixReviewTitle');
  if (head) head.textContent = isPre ? '🤖 AI 前置校验' : '🤖 AI 评审';
  var kindLabel = st.kind === 'need' ? '采购需求' : st.kind === 'project' ? '项目立项方案' : '特殊预算申请';
  var actionLabel = st.actionLabel || '继续';
  var h = '<div class="aix-review-sub">' + esc(kindLabel) + (st.title ? ' · ' + esc(st.title) : '') + (isPre ? ' · 提交前校验（只读）' : ' · 只读分析') + '</div>';
  var provs = AIX.providers || [];
  if (provs.length) {
    h += '<div class="aix-provider-row"><label for="aixReviewProvider">模型</label><select class="aix-select" id="aixReviewProvider" onchange="aixReviewProviderChange(this.value)">';
    provs.forEach(function (p) {
      h += '<option value="' + escAttr(p.id) + '"' + (String(p.id) === String(st.providerId) ? ' selected' : '') + '>' + esc(p.name) + ' · ' + esc(p.model) + '</option>';
    });
    h += '</select></div>';
  } else if (!AIX.providersLoading) {
    if (AIX.providersErr) {
      h += '<div class="aix-err">加载模型配置失败：' + esc(AIX.providersErr) + '</div>';
    } else {
      h += '<div class="aix-warn">还没有配置 AI 模型供应商，请先在 AI 助手设置里添加。</div>'
        + '<div class="aix-btn-row" style="margin-bottom:9px"><button type="button" class="aix-btn pri sm" onclick="aixCloseReview();openAiSettings()">⚙ 配置模型供应商</button></div>';
    }
    if (isPre) {
      h += '<div class="aix-btn-row" style="margin-bottom:9px">'
        + '<button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(true)">跳过校验并' + esc(actionLabel) + '</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(false)">取消</button></div>';
    }
  }
  if (st.loading) {
    h += '<div class="aix-loading"><span class="aix-spin"></span>' + (isPre ? 'AI 正在进行前置校验，请稍候…' : 'AI 正在读取数据并按规则评审，请稍候…') + '</div>';
    if (isPre) {
      h += '<div class="aix-btn-row"><button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(false)">取消</button></div>';
    }
  } else if (st.error) {
    h += '<div class="aix-err">' + esc(st.error) + '</div>'
      + '<div class="aix-btn-row"><button type="button" class="aix-btn pri sm" onclick="aixRunReview()">重试评审</button>'
      + (isPre ? '<button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(true)">跳过校验并' + esc(actionLabel) + '</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(false)">取消</button>' : '')
      + '</div>';
  } else if (st.data) {
    var d = st.data || {};
    var rev = d.review || {};
    var subj = d.subject || {};
    if (subj.title) h += '<div class="aix-review-subject">评审对象：<b>' + esc(subj.title) + '</b></div>';
    var verdict = String(rev.verdict || '信息不足');
    var vcls = verdict === '支持' ? 'ok' : verdict === '不建议' ? 'bad' : verdict === '谨慎支持' ? 'warn' : 'muted';
    h += '<div class="aix-review-verdict ' + vcls + '"><span class="v">' + esc(verdict) + '</span><span class="s">建议评分 ' + esc(String(rev.score == null ? '—' : rev.score)) + '/100</span></div>';
    h += '<div class="aix-review-summary">' + esc(rev.summary || '') + '</div>';
    h += aixReviewList('硬门槛命中', 'risk', rev.blockers);
    h += aixReviewList('关键依据', '', rev.reasons);
    h += aixReviewList('风险与疑点', 'risk', rev.risks);
    h += aixReviewList('可执行建议', 'sugg', rev.suggestions);
    h += aixReviewList('待确认问题', 'risk', rev.questions);
    var mm = d.meta || {};
    var bits = [];
    if (mm.model) bits.push(mm.model);
    if (rev.rubricVersion || mm.rubricVersion) bits.push('标准 ' + (rev.rubricVersion || mm.rubricVersion));
    if (Array.isArray(mm.toolCalls) && mm.toolCalls.length) bits.push('只读查询 ' + mm.toolCalls.length + ' 次');
    h += '<div class="aix-note" style="margin-top:8px">'
      + (isPre ? 'AI 前置校验仅为辅助，不会自动批准、记账或修改任何数据；最终由你人工确认。'
        : '评审仅为 AI 辅助建议，不会自动批准、记账或修改任何数据；请以实际数据与流程规则为准。')
      + '</div>';
    if (bits.length) h += '<div class="aix-msg-meta">' + esc(bits.join(' · ')) + '</div>';
    if (Array.isArray(mm.toolCalls) && mm.toolCalls.length) {
      h += '<details class="aix-msg-tools"><summary>查看只读查询详情（' + mm.toolCalls.length + ' 次）</summary>' + aixToolCallsHtml(mm.toolCalls) + '</details>';
    }
    if (isPre) {
      var risky = verdict === '不建议' || verdict === '信息不足';
      h += '<div class="aix-btn-row" style="margin-top:10px">'
        + '<button type="button" class="aix-btn ' + (risky ? 'danger' : 'pri') + ' sm" onclick="aixPrecheckChoose(true)">' + (risky ? '仍要' : '确认') + esc(actionLabel) + '</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(false)">取消</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixRunReview()">🔄 重新评审</button>'
        + '</div>';
    } else {
      h += '<div class="aix-btn-row" style="margin-top:10px"><button type="button" class="aix-btn sm" onclick="aixRunReview()">🔄 重新评审</button>'
        + '<button type="button" class="aix-btn sm" onclick="aixCloseReview()">关闭</button></div>';
    }
  } else {
    h += '<div class="aix-note">准备中…</div>';
    if (isPre) {
      h += '<div class="aix-btn-row"><button type="button" class="aix-btn sm" onclick="aixPrecheckChoose(false)">取消</button></div>';
    }
  }
  box.innerHTML = h;
}

window.aixConfirmProposal = aixConfirmProposal;
window.aixCancelProposal = aixCancelProposal;
window.aixRetryProposal = aixRetryProposal;
window.aixProjectProposalHtml = aixProjectProposalHtml;
window.aixProjDraftField = aixProjDraftField;
window.aixReviewProject = aixReviewProject;
window.aixOverrideProject = aixOverrideProject;
window.aixConfirmProject = aixConfirmProject;
window.aixRetryProject = aixRetryProject;
window.openAiReview = openAiReview;
window.aixPrecheckReview = aixPrecheckReview;
window.aixPrecheckChoose = aixPrecheckChoose;
window.aixCloseReview = aixCloseReview;
window.aixRunReview = aixRunReview;
window.aixReviewProviderChange = aixReviewProviderChange;

function aixReloadAll() {
  AIX.providers = null;
  AIX.providersErr = null;
  var month = AIX.month || getViewMonth();
  aixLoadProviders(true).then(function () {
    aixRender();
    if (AIX.set) {
      AIX.set.loading = false;
      if (!AIX.providers) AIX.set.error = AIX.providersErr || '加载失败';
      aixRenderSet();
    }
  });
  aixLoadReport(month);
}

function aixReloadReport() {
  var month = AIX.month || aixBjNowMonth();
  AIX.seq++;
  AIX.repMonth = null;
  aixLoadReport(month);
  aixLoadProviders(true).then(aixRender);
}

// 统计页 AI 摘要入口卡（v3.4.19）：完整对话/报告/草稿/工具记录在独立工作台页，这里只留摘要与入口
function aixSectionHtml() {
  var month = AIX.month || aixBjNowMonth();
  var html = '<article class="aix-card aix-card-compact" id="aixCard">';
  html += '<div class="aix-head"><div class="aix-title">🤖 AI 助手'
    + '<span class="aix-sub">' + esc(month) + ' · 月度报告 · 对话历史 · 记账/立项草稿</span></div>'
    + '<button type="button" class="aix-linkbtn" onclick="openAiSettings()">⚙ 模型设置</button></div>';

  if (AIX.providersLoading && !AIX.providers) {
    html += '<div class="aix-loading"><span class="aix-spin"></span>正在读取模型配置…</div>';
  } else if (AIX.providersErr && !AIX.providers) {
    html += '<div class="aix-err">加载模型配置失败：' + esc(AIX.providersErr) + '</div>';
    html += '<div class="aix-btn-row"><button class="aix-btn sm" onclick="aixReloadAll()">重试</button></div>';
  } else if (!AIX.providers || !AIX.providers.length) {
    html += '<div class="aix-cta"><div class="aix-cta-title">还没有配置 AI 模型供应商</div>'
      + '<div class="aix-cta-sub">支持小米 MiMo、DeepSeek、通义千问、Kimi、OpenAI 及任意 OpenAI 兼容接口；API Key 加密保存在服务端，不会回显。</div>'
      + '<button class="aix-btn pri" onclick="openAiSettings()">＋ 配置模型供应商</button></div>';
  } else {
    var prov = aixSelectedProvider();
    var conv = aixConvo(month);
    var pend = aixMonthDrafts(month).filter(function (d) { return aixDraftStatus(d.p).cls === 'pending'; }).length;
    var hasRep = !!(AIX.report && AIX.repMonth === month);
    html += '<div class="aix-compact-stats">';
    if (prov) html += '<span class="aix-pill">' + esc(prov.name + ' · ' + prov.model) + '</span>';
    html += '<span class="aix-pill' + (hasRep ? ' pri' : '') + '">' + (hasRep ? '📊 报告已生成' : '📊 报告未生成') + '</span>';
    html += '<span class="aix-pill">💬 对话 ' + conv.length + ' 条</span>';
    if (pend) html += '<span class="aix-pill warn">📝 待确认草稿 ' + pend + '</span>';
    html += '</div>';
    if (hasRep && AIX.report.summary) html += '<div class="aix-compact-summary">' + esc(AIX.report.summary) + '</div>';
    html += '<button class="aix-btn pri block" onclick="openAiWorkbench()">🚀 打开 AI 助手工作台</button>';
    html += '<div class="aix-note" style="margin-top:7px">完整对话、月度报告、工具调用记录与草稿管理在独立工作台页；历史按月份保存到账号，换设备可续聊。</div>';
  }
  html += '</article>';
  return html;
}

// ---------- AI 助手工作台（独立全屏页，v3.4.19） ----------
// 与统计页共用 AIX 状态与 /api/ai/* 接口；历史对话与工具调用记录按月持久化在账号（ai_conversations）。
// 布局：桌面左右分栏（左侧会话概览/草稿/工具调用记录，右侧报告+对话），手机单列+抽屉侧栏；输入框固定底部。

function aixDraftStatus(p) {
  var s = p && p._status;
  var isProj = p && p.action === 'create_project';
  if (s === 'done') return { label: isProj ? '已立项' : '已记账', cls: 'done' };
  if (s === 'saving') return { label: '写入中', cls: 'saving' };
  if (s === 'cancelled') return { label: '已取消', cls: 'cancelled' };
  if (s === 'error') return { label: '写入失败', cls: 'error' };
  return { label: '待确认', cls: 'pending' };
}

function aixMonthDrafts(month) {
  var conv = aixConvo(month);
  var out = [];
  conv.forEach(function (m, idx) {
    if (m.role !== 'assistant' || !Array.isArray(m.proposals)) return;
    m.proposals.forEach(function (p) {
      if (p && typeof p === 'object' && p.id) out.push({ p: p, msgIdx: idx });
    });
  });
  return out;
}

function aixEnsureWorkbench() {
  if (document.getElementById('aixWorkbench')) return;
  var html = '<div class="aix-wb-overlay" id="aixWorkbench" style="display:none" role="dialog" aria-modal="true" aria-label="AI 助手工作台">'
    + '<div class="aix-wb">'
    + '<div class="aix-wb-top">'
    + '<button type="button" class="aix-wb-back" onclick="closeAiWorkbench()" aria-label="返回">←</button>'
    + '<div class="aix-wb-title">🤖 AI 助手工作台<span class="aix-wb-title-sub" id="aixWbTitleSub"></span></div>'
    + '<div class="aix-wb-top-actions">'
    + '<button type="button" class="aix-wb-iconbtn aix-wb-side-toggle" onclick="aixWbToggleSide()" title="会话概览与工具记录" aria-label="会话概览与工具记录">☰</button>'
    + '<button type="button" class="aix-wb-iconbtn" onclick="openAiSettings()" title="模型设置" aria-label="模型设置">⚙</button>'
    + '</div></div>'
    + '<div class="aix-wb-controls" id="aixWbControls"></div>'
    + '<div class="aix-wb-body">'
    + '<aside class="aix-wb-side" id="aixWbSide"></aside>'
    + '<div class="aix-wb-main" id="aixWbMain"></div>'
    + '</div>'
    + '<div class="aix-wb-input-wrap"><div class="aix-wb-input" id="aixWbInputRow"></div>'
    + '<div class="aix-wb-input-note">Enter 发送，Shift+Enter 换行 · 对话与工具调用记录按月份保存到账号</div></div>'
    + '</div></div>';
  var wrap = document.createElement('div');
  wrap.innerHTML = html;
  while (wrap.firstChild) document.body.appendChild(wrap.firstChild);
}

function openAiWorkbench() {
  if (!aixIsAdmin()) { toast('AI 功能仅限管理员使用'); return; }
  aixEnsureWorkbench();
  var month = AIX.month || (typeof getViewMonth === 'function' ? getViewMonth() : aixBjNowMonth());
  AIX.month = month;
  AIX.wbOpen = true;
  AIX.wbLastMsgCount = 0;
  var ov = document.getElementById('aixWorkbench');
  ov.style.display = 'flex';
  document.body.style.overflow = 'hidden';
  if (!AIX.providersLoading) aixLoadProviders(false).then(function () { aixRender(); });
  aixLoadConvo(month);
  if (AIX.repMonth !== month) aixLoadReport(month);
  aixRender();
  if (window.innerWidth >= 900) {
    var inp = document.getElementById('aixWbInput');
    if (inp) { try { inp.focus(); } catch (e) {} }
  }
}

function closeAiWorkbench() {
  AIX.wbOpen = false;
  AIX.wbSideOpen = false;
  var ov = document.getElementById('aixWorkbench');
  if (ov) { ov.style.display = 'none'; ov.classList.remove('side-open'); }
  document.body.style.overflow = '';
  aixRender();
}

function aixWbToggleSide() {
  AIX.wbSideOpen = !AIX.wbSideOpen;
  var ov = document.getElementById('aixWorkbench');
  if (ov) ov.classList.toggle('side-open', AIX.wbSideOpen);
}

function aixWbShiftMonth(delta) {
  var cur = (AIX.month || aixBjNowMonth()).split('-').map(Number);
  var y = cur[0], m = cur[1] + delta;
  if (m < 1) { m = 12; y--; }
  if (m > 12) { m = 1; y++; }
  var next = y + '-' + String(m).padStart(2, '0');
  if (next > aixBjNowMonth()) { toast('不能查看未来月份'); return; }
  if (typeof monthInDataRange === 'function' && !monthInDataRange(next)) {
    if (typeof dataStartToast === 'function') dataStartToast(); else toast('该月份早于数据起点');
    return;
  }
  AIX.month = next;
  aixLoadConvo(next);
  if (AIX.repMonth !== next) aixLoadReport(next);
  aixRender();
}

function aixWbToolToggle(el) {
  if (!el) return;
  var month = AIX.month || aixBjNowMonth();
  var idx = el.getAttribute('data-midx');
  if (idx === null) return;
  if (!AIX.wbToolsOpen[month]) AIX.wbToolsOpen[month] = {};
  if (el.open) AIX.wbToolsOpen[month][idx] = true;
  else delete AIX.wbToolsOpen[month][idx];
}

function aixWbJumpMsg(idx) {
  var main = document.getElementById('aixWbMain');
  if (!main) return;
  var el = main.querySelector('.aix-msg[data-midx="' + idx + '"]');
  if (!el) return;
  if (window.innerWidth < 900 && AIX.wbSideOpen) aixWbToggleSide();
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  setTimeout(function () { el.classList.remove('flash'); }, 1200);
}

function aixWbControlsHtml() {
  var month = AIX.month || aixBjNowMonth();
  var label = typeof monthLabel === 'function' ? monthLabel(month) : month;
  var html = '<div class="aix-wb-monthnav">'
    + '<button type="button" class="aix-wb-mbtn" onclick="aixWbShiftMonth(-1)" aria-label="上一月">‹</button>'
    + '<span class="aix-wb-mlabel">' + esc(label) + '</span>'
    + '<button type="button" class="aix-wb-mbtn" onclick="aixWbShiftMonth(1)" aria-label="下一月">›</button>'
    + '</div>';
  if (AIX.providers && AIX.providers.length) {
    var prov = aixSelectedProvider();
    html += '<select class="aix-select aix-wb-prov" onchange="aixSelectProvider(this.value)" aria-label="模型供应商">';
    AIX.providers.forEach(function (p) {
      html += '<option value="' + escAttr(p.id) + '"' + (prov && String(p.id) === String(prov.id) ? ' selected' : '') + '>'
        + esc(p.name) + ' · ' + esc(p.model) + (p.isDefault ? '（默认）' : '') + '</option>';
    });
    html += '</select>';
    if (prov) html += '<span class="aix-wb-prov-meta">' + (prov.supportsTools ? '支持工具查询' : '无工具快照模式') + '</span>';
  } else if (!AIX.providersLoading) {
    html += '<button type="button" class="aix-btn sm" onclick="openAiSettings()">＋ 配置模型供应商</button>';
  }
  return html;
}

function aixWbSideHtml() {
  var month = AIX.month || aixBjNowMonth();
  var conv = aixConvo(month);
  var drafts = aixMonthDrafts(month);
  var pend = drafts.filter(function (d) { return aixDraftStatus(d.p).cls === 'pending'; }).length;
  var toolGroups = [];
  var toolTotal = 0;
  conv.forEach(function (m, idx) {
    if (m.role !== 'assistant' || !m.meta || !Array.isArray(m.meta.toolCalls) || !m.meta.toolCalls.length) return;
    toolGroups.push({ idx: idx, at: m.at, tcs: m.meta.toolCalls });
    toolTotal += m.meta.toolCalls.length;
  });
  var hasRep = !!(AIX.report && AIX.repMonth === month);
  var html = '<div class="aix-wb-side-sec"><div class="aix-wb-side-t">📋 会话概览</div>'
    + '<div class="aix-wb-kv"><span>对话消息</span><b>' + conv.length + ' 条</b></div>'
    + '<div class="aix-wb-kv"><span>待确认草稿</span><b>' + pend + ' 个</b></div>'
    + '<div class="aix-wb-kv"><span>月度报告</span><b>' + (hasRep ? '已生成' : '未生成') + '</b></div>'
    + '<div class="aix-wb-kv"><span>本月工具调用</span><b>' + toolTotal + ' 次</b></div>'
    + '<div class="aix-btn-row" style="margin-top:8px">'
    + '<button type="button" class="aix-btn sm block" onclick="aixGenerateReport(true)">🔄 重新生成报告</button>'
    + '<button type="button" class="aix-btn sm block" onclick="aixClearChat()">🗑 清空本月对话</button>'
    + '</div></div>';
  if (drafts.length) {
    html += '<div class="aix-wb-side-sec"><div class="aix-wb-side-t">📝 记账 / 立项草稿</div>';
    drafts.slice(-10).reverse().forEach(function (d) {
      var st = aixDraftStatus(d.p);
      html += '<div class="aix-wb-draft" role="button" tabindex="0" onclick="aixWbJumpMsg(' + d.msgIdx + ')" onkeydown="if(event.key===\'Enter\')aixWbJumpMsg(' + d.msgIdx + ')">'
        + '<span class="aix-wb-draft-sum">' + esc(d.p.summary || '草稿') + '</span>'
        + '<span class="aix-wb-draft-st ' + st.cls + '">' + st.label + '</span></div>';
    });
    html += '</div>';
  }
  html += '<div class="aix-wb-side-sec"><div class="aix-wb-side-t">🔧 工具调用记录</div>';
  if (!toolGroups.length) {
    html += '<div class="aix-note">本月还没有工具调用。AI 回答问题时会通过只读命令查询账本，每次调用的命令与返回都随对话保存。</div>';
  } else {
    toolGroups.slice(-8).reverse().forEach(function (g) {
      html += '<div class="aix-wb-toolgroup"><div class="aix-wb-toolgroup-t">' + esc(aixFmtTime(g.at)) + ' · ' + g.tcs.length + ' 次查询'
        + ' <button type="button" class="aix-linkbtn" onclick="aixWbJumpMsg(' + g.idx + ')">定位对话</button></div>'
        + aixToolCallsHtml(g.tcs) + '</div>';
    });
    if (toolGroups.length > 8) html += '<div class="aix-note">仅显示最近 8 组，完整记录在对话消息内可展开。</div>';
  }
  html += '</div>';
  return html;
}

function aixWbMainHtml() {
  var html = '<div class="aix-wb-report">' + aixReportHtml() + '</div>';
  if (AIX.providers && AIX.providers.length) {
    html += aixChatHtml(true);
  } else if (!AIX.providersLoading && !AIX.providersErr) {
    html += '<div class="aix-cta"><div class="aix-cta-title">还没有配置 AI 模型供应商</div>'
      + '<div class="aix-cta-sub">配置后即可生成月度报告、追问分析、帮记账与帮立项。</div>'
      + '<button type="button" class="aix-btn pri" onclick="openAiSettings()">＋ 配置模型供应商</button></div>';
  }
  html += '<div class="aix-foot">口径与页面一致：总支出 = 直购 + 分期月供 + 一般记账 + 特批净现金。模型本身不写库：帮记账/帮立项只生成待确认草稿，点击确认后才写入并留日志；评审只是辅助建议，不会自动审批。</div>';
  return html;
}

function aixWbInputHtml() {
  var loading = aixChatLoading();
  var noProv = !AIX.providers || !AIX.providers.length;
  var disabled = (loading || noProv) ? ' disabled' : '';
  return '<textarea class="aix-textarea" id="aixWbInput" rows="1" maxlength="1000" placeholder="例如：记一笔午饭 25 元 / 帮我立项元旦出行 / 评审最近一条采购需求" oninput="AIX.draft=this.value" onkeydown="aixChatKeydown(event)"' + (noProv ? ' disabled' : '') + '>' + esc(AIX.draft) + '</textarea>'
    + '<button type="button" class="aix-send-btn" onclick="aixSendChat()"' + disabled + '>' + (loading ? '…' : '发送') + '</button>';
}

function aixWbRender() {
  var ov = document.getElementById('aixWorkbench');
  if (!ov) return;
  var month = AIX.month || aixBjNowMonth();
  var main = document.getElementById('aixWbMain');
  var prevScroll = main ? main.scrollTop : 0;
  var conv = aixConvo(month);
  var stick = AIX.chatLoadingMonth === month || conv.length > (AIX.wbLastMsgCount || 0);
  var active = document.activeElement;
  var wasTyping = !!(active && active.id === 'aixWbInput');
  var selStart = wasTyping ? active.selectionStart : 0;
  var sub = document.getElementById('aixWbTitleSub');
  if (sub) sub.textContent = month;
  var ctl = document.getElementById('aixWbControls');
  if (ctl) ctl.innerHTML = aixWbControlsHtml();
  var side = document.getElementById('aixWbSide');
  if (side) side.innerHTML = aixWbSideHtml();
  if (main) main.innerHTML = aixWbMainHtml();
  var inputRow = document.getElementById('aixWbInputRow');
  if (inputRow) inputRow.innerHTML = aixWbInputHtml();
  AIX.wbLastMsgCount = conv.length;
  if (main) main.scrollTop = stick ? main.scrollHeight : prevScroll;
  if (wasTyping) {
    var ni = document.getElementById('aixWbInput');
    if (ni) { try { ni.focus(); ni.setSelectionRange(selStart, selStart); } catch (e) {} }
  }
  ov.classList.toggle('side-open', !!AIX.wbSideOpen);
}

// Esc 关闭工作台（模型设置/评审弹窗打开时不拦截）
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape' || !AIX.wbOpen) return;
  var set = document.getElementById('aixSetOverlay');
  var rev = document.getElementById('aixReviewOverlay');
  if ((set && set.classList.contains('active')) || (rev && rev.classList.contains('active'))) return;
  var settings = document.getElementById('settingsOverlay');
  if (settings && typeof getComputedStyle === 'function' && getComputedStyle(settings).display !== 'none') return;
  closeAiWorkbench();
});

// ---------- 供应商设置弹窗 ----------
function aixEnsureSetOverlay() {
  if (document.getElementById('aixSetOverlay')) return;
  var html = '<div class="modal-overlay" id="aixSetOverlay" onclick="if(event.target===this)aixCloseSettings()">'
    + '<div class="modal aix-set-modal" role="dialog" aria-modal="true" aria-label="AI 模型供应商">'
    + '<div class="aix-set-head"><h2>🤖 AI 模型供应商</h2><button type="button" class="aix-set-close" onclick="aixCloseSettings()" aria-label="关闭">✕</button></div>'
    + '<div id="aixSetBody"></div></div></div>';
  var wrap = document.createElement('div');
  wrap.innerHTML = html;
  while (wrap.firstChild) document.body.appendChild(wrap.firstChild);
}

function openAiSettings() {
  if (!aixIsAdmin()) { toast('AI 功能仅限管理员使用'); return; }
  aixEnsureSetOverlay();
  AIX.set = {
    loading: true, error: null,
    editing: null, form: null, formErr: null,
    saving: false, busyId: null, testMsg: null,
    delId: null, delBusy: false
  };
  var ov = document.getElementById('aixSetOverlay');
  if (ov) ov.classList.add('active');
  aixRenderSet();
  aixLoadProviders(true).then(function (ok) {
    if (!AIX.set) return;
    AIX.set.loading = false;
    if (!ok) AIX.set.error = AIX.providersErr || '加载失败';
    aixRenderSet();
    aixRender();
  });
}

function aixCloseSettings() {
  var ov = document.getElementById('aixSetOverlay');
  if (ov) ov.classList.remove('active');
  AIX.set = null;
  aixRender();
}

function aixPresetByKey(key) {
  for (var i = 0; i < (AIX.presets || []).length; i++) {
    if (AIX.presets[i].key === key) return AIX.presets[i];
  }
  return null;
}

function aixStartAdd() {
  if (!AIX.set) return;
  var firstPreset = (AIX.presets && AIX.presets.length) ? AIX.presets[0] : { key: 'mimo', baseUrl: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-flash' };
  var isFirst = !AIX.providers || !AIX.providers.length;
  AIX.set.editing = null;
  AIX.set.formErr = null;
  AIX.set.testMsg = null;
  AIX.set.delId = null;
  AIX.set.form = {
    preset: firstPreset.key,
    name: '',
    baseUrl: firstPreset.baseUrl || '',
    model: firstPreset.model || '',
    apiKey: '',
    supportsTools: true,
    isDefault: isFirst
  };
  aixRenderSet();
}

function aixStartEdit(id) {
  if (!AIX.set) return;
  var p = null;
  for (var i = 0; i < (AIX.providers || []).length; i++) {
    if (String(AIX.providers[i].id) === String(id)) { p = AIX.providers[i]; break; }
  }
  if (!p) return;
  AIX.set.editing = p.id;
  AIX.set.formErr = null;
  AIX.set.testMsg = null;
  AIX.set.delId = null;
  AIX.set.form = {
    preset: p.preset || 'custom',
    name: p.name || '',
    baseUrl: p.baseUrl || '',
    model: p.model || '',
    apiKey: '',
    supportsTools: p.supportsTools !== false,
    isDefault: !!p.isDefault,
    keyHint: p.keyHint || ''
  };
  aixRenderSet();
}

function aixCancelForm() {
  if (!AIX.set) return;
  AIX.set.editing = null;
  AIX.set.form = null;
  AIX.set.formErr = null;
  aixRenderSet();
}

function aixSetForm(field, value) {
  if (!AIX.set || !AIX.set.form) return;
  AIX.set.form[field] = value;
}

function aixPresetChange(key) {
  if (!AIX.set || !AIX.set.form) return;
  AIX.set.form.preset = key;
  var p = aixPresetByKey(key);
  if (p && key !== 'custom') {
    AIX.set.form.baseUrl = p.baseUrl || '';
    AIX.set.form.model = p.model || '';
  }
  aixRenderSet();
}

async function aixSaveProviderForm() {
  if (!AIX.set || !AIX.set.form || AIX.set.saving) return;
  var f = AIX.set.form;
  var editingId = AIX.set.editing;
  var name = String(f.name || '').trim();
  var baseUrl = String(f.baseUrl || '').trim();
  var model = String(f.model || '').trim();
  var apiKey = String(f.apiKey || '').trim();
  if (!name) { AIX.set.formErr = '请填写供应商名称'; aixRenderSet(); return; }
  if (!baseUrl) { AIX.set.formErr = '请填写 Base URL'; aixRenderSet(); return; }
  if (!model) { AIX.set.formErr = '请填写模型名称'; aixRenderSet(); return; }
  if (!editingId && !apiKey) { AIX.set.formErr = '首次添加需要填写 API Key'; aixRenderSet(); return; }
  var body = {
    name: name,
    preset: f.preset || 'custom',
    baseUrl: baseUrl,
    model: model,
    supportsTools: !!f.supportsTools,
    isDefault: !!f.isDefault
  };
  if (apiKey) body.apiKey = apiKey;
  AIX.set.saving = true;
  AIX.set.formErr = null;
  aixRenderSet();
  var r = editingId
    ? await aixFetch('PUT', '/providers/' + encodeURIComponent(editingId), body, 20000)
    : await aixFetch('POST', '/providers', body, 20000);
  if (!AIX.set) return;
  AIX.set.saving = false;
  if (!r.ok) {
    AIX.set.formErr = aixErrMsg(r);
    aixRenderSet();
    return;
  }
  if (typeof toast === 'function') toast('已保存模型供应商');
  AIX.set.editing = null;
  AIX.set.form = null;
  AIX.set.formErr = null;
  await aixLoadProviders(true);
  if (!AIX.set) return;
  aixRenderSet();
  // 新配置可能改变默认供应商/报告指纹：刷新现有报告的 stale 状态
  var month = AIX.month || aixBjNowMonth();
  AIX.seq++;
  AIX.repMonth = null;
  aixLoadReport(month);
}

async function aixSetDefault(id) {
  if (!AIX.set || AIX.set.busyId) return;
  AIX.set.busyId = id;
  aixRenderSet();
  var r = await aixFetch('PUT', '/providers/' + encodeURIComponent(id), { isDefault: true }, 20000);
  if (!AIX.set) return;
  AIX.set.busyId = null;
  if (!r.ok) {
    AIX.set.error = aixErrMsg(r);
    aixRenderSet();
    return;
  }
  if (typeof toast === 'function') toast('已设为默认供应商');
  await aixLoadProviders(true);
  if (!AIX.set) return;
  aixRenderSet();
  aixRender();
}

async function aixTestProvider(id) {
  if (!AIX.set || AIX.set.busyId) return;
  AIX.set.busyId = id;
  AIX.set.testMsg = null;
  aixRenderSet();
  var r = await aixFetch('POST', '/providers/' + encodeURIComponent(id) + '/test', {}, 25000);
  if (!AIX.set) return;
  AIX.set.busyId = null;
  if (!r.ok) {
    AIX.set.testMsg = { id: id, ok: false, text: aixErrMsg(r) };
  } else {
    var d = r.data || {};
    AIX.set.testMsg = {
      id: id, ok: true,
      text: '连接成功 · ' + (d.model || '') + (d.latencyMs != null ? ' · ' + d.latencyMs + 'ms' : '')
    };
  }
  aixRenderSet();
}

function aixAskDelete(id) {
  if (!AIX.set) return;
  AIX.set.delId = id;
  AIX.set.testMsg = null;
  aixRenderSet();
}

function aixCancelDelete() {
  if (!AIX.set) return;
  AIX.set.delId = null;
  aixRenderSet();
}

async function aixConfirmDelete(id) {
  if (!AIX.set || AIX.set.delBusy) return;
  AIX.set.delBusy = true;
  AIX.set.error = null;
  aixRenderSet();
  var r = await aixFetch('DELETE', '/providers/' + encodeURIComponent(id), undefined, 20000);
  if (!AIX.set) return;
  AIX.set.delBusy = false;
  AIX.set.delId = null;
  if (!r.ok) {
    AIX.set.error = aixErrMsg(r);
    aixRenderSet();
    return;
  }
  if (typeof toast === 'function') toast('已删除供应商');
  if (String(AIX.set.editing) === String(id)) { AIX.set.editing = null; AIX.set.form = null; }
  await aixLoadProviders(true);
  if (!AIX.set) return;
  aixRenderSet();
  var month = AIX.month || aixBjNowMonth();
  AIX.seq++;
  AIX.repMonth = null;
  aixLoadReport(month);
}

function aixProviderFormHtml() {
  var f = AIX.set && AIX.set.form;
  if (!f) return '';
  var editing = AIX.set.editing;
  var presetOpts = (AIX.presets || []).map(function (p) {
    return '<option value="' + escAttr(p.key) + '"' + (p.key === f.preset ? ' selected' : '') + '>' + esc(p.label) + '</option>';
  }).join('');
  var html = '<div class="aix-form">';
  html += '<div class="aix-form-title">' + (editing ? '✏️ 编辑供应商' : '＋ 添加供应商') + '</div>';
  if (AIX.set.formErr) html += '<div class="aix-err">' + esc(AIX.set.formErr) + '</div>';
  html += '<div class="aix-field"><label>预设</label><select onchange="aixPresetChange(this.value)">' + presetOpts + '</select>'
    + '<div class="hint">选择预设会填入默认 Base URL 与模型，可按实际账号修改；自定义需为 OpenAI 兼容接口（HTTPS）。</div></div>';
  html += '<div class="aix-field"><label>显示名称</label><input type="text" maxlength="40" value="' + escAttr(f.name) + '" placeholder="例如：小米 MiMo" oninput="aixSetForm(\'name\',this.value)"></div>';
  html += '<div class="aix-field"><label>Base URL</label><input type="url" value="' + escAttr(f.baseUrl) + '" placeholder="https://api.example.com/v1" oninput="aixSetForm(\'baseUrl\',this.value)"></div>';
  html += '<div class="aix-field"><label>模型名称</label><input type="text" maxlength="100" value="' + escAttr(f.model) + '" placeholder="例如：mimo-v2.6-flash" oninput="aixSetForm(\'model\',this.value)"></div>';
  html += '<div class="aix-field"><label>API Key</label><input type="password" autocomplete="new-password" maxlength="400" value="" placeholder="' + (editing ? '留空则保留现有密钥' + (f.keyHint ? '（' + escAttr(f.keyHint) + '）' : '') : 'sk-...') + '" oninput="aixSetForm(\'apiKey\',this.value)">'
    + '<div class="hint">' + (editing ? '出于安全考虑不回显明文；需要更换时填写新 Key，保存后旧 Key 立即失效。' : '密钥会加密保存在服务端，保存后页面只显示末尾提示，不会再次回显。') + '</div></div>';
  html += '<label class="aix-check"><input type="checkbox"' + (f.supportsTools ? ' checked' : '') + ' onchange="aixSetForm(\'supportsTools\',this.checked)"><span>模型支持工具调用（推荐）<span class="hint">关闭后只使用月度快照分析，不再调用只读 CLI；若接口不支持 tools 也会自动降级。</span></span></label>';
  html += '<label class="aix-check"><input type="checkbox"' + (f.isDefault ? ' checked' : '') + ' onchange="aixSetForm(\'isDefault\',this.checked)"><span>设为默认供应商</span></label>';
  html += '<div class="aix-btn-row" style="margin-top:10px">'
    + '<button type="button" class="aix-btn pri" onclick="aixSaveProviderForm()"' + (AIX.set.saving ? ' disabled' : '') + '>' + (AIX.set.saving ? '保存中…' : '保存') + '</button>'
    + '<button type="button" class="aix-btn" onclick="aixCancelForm()"' + (AIX.set.saving ? ' disabled' : '') + '>取消</button>'
    + '</div>';
  html += '</div>';
  return html;
}

function aixRenderSet() {
  var body = document.getElementById('aixSetBody');
  if (!body || !AIX.set) return;
  var st = AIX.set;
  var html = '<div class="aix-set-intro">配置 OpenAI 兼容的模型供应商（MiMo / DeepSeek / 通义千问 / Kimi / OpenAI 等）。API Key 加密存储，不会返回给页面；保存后可先测试连接。</div>';
  if (st.error) html += '<div class="aix-err">' + esc(st.error) + '</div>';
  if (st.loading) {
    html += '<div class="aix-loading"><span class="aix-spin"></span>正在加载供应商配置…</div>';
    body.innerHTML = html;
    return;
  }
  var list = AIX.providers || [];
  if (!list.length) {
    html += '<div class="aix-cta"><div class="aix-cta-title">还没有供应商</div><div class="aix-cta-sub">添加一个模型供应商后即可生成报告和追问。</div></div>';
  }
  list.forEach(function (p) {
    var editing = st.editing && String(st.editing) === String(p.id);
    html += '<div class="aix-pcard' + (editing ? ' editing' : '') + '">';
    html += '<div class="aix-pcard-head"><div class="aix-pcard-name">' + esc(p.name) + '</div>';
    if (p.isDefault) html += '<span class="aix-badge">默认</span>';
    html += p.supportsTools ? '<span class="aix-badge green">工具查询</span>' : '<span class="aix-badge orange">快照模式</span>';
    html += '</div>';
    html += '<div class="aix-pcard-meta">'
      + '模型：' + esc(p.model || '—') + '<br>'
      + '接口：' + esc(p.baseUrl || '—') + '<br>'
      + 'Key：' + esc(p.keyHint || '已加密保存') + ' · 预设：' + esc(p.preset || 'custom')
      + '</div>';
    if (st.testMsg && String(st.testMsg.id) === String(p.id)) {
      html += '<div class="' + (st.testMsg.ok ? 'aix-ok' : 'aix-err') + '" style="margin:8px 0 0">' + esc(st.testMsg.text) + '</div>';
    }
    html += '<div class="aix-pcard-actions">';
    var busy = st.busyId && String(st.busyId) === String(p.id);
    html += '<button type="button" class="aix-btn sm" onclick="aixTestProvider(' + Number(p.id) + ')"' + (busy || st.saving ? ' disabled' : '') + '>' + (busy ? '测试中…' : '测试连接') + '</button>';
    if (!p.isDefault) {
      html += '<button type="button" class="aix-btn sm" onclick="aixSetDefault(' + Number(p.id) + ')"' + (st.busyId || st.saving ? ' disabled' : '') + '>设为默认</button>';
    }
    html += '<button type="button" class="aix-btn sm" onclick="aixStartEdit(' + Number(p.id) + ')"' + (st.saving ? ' disabled' : '') + '>编辑</button>';
    if (st.delId && String(st.delId) === String(p.id)) {
      html += '<button type="button" class="aix-btn sm danger" onclick="aixConfirmDelete(' + Number(p.id) + ')"' + (st.delBusy ? ' disabled' : '') + '>' + (st.delBusy ? '删除中…' : '确认删除') + '</button>';
      html += '<button type="button" class="aix-btn sm" onclick="aixCancelDelete()"' + (st.delBusy ? ' disabled' : '') + '>取消</button>';
    } else {
      html += '<button type="button" class="aix-btn sm danger" onclick="aixAskDelete(' + Number(p.id) + ')"' + (st.saving || st.delBusy ? ' disabled' : '') + '>删除</button>';
    }
    html += '</div></div>';
  });
  if (st.editing) {
    html += aixProviderFormHtml();
  } else if (st.form) {
    html += aixProviderFormHtml();
  } else {
    html += '<button type="button" class="aix-btn pri block" style="margin-top:8px" onclick="aixStartAdd()">＋ 添加模型供应商</button>';
  }
  html += '<div class="aix-note" style="margin-top:10px">删除默认供应商时会自动把剩余的第一个供应商设为默认；更换密钥请进入「编辑」重新填写 API Key。</div>';
  body.innerHTML = html;
}

// 统计页接入：渲染 AI 区块并触发当月报告加载
function renderAiExpenseSection(month) {
  if (!aixIsAdmin()) return;
  var mount = document.getElementById('aiExpenseMount');
  if (!mount) return;
  month = month || (typeof getViewMonth === 'function' ? getViewMonth() : aixBjNowMonth());
  AIX.month = month;
  if (!AIX.providersLoading) {
    aixLoadProviders(false).then(function () { aixRender(); });
  }
  aixLoadConvo(month);
  if (AIX.repMonth !== month) {
    aixLoadReport(month);
  } else {
    aixRender();
  }
}

// 切换统计月份时若 AI 区块不在 DOM（如正在其他 tab）不主动发请求；下次渲染 stats 时按月份加载
window.AIX = AIX;
window.aixIsAdmin = aixIsAdmin;
window.aiSyncAdminVis = aiSyncAdminVis;
window.renderAiExpenseSection = renderAiExpenseSection;
window.aixGenerateReport = aixGenerateReport;
window.aixReloadReport = aixReloadReport;
window.aixToggleReport = aixToggleReport;
window.aixToggleTools = aixToggleTools;
window.aixReloadAll = aixReloadAll;
window.aixSelectProvider = aixSelectProvider;
window.aixAskPreset = aixAskPreset;
window.aixSendChat = aixSendChat;
window.aixClearChat = aixClearChat;
window.aixLoadConvo = aixLoadConvo;
window.aixRetryLoadConvo = aixRetryLoadConvo;
window.aixRetrySaveConvo = aixRetrySaveConvo;
window.aixChatKeydown = aixChatKeydown;
window.openAiSettings = openAiSettings;
window.aixCloseSettings = aixCloseSettings;
window.aixStartAdd = aixStartAdd;
window.aixStartEdit = aixStartEdit;
window.aixCancelForm = aixCancelForm;
window.aixSetForm = aixSetForm;
window.aixPresetChange = aixPresetChange;
window.aixSaveProviderForm = aixSaveProviderForm;
window.aixSetDefault = aixSetDefault;
window.aixTestProvider = aixTestProvider;
window.aixAskDelete = aixAskDelete;
window.aixCancelDelete = aixCancelDelete;
window.aixConfirmDelete = aixConfirmDelete;
window.openAiWorkbench = openAiWorkbench;
window.closeAiWorkbench = closeAiWorkbench;
window.aixWbToggleSide = aixWbToggleSide;
window.aixWbShiftMonth = aixWbShiftMonth;
window.aixWbToolToggle = aixWbToolToggle;
window.aixWbJumpMsg = aixWbJumpMsg;
