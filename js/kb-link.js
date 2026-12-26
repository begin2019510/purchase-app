// kb-link.js —— 设置 → 连接知识库（KB）：管理员在 App 内生成一次性安装链接 / 直接 MCP 配置
// 凭据生成在后端用本地 KB 管理凭据完成（仅回环），不需要用户登录服务器跑命令或手动复制 token。
// 非管理员隐藏入口，后端 /api/kb-link 同样 403 兜底。

function kbIsAdmin() {
  try {
    var f = localStorage.getItem('auth_is_admin');
    if (f === '1') return true;
    if (f === '0') return false;
    return localStorage.getItem('auth_user') === 'admin';
  } catch (e) { return false; }
}

function kbSyncAdminVis() {
  var el = document.getElementById('settingsItemKb');
  if (el) el.style.display = kbIsAdmin() ? '' : 'none';
}

function kbClearResults() {
  ['kbLinkResult', 'kbMcpResult'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  ['kbInstallUrl', 'kbInstallPrompt', 'kbInstallCmd', 'kbMcpConfig'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = '';
  });
  ['kbLinkExp', 'kbMcpInfo'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.textContent = '';
  });
}

function openKbLink() {
  if (!kbIsAdmin()) { if (typeof toast === 'function') toast('连接知识库仅限管理员使用'); return; }
  var err = document.getElementById('kbError');
  if (err) err.textContent = '';
  kbClearResults();
  var btn = document.getElementById('kbLinkBtn');
  if (btn) { btn.disabled = false; btn.textContent = '生成安装链接'; }
  var btn2 = document.getElementById('kbMcpBtn');
  if (btn2) { btn2.disabled = false; btn2.textContent = '生成 MCP 配置'; }
  document.getElementById('kbOverlay').classList.add('active');
}

function closeKbLink() {
  kbClearResults();
  var overlay = document.getElementById('kbOverlay');
  if (overlay) overlay.classList.remove('active');
}

function kbSelectedScopes() {
  var out = [];
  var nodes = document.querySelectorAll('#kbOverlay input[data-kb-scope]:checked');
  for (var i = 0; i < nodes.length; i++) out.push(nodes[i].getAttribute('data-kb-scope'));
  return out;
}

function kbRequestBody(action) {
  var labelEl = document.getElementById('kbLabel');
  var label = labelEl ? String(labelEl.value || '').trim() : '';
  if (!label) label = 'agent';
  var scopes = kbSelectedScopes();
  if (!scopes.length) throw new Error('请至少勾选一个授权范围');
  return { action: action, label: label, scopes: scopes };
}

async function kbPost(body) {
  var url = API_BASE + '/api/kb-link';
  var req = function (t) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t },
      body: JSON.stringify(body),
    });
  };
  var r = await req(getPin());
  if (r.status === 401) {
    var nt = await refreshAccessToken();
    if (nt) r = await req(nt);
  }
  var d = await r.json().catch(function () { return {}; });
  if (!r.ok || !d || !d.ok) throw new Error((d && (d.error || d.message)) || ('HTTP ' + r.status));
  return d;
}

async function createKbLink() {
  var btn = document.getElementById('kbLinkBtn');
  var err = document.getElementById('kbError');
  if (err) err.textContent = '';
  var body;
  try { body = kbRequestBody('link'); } catch (e) { if (err) err.textContent = e.message; return; }
  if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }
  kbClearResults();
  try {
    var d = await kbPost(body);
    if (!d.command || !d.url) throw new Error('服务端未返回有效安装信息');
    document.getElementById('kbInstallUrl').value = d.url;
    document.getElementById('kbInstallPrompt').value = d.prompt || ('请接入我的个人知识库：' + d.command);
    document.getElementById('kbInstallCmd').value = d.command;
    var expTxt = '10 分钟内有效、只能使用一次';
    if (d.expiresAt) {
      var dt = new Date(d.expiresAt);
      if (!isNaN(dt.getTime())) {
        expTxt = '有效期至 ' + dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '（只能使用一次）';
      }
    }
    document.getElementById('kbLinkExp').textContent = expTxt;
    document.getElementById('kbLinkResult').style.display = '';
  } catch (e) {
    if (err) err.textContent = '生成失败：' + (e && e.message ? e.message : '请稍后重试');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '生成安装链接'; }
  }
}

async function createKbMcpConfig() {
  var btn = document.getElementById('kbMcpBtn');
  var err = document.getElementById('kbError');
  if (err) err.textContent = '';
  var body;
  try { body = kbRequestBody('mcp'); } catch (e) { if (err) err.textContent = e.message; return; }
  if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }
  kbClearResults();
  try {
    var d = await kbPost(body);
    if (!d.configJson) throw new Error('服务端未返回有效 MCP 配置');
    document.getElementById('kbMcpConfig').value = d.configJson;
    var info = '独立只读 token';
    if (d.tokenId) info += ' ' + d.tokenId;
    if (d.scopes && d.scopes.length) info += ' · scope=' + d.scopes.join(',');
    document.getElementById('kbMcpInfo').textContent = info;
    document.getElementById('kbMcpResult').style.display = '';
  } catch (e) {
    if (err) err.textContent = '生成失败：' + (e && e.message ? e.message : '请稍后重试');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '生成 MCP 配置'; }
  }
}

function kbCopyField(id, msg) {
  var el = document.getElementById(id);
  if (!el || !el.value) return;
  var done = function () { if (typeof toast === 'function') toast(msg || '已复制'); };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(el.value).then(done).catch(function () {
        if (typeof legacyCopy === 'function') legacyCopy(el);
        done();
      });
      return;
    }
  } catch (e) { /* fall through */ }
  if (typeof legacyCopy === 'function') legacyCopy(el);
  done();
}

(function () {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', kbSyncAdminVis);
  else kbSyncAdminVis();
})();
