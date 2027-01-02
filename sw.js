// Service Worker - auto-update + push notifications
var CACHE = 'purchase-cache-v247';
// 首页用 '/'（/index.html 在 CF 上会 308，addAll 会让整次安装失败）
var STATIC_ASSETS = ['/', '/chat.html', '/chat.css?v=3.2.5', '/manifest.json', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/ugri-mark.png', '/ugri-logo.png', '/help', '/annual-music', '/js/particles.js', '/js/sortable.min.js?v=3.2.5', '/js/dashboard.js?v=3.2.5', '/special-budget.css?v=3.4.21', '/js/special-budget.js?v=3.4.21'];

self.addEventListener('install', function(e) {
  e.waitUntil(
    caches.open(CACHE).then(function(c) {
      // 单资源失败不让整个 SW 安装失败（否则永远升不上来）
      return Promise.all(STATIC_ASSETS.map(function(u) {
        return c.add(u).catch(function() {});
      }));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', function(e) {
  e.waitUntil(
    caches.keys().then(function(keys) {
      // 只清理其它版本的缓存，保留当前 CACHE 命名空间
      return Promise.all(keys.filter(function(k) { return k !== CACHE; }).map(function(k) { return caches.delete(k); }));
    }).then(function() { return clients.claim(); })
    // 静默接管：不强制刷新当前页面，新内容下次打开生效（避免黑屏重载）
  );
});

self.addEventListener('fetch', function(e) {
  if (e.request.url.includes('/api/') || e.request.method !== 'GET') return;
  // 动作库媒体/JSON（同域 /exlib/* 代理或直连 pages.dev）：不进 SW 缓存（体积大，交给浏览器 HTTP 缓存）
  if (e.request.url.includes('/exlib/') || e.request.url.includes('exercise-lib.pages.dev') || e.request.url.includes('.r2.dev') || e.request.url.includes('/exercises.json')) return;

  // 页面导航：纯网络优先，只有断网/请求失败才回退缓存。
  // 旧实现的 5s 超时回退会让慢网络下的新版本永远显示成旧页面（电脑端强刷不动的根因）。
  if (e.request.mode === 'navigate') {
    e.respondWith(
      caches.open(CACHE).then(function(c) {
        return fetch(e.request, { cache: 'no-store' }).then(function(res) {
          if (res.ok) { try { c.put(e.request, res.clone()); } catch (x) {} }
          return res;
        }).catch(function() {
          return c.match(e.request) || c.match('/');
        });
      })
    );
    return;
  }

  // 静态资源（带版本号 URL）：缓存优先 + 后台刷新（SWR）
  e.respondWith(
    caches.open(CACHE).then(function(c) {
      return c.match(e.request).then(function(cached) {
        var network = fetch(e.request, { cache: 'no-store' }).then(function(res) {
          if (res.ok) { try { c.put(e.request, res.clone()); } catch (x) {} }
          return res;
        }).catch(function() { return cached; });
        return cached || network;
      });
    })
  );
});

self.addEventListener('push', function(e) {
  var data = {};
  if (e.data) { try { data = e.data.json(); } catch(ex) { data = { body: e.data.text() }; } }
  var title = data.title || '采购管家';
  var isTodo = data.kind === 'todo' || data.kind === 'project-todo' ||
    /待办|到期|今日/.test(title) || /📁|⏰|📋/.test(title);
  var actions = Array.isArray(data.actions) && data.actions.length
    ? data.actions
    : (isTodo
      ? [{ action: 'open', title: '去查看' }, { action: 'dismiss', title: '知道了' }]
      : [{ action: 'open', title: '去记账' }, { action: 'dismiss', title: '知道了' }]);
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || (isTodo ? '有新的待办提醒' : '该记账了'),
    icon: '/icon-192.png', badge: '/icon-192.png',
    vibrate: [200,100,200,100,200], tag: data.tag || (isTodo ? 'todo' : 'reminder'),
    requireInteraction: true, data: { url: data.url || '/', kind: data.kind || (isTodo ? 'todo' : 'expense') },
    actions: actions
  }));
});

self.addEventListener('notificationclick', function(e) {
  e.notification.close();
  if (e.action === 'dismiss') return;
  var url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(cls) {
    for (var i = 0; i < cls.length; i++) { if (cls[i].url.includes(self.registration.scope) && 'focus' in cls[i]) return cls[i].focus(); }
    return clients.openWindow(url);
  }));
});

self.addEventListener('message', function(e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('sync', function(e) {
  if (e.tag === 'daily-reminder') {
    e.waitUntil(self.registration.showNotification('采购管家', { body: '该记账了', icon: '/icon-192.png', tag: 'daily-reminder' }));
  }
});
