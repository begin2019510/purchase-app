'use strict';
// OpenAI 兼容 /chat/completions 适配器（可配 MiMo / DeepSeek / 通义 / OpenAI / 自定义）
// 安全：仅允许公网 HTTPS 443，DNS 结果全部校验为公网地址，禁止重定向，超时中止。
const dns = require('dns').promises;
const net = require('net');

class ProviderError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ProviderError';
    this.status = status || 502;
    this.code = code || 'PROVIDER_ERROR';
    this.expose = true;
  }
}

function isPublicIPv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const p = m.slice(1).map(Number);
  if (p.some(n => n < 0 || n > 255)) return false;
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false;            // link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && p[2] === 100) return false;
  if (a === 203 && b === 0 && p[2] === 113) return false;
  if (a >= 224) return false;                          // 组播/保留
  return true;
}

function isPublicIP(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const kind = net.isIP(s);
  if (kind === 4) return isPublicIPv4(s);
  if (kind === 6) {
    if (s.includes('%')) return false; // zone id
    if (s === '::' || s === '::1') return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPublicIPv4(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) return false;
    const first = parseInt(s.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return false; // ff00::/8 multicast
    if (first === 0x2001 && s.startsWith('2001:db8')) return false;
    return true;
  }
  return false;
}

// 规范化并校验 Base URL（同步；不含 DNS 解析）
function validateBaseUrl(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) throw new ProviderError('Base URL 不能为空', 400, 'INVALID_BASE_URL');
  if (raw.length > 300) throw new ProviderError('Base URL 过长', 400, 'INVALID_BASE_URL');
  let u;
  try { u = new URL(raw); } catch (e) {
    throw new ProviderError('Base URL 格式不正确', 400, 'INVALID_BASE_URL');
  }
  if (u.protocol !== 'https:') throw new ProviderError('Base URL 必须使用 HTTPS', 400, 'INVALID_BASE_URL');
  if (u.username || u.password) throw new ProviderError('Base URL 不能包含账号或密码', 400, 'INVALID_BASE_URL');
  if (u.port && u.port !== '443') throw new ProviderError('Base URL 仅支持 HTTPS 443 端口', 400, 'INVALID_BASE_URL');
  if (u.search || u.hash) throw new ProviderError('Base URL 不能包含查询参数或锚点', 400, 'INVALID_BASE_URL');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new ProviderError('Base URL 域名无效', 400, 'INVALID_BASE_URL');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    throw new ProviderError('Base URL 不能指向本机或内网地址', 400, 'INVALID_BASE_URL');
  }
  if (net.isIP(host) && !isPublicIP(host)) {
    throw new ProviderError('Base URL 不能指向本机或内网地址', 400, 'INVALID_BASE_URL');
  }
  let path = u.pathname.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(path)) path = path.replace(/\/chat\/completions$/i, '');
  if (path === '/') path = '';
  return u.origin + path;
}

async function safeEndpoint(baseUrl) {
  const base = validateBaseUrl(baseUrl);
  const u = new URL(base);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!net.isIP(host)) {
    let addrs;
    try {
      addrs = await dns.lookup(host, { all: true, verbatim: true });
    } catch (e) {
      throw new ProviderError('无法解析模型服务域名，请检查 Base URL', 400, 'DNS_FAILED');
    }
    if (!Array.isArray(addrs) || !addrs.length) {
      throw new ProviderError('无法解析模型服务域名，请检查 Base URL', 400, 'DNS_FAILED');
    }
    if (addrs.some(a => !isPublicIP(a.address))) {
      throw new ProviderError('Base URL 解析到内网或保留地址，已拒绝访问', 400, 'UNSAFE_URL');
    }
  }
  return base + '/chat/completions';
}

function redact(text, secret) {
  let s = String(text == null ? '' : text);
  if (secret) s = s.split(String(secret)).join('***');
  return s;
}

