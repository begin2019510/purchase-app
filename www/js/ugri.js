// ugri.js —— 开发者品牌 UGRI（管理面板 / 关于开发者，仅管理员可见）
// App 自身品牌「个人管家」及其 logo 保持不变；UGRI 仅作为开发与管理方署名。

function ugriIsAdmin() {
  try {
    var f = localStorage.getItem('auth_is_admin');
    if (f === '1') return true;
    if (f === '0') return false;
    return localStorage.getItem('auth_user') === 'admin';
  } catch (e) { return false; }
}

function ugriSyncAdminVis() {
  var admin = ugriIsAdmin();
  ['settingsAdmin', 'settingsAboutDev'].forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.style.display = admin ? '' : 'none';
  });
}

function openUgriAbout() {
  if (!ugriIsAdmin()) { if (typeof toast === 'function') toast('关于开发者仅管理员可见'); return; }
  var v = document.getElementById('ugriAboutVersion');
  if (v) v.textContent = (typeof APP_VERSION !== 'undefined' && APP_VERSION) ? ('v' + APP_VERSION) : '';
  var overlay = document.getElementById('ugriAboutOverlay');
  if (overlay) overlay.classList.add('active');
}

function closeUgriAbout() {
  var overlay = document.getElementById('ugriAboutOverlay');
  if (overlay) overlay.classList.remove('active');
}

if (document.readyState !== 'loading') ugriSyncAdminVis();
document.addEventListener('DOMContentLoaded', ugriSyncAdminVis);
