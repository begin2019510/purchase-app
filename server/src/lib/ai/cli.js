'use strict';
// 白名单只读分析 CLI：不执行 shell、不拼 SQL，所有查询走 analytics 只读数据层。
const analytics = require('./analytics');

const MAX_COMMAND_LEN = 500;
const MAX_OUTPUT_CHARS = 5200;

const ALLOWED_OPTIONS = new Set(['month', 'type', 'category', 'limit']);

const HELP_TEXT = [
  '可用只读命令（月份格式 YYYY-MM，省略月份默认当前月）：',
  '  overview                              数据范围与总量概况',
  '  months                                各月总览列表',
  '  summary [month]                       某月支出/预算/收入/存下/环比摘要',
  '  categories [month] [limit]            某月分类排行（含直购/分期/记账/特批拆分）',
  '  trend [N]                             最近 N 个月趋势（默认6，最多24）',
  '  compare <monthA> <monthB>             两月对比与分类变化',
  '  budget [month]                        预算使用详情（固定/分期/可用/剩余/使用率）',
  '  installments [month]                  当月分期应还 + 所有进行中分期计划',
  '  savings [month]                       存下口径明细 + 自数据起点累计',
  '  top [month] [N]                       当月大额条目（总/记账/采购各前N，默认5）',
  '  list [month] [--type all|expense|purchase|installment|income|special] [--category 名称] [--limit N]',
  '  search <关键词> [--month YYYY-MM] [--type ...] [--limit N]   全量搜索消费记录',
  '  help [command]                        查看命令说明',
  '提示：单次最多返回约30-50条；关键词含空格请用引号。',
].join('\n');

const HELP = { help: HELP_TEXT };

function cliError(message, hint) {
  const e = new Error(message);
  e.code = 'CLI_ERROR';
  e.hint = hint || '输入 help 查看可用只读命令';
  return e;
}

function tokenize(line) {
  const s = String(line == null ? '' : line).trim();
  if (!s) throw cliError('命令为空', '例如 summary 2026-11');
  if (s.length > MAX_COMMAND_LEN) throw cliError('命令过长', '请拆分或简化命令');
  if (/[\r\n\0]/.test(s)) throw cliError('命令不能包含换行或控制字符');
  const out = [];
  let cur = '';
  let quote = null;
  let open = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\' && i + 1 < s.length) {
        cur += s[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (/\s/.test(ch)) {
      if (open || cur) {
        out.push(cur);
        cur = '';
        open = false;
      }
    } else {
      cur += ch;
    }
  }
  if (quote) throw cliError('引号未闭合', '示例：search "牛肉面" --month 2026-11');
  if (open || cur) out.push(cur);
  return out;
}

function parseArgs(tokens) {
  const args = [];
  const opts = {};
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith('--')) {
      let key = t.slice(2);
      let val = null;
      const eq = key.indexOf('=');
      if (eq >= 0) {
        val = key.slice(eq + 1);
        key = key.slice(0, eq);
      }
      if (!ALLOWED_OPTIONS.has(key)) throw cliError('不支持的参数 --' + key, '可用参数：--month --type --category --limit');
      if (val === null) {
        if (i + 1 >= tokens.length) throw cliError('--' + key + ' 缺少取值');
        val = tokens[++i];
      }
      if (val === '') throw cliError('--' + key + ' 取值不能为空');
      opts[key] = val;
    } else {
      args.push(t);
    }
  }
  return { args, opts };
}

function parsePositiveInt(v, name) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw cliError(name + ' 必须是正整数', '例如 --limit 10');
  return n;
}

function pickMonth(val, ctx, opts) {
  const raw = val || (opts && opts.month) || '';
  return analytics.normalizeMonth(raw, ctx);
}

function ensureArgs(args, min, max, usage) {
  if (args.length < min || args.length > max) throw cliError('参数个数不对', '用法：' + usage);
}

function helpFor(name) {
  if (!name) return HELP_TEXT;
  const lines = HELP_TEXT.split('\n');
  const hit = lines.filter(l => new RegExp('^\\s*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)').test(l));
  if (!hit.length) throw cliError('未知命令：' + name, '输入 help 查看可用命令');
  return hit.join('\n') + '\n其余命令见 help';
}