function extractApiError(text, status) {
  let msg = '';
  try {
    const j = JSON.parse(text);
    const e = j && j.error;
    if (typeof e === 'string') msg = e;
    else if (e && typeof e.message === 'string') msg = e.message;
    else if (j && typeof j.message === 'string') msg = j.message;
  } catch (e) {
    msg = String(text || '');
  }
  msg = msg.replace(/\s+/g, ' ').trim().slice(0, 240);
  if (status === 401 || status === 403) return { message: 'API Key 无效或无权限，请检查供应商密钥', code: 'PROVIDER_AUTH' };
  if (status === 404) return { message: '模型或接口地址不存在，请检查模型名与 Base URL', code: 'PROVIDER_NOT_FOUND' };
  if (status === 429) return { message: '模型服务限流或账户余额/额度不足，请稍后重试', code: 'PROVIDER_RATE_LIMIT' };
  if (/tool|function/i.test(msg)) return { message: '当前模型不支持工具调用（可关闭该供应商的「支持工具」开关）', code: 'TOOLS_UNSUPPORTED' };
  if (status >= 400 && status < 500) return { message: '模型服务拒绝了请求：' + (msg || ('HTTP ' + status)), code: 'PROVIDER_BAD_REQUEST' };
  return { message: '模型服务暂时不可用（HTTP ' + status + '）', code: 'PROVIDER_UNAVAILABLE' };
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part.text === 'string') return part.text;
      return '';
    }).join('');
  }
  return '';
}

async function chatCompletion(provider, opts) {
  const options = opts || {};
  const apiKey = String(provider.apiKey || '');
  if (!apiKey) throw new ProviderError('供应商未配置 API Key，请重新保存', 400, 'PROVIDER_NO_KEY');
  const endpoint = await safeEndpoint(provider.baseUrl);
  const body = {
    model: provider.model,
    messages: options.messages,
    stream: false,
    temperature: options.temperature == null ? 0.35 : options.temperature,
    max_tokens: options.maxTokens || 1000,
  };
  if (options.tools && options.tools.length && provider.supportsTools !== false) {
    body.tools = options.tools;
    if (options.toolChoice) body.tool_choice = options.toolChoice;
  }
  const timeoutMs = Math.max(1000, Math.min(Number(options.timeoutMs) || 22000, 45000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp, text;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });
    text = await resp.text();
  } catch (e) {
    clearTimeout(timer);
    if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) {
      throw new ProviderError('模型服务响应超时，请稍后重试', 504, 'PROVIDER_TIMEOUT');
    }
    const reason = e && e.cause && e.cause.code ? e.cause.code : (e && e.message) || 'network';
    throw new ProviderError('无法连接模型服务（' + redact(reason, apiKey) + '）', 502, 'PROVIDER_UNREACHABLE');
  }
  clearTimeout(timer);
  if (!resp.ok) {
    let mapped = extractApiError(text, resp.status);
    mapped.message = redact(mapped.message, apiKey).slice(0, 300);
    throw new ProviderError(mapped.message, resp.status === 400 ? 400 : 502, mapped.code);
  }
  if (text.length > 1000000) {
    throw new ProviderError('模型服务返回内容过大', 502, 'PROVIDER_BAD_RESPONSE');
  }
  let data;
  try { data = JSON.parse(text); } catch (e) {
    throw new ProviderError('模型服务返回了无法解析的内容', 502, 'PROVIDER_BAD_RESPONSE');
  }
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  if (!choice || !choice.message) {
    const errDetail = data && data.error && data.error.message ? String(data.error.message) : '';
    throw new ProviderError(redact('模型服务未返回有效结果' + (errDetail ? '：' + errDetail.slice(0, 160) : ''), apiKey), 502, 'PROVIDER_BAD_RESPONSE');
  }
  const msg = choice.message;
  const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls.map(tc => ({
    id: String((tc && tc.id) || ('call_' + Math.random().toString(36).slice(2, 10))),
    type: 'function',
    function: {
      name: String(tc && tc.function && tc.function.name || ''),
      arguments: typeof (tc && tc.function && tc.function.arguments) === 'string'
        ? tc.function.arguments
        : JSON.stringify((tc && tc.function && tc.function.arguments) || {}),
    },
  })) : [];
  const u = data.usage || {};
  return {
    message: {
      role: 'assistant',
      content: textFromContent(msg.content),
      tool_calls: toolCalls,
    },
    finishReason: choice.finish_reason || '',
    model: data.model || provider.model,
    usage: {
      prompt_tokens: Number(u.prompt_tokens) || 0,
      completion_tokens: Number(u.completion_tokens) || 0,
      total_tokens: Number(u.total_tokens) || 0,
    },
  };
}

module.exports = {
  ProviderError,
  chatCompletion,
  validateBaseUrl,
  safeEndpoint,
  isPublicIP,
  _textFromContent: textFromContent,
};
