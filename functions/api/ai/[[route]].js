import { mysqlMode, proxyToServer } from '../_proxy.js';
import { getCorsHeaders, jsonResponse } from '../_auth.js';

// /api/ai/* —— AI 支出分析：模型供应商配置、月度报告、追问对话。
// 必须 catch-all（[[route]]）同时覆盖 /api/ai 本体与任意子路径；仅 MySQL 后端。
export async function onRequest(context) {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

  if (!mysqlMode(env)) {
    return jsonResponse({ error: 'AI 支出分析需要 DATA_BACKEND=mysql' }, 501, corsHeaders);
  }
  return proxyToServer(request, env, corsHeaders);
}