function dispatch(ctx, tokens) {
  if (!tokens.length) throw cliError('命令为空', '输入 help 查看可用命令');
  const cmd = tokens[0].toLowerCase();
  const { args, opts } = parseArgs(tokens.slice(1));
  const cur = analytics.currentMonth(Date.now());
  switch (cmd) {
    case 'help': {
      ensureArgs(args, 0, 1, 'help [command]');
      return { command: cmd, text: helpFor(args[0] ? args[0].toLowerCase() : '') };
    }
    case 'overview': {
      ensureArgs(args, 0, 0, 'overview');
      return { command: cmd, result: analytics.overview(ctx) };
    }
    case 'months': {
      ensureArgs(args, 0, 0, 'months');
      return { command: cmd, result: analytics.monthsList(ctx) };
    }
    case 'summary': {
      ensureArgs(args, 0, 1, 'summary [month]');
      const month = pickMonth(args[0], ctx, opts);
      return { command: cmd, result: analytics.summaryForMonth(ctx, month, { catLimit: 12 }) };
    }
    case 'categories': {
      ensureArgs(args, 0, 2, 'categories [month] [limit]');
      const month = pickMonth(args[0], ctx, opts);
      const limit = parsePositiveInt(args[1] || opts.limit, 'limit');
      return { command: cmd, result: analytics.categoriesForMonth(ctx, month, limit) };
    }
    case 'trend': {
      ensureArgs(args, 0, 1, 'trend [N]');
      const n = parsePositiveInt(args[0] || opts.limit, 'N');
      return { command: cmd, result: analytics.trend(ctx, n) };
    }
    case 'compare': {
      ensureArgs(args, 2, 2, 'compare <monthA> <monthB>');
      return { command: cmd, result: analytics.compareMonths(ctx, args[0], args[1]) };
    }
    case 'budget': {
      ensureArgs(args, 0, 1, 'budget [month]');
      const month = pickMonth(args[0], ctx, opts);
      return { command: cmd, result: analytics.budgetDetail(ctx, month) };
    }
    case 'installments': {
      ensureArgs(args, 0, 1, 'installments [month]');
      const month = pickMonth(args[0], ctx, opts);
      return { command: cmd, result: analytics.installmentsDetail(ctx, month) };
    }
    case 'savings': {
      ensureArgs(args, 0, 1, 'savings [month]');
      const month = pickMonth(args[0], ctx, opts);
      return { command: cmd, result: analytics.savingsDetail(ctx, month) };
    }
    case 'top': {
      ensureArgs(args, 0, 2, 'top [month] [N]');
      let monthRaw = args[0];
      let nRaw = args[1];
      if (monthRaw && /^\d+$/.test(monthRaw) && !args[1]) {
        nRaw = monthRaw;
        monthRaw = null;
      }
      const month = pickMonth(monthRaw, ctx, opts);
      const n = parsePositiveInt(nRaw || opts.limit, 'N');
      return { command: cmd, result: analytics.topItems(ctx, month, n) };
    }
    case 'list': {
      ensureArgs(args, 0, 1, 'list [month] [--type ...] [--category X] [--limit N]');
      const month = pickMonth(args[0], ctx, opts);
      return {
        command: cmd,
        result: analytics.listMonthItems(ctx, month, {
          type: opts.type || 'all',
          category: opts.category || '',
          limit: parsePositiveInt(opts.limit, '--limit'),
          nowMs: ctx.nowMs,
        }),
      };
    }
    case 'search': {
      const keyword = args.join(' ').trim();
      if (!keyword) throw cliError('search 需要关键词', '用法：search 关键词 [--month YYYY-MM] [--type all] [--limit 10]');
      return {
        command: cmd,
        result: analytics.searchItems(ctx, {
          keyword,
          month: opts.month || '',
          type: opts.type || 'all',
          limit: parsePositiveInt(opts.limit, '--limit'),
          nowMs: ctx.nowMs,
        }),
      };
    }
    default:
      throw cliError('未知命令：' + cmd, '输入 help 查看可用只读命令');
  }
  // unreachable
  void cur;
}

function capResult(result, maxChars) {
  const max = maxChars || MAX_OUTPUT_CHARS;
  let s = JSON.stringify(result);
  if (s.length <= max) return s;
  // 针对常见数组结构逐项裁剪，保持仍然合法 JSON
  const shrunk = JSON.parse(s);
  const arrayKeys = ['items', 'plans', 'due', 'categories', 'rows', 'months', 'topExpenses', 'topPurchases', 'categoryChanges'];
  if (Array.isArray(shrunk)) {
    while (shrunk.length > 0 && JSON.stringify(shrunk).length > max) shrunk.pop();
    return JSON.stringify({ truncated: true, items: shrunk });
  }
  if (shrunk && typeof shrunk === 'object') {
    for (const key of arrayKeys) {
      if (!Array.isArray(shrunk[key])) continue;
      while (shrunk[key].length > 0 && JSON.stringify(shrunk).length > max) shrunk[key].pop();
      if (typeof shrunk.returned === 'number') shrunk.returned = shrunk[key].length;
      shrunk.truncated = true;
      if (JSON.stringify(shrunk).length <= max) return JSON.stringify(shrunk);
    }
  }
  const fallback = JSON.stringify(shrunk);
  return JSON.stringify({ truncated: true, partial: fallback.slice(0, Math.max(0, max - 80)) });
}

// 执行一行只读分析命令，返回字符串（供模型工具结果使用）。任何失败均返回 JSON 错误，不抛出。
function runPurchaseCli(ctx, line, opts) {
  const maxChars = (opts && opts.maxChars) || MAX_OUTPUT_CHARS;
  try {
    const tokens = tokenize(line);
    const out = dispatch(ctx, tokens);
    if (typeof out.text === 'string') {
      const t = out.text.length > maxChars ? out.text.slice(0, maxChars) + '\n…（已截断）' : out.text;
      return JSON.stringify({ ok: true, command: out.command, text: t });
    }
    const capped = JSON.parse(capResult(out.result, Math.max(500, maxChars - 40)));
    if (capped && typeof capped === 'object' && !Array.isArray(capped)) {
      return JSON.stringify({ ok: true, command: out.command, ...capped });
    }
    return JSON.stringify({ ok: true, command: out.command, result: capped });
  } catch (e) {
    if (e instanceof analytics.AnalyticsError || e.code === 'CLI_ERROR') {
      return JSON.stringify({ ok: false, error: e.message, hint: e.hint || '输入 help 查看可用只读命令' });
    }
    return JSON.stringify({ ok: false, error: '分析命令执行失败，请稍后重试', hint: '输入 help 查看可用只读命令' });
  }
}

module.exports = {
  tokenize,
  dispatch,
  runPurchaseCli,
  capResult,
  HELP_TEXT,
  MAX_COMMAND_LEN,
  MAX_OUTPUT_CHARS,
};
