// App 管理员生成统一知识库（KB）安装链接 / 直接 MCP 配置：
// CF 侧只做 JWT 鉴权 + 原样转发到 purchase-server；管理员校验与本地 KB 凭据读取都在后端。
import { mysqlMode, authUser, toServer } from './_proxy.js';
import { getCorsHeaders, jsonResponse } from './_auth.js';

export async function onRequest(context) {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  function json(data, status = 200) { return jsonResponse(data, status, corsHeaders); }

  if (request.method !== 'POST') return json({ error: '仅支持 POST' }, 405);
  if (!mysqlMode(env)) return json({ error: '服务未配置' }, 503);

  const uname = await authUser(request, env);
  if (!uname) return json({ error: '未授权：请登录' }, 401);

  let sr;
  try {
    sr = await toServer(request, env, { username: uname });
  } catch (e) {
    console.error('kb-link proxy:', e && e.message);
    return json({ error: '数据服务暂时不可用，请稍后重试' }, 502);
  }
  return new Response(sr.body, {
    status: sr.status,
    headers: {
      'Access-Control-Allow-Origin': (corsHeaders && corsHeaders['Access-Control-Allow-Origin']) || '*',
      'Content-Type': sr.headers.get('Content-Type') || 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}
