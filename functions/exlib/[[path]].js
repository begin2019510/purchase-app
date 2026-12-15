// 动作库 CDN 同域代理：浏览器只打本站 /exlib/*，由 Pages Function 回源 exercise-lib.pages.dev
// 原因：①CSP connect-src 'self' 禁止跨域 fetch pages.dev；②国内访问 pages.dev 不稳
const UPSTREAM = 'https://exercise-lib.pages.dev';

export async function onRequest(context) {
  const { request, params } = context;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }
  const seg = params.path;
  const rel = (Array.isArray(seg) ? seg.join('/') : String(seg || '')).replace(/^\/+/, '');
  if (!rel || rel.includes('..')) {
    return new Response('Bad Path', { status: 400 });
  }
  const url = UPSTREAM + '/' + rel;
  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'GET',
      headers: {
        accept: request.headers.get('accept') || '*/*',
        'accept-encoding': request.headers.get('accept-encoding') || 'gzip, br',
        'user-agent': request.headers.get('user-agent') || 'purchase-app-exlib',
      },
      cf: { cacheTtl: 300, cacheEverything: false },
    });
  } catch (e) {
    return new Response('Upstream fetch failed: ' + (e && e.message), {
      status: 502,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  if (!upstream.ok && upstream.status !== 206 && upstream.status !== 304) {
    return new Response('Upstream HTTP ' + upstream.status, {
      status: upstream.status === 404 ? 404 : 502,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  const headers = new Headers();
  const pass = ['content-type', 'content-length', 'etag', 'last-modified', 'cache-control', 'content-encoding', 'vary'];
  for (const h of pass) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  // 媒体长缓存、JSON 短缓存（上游常为 must-revalidate）
  if (/\.(gif|jpg|jpeg|png|webp|svg)$/i.test(rel)) {
    headers.set('cache-control', 'public, max-age=604800, immutable');
  } else if (rel.endsWith('.json')) {
    headers.set('cache-control', 'public, max-age=300');
  }
  headers.set('access-control-allow-origin', '*');
  headers.set('x-exlib-upstream', 'exercise-lib');

  const body = upstream.body;
  return new Response(request.method === 'HEAD' ? null : body, {
    status: upstream.status,
    headers,
  });
}
