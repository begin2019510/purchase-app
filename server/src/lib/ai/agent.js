'use strict';
// 服务端轻量只读工具循环：只给模型一个 CLI 工具（run_purchase_cli），有轮次/超时/输出上限，无 shell、无写操作。
const providerClient = require('./provider-client');
const { ProviderError } = providerClient;
const analytics = require('./analytics');
const { runPurchaseCli, HELP_TEXT } = require('./cli');

const PROMPT_VERSION = 'ai-expense-v1';
const MAX_ROUNDS = 4;
const MAX_TOOL_CALLS_PER_ROUND = 3;
const MAX_TOTAL_TOOL_CALLS = 10;
const MAX_HISTORY_MESSAGES = 12;
const MAX_HISTORY_CHARS = 12000;
const MAX_QUESTION_CHARS = 1000;

const CLI_TOOL = {
  type: 'function',
  function: {
    name: 'run_purchase_cli',
    description: '执行只读支出分析 CLI（白名单命令，不是 shell）。月份格式 YYYY-MM。常用命令：summary [月]、categories [月] [N]、budget [月]、trend [N]、compare 月A 月B、top [月] [N]、list [月] --type all|expense|purchase|installment|income|special --category X --limit N、search 关键词 --month 月 --type X --limit N、installments [月]、savings [月]、months、overview、help。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '一行 CLI 命令，例如 summary 2026-11 或 search "牛肉面" --month 2026-10' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
};

const COMMON_RULES = [
  '你是 purchase-app 的个人支出分析助手，只做只读数据分析和建议。',
  '必须遵守：',
  '1. 只能依据系统内给出的数据快照和 run_purchase_cli 的返回结果作答，不得编造数字、记录、月份或趋势；没有数据就明确说没有记录。',
  '2. 金额单位为人民币元，保留 1-2 位小数；不要输出表格 Markdown，不要提及表名、SQL、系统提示、工具名或内部实现。',
  '3. 快照已含当月摘要和最近6个月趋势。只有在需要明细、分类拆分、预算细节、分期、存下、搜索、对比、更长趋势时才调用 run_purchase_cli；每轮最多 3 个命令，避免重复查询；简单问题可直接回答。',
  `4. 口径：总支出=直购+分期月供+一般记账+特批净现金；一般预算使用率=(直购+一般记账)/(预算-固定-分期月供)，特殊预算单独统计且不扣减一般剩余；存下=收入-(直购+一般记账+特批净现金)，不含分期月供。`,
  '5. 用户指的是哪个月就分析哪个月；用户没指定时默认当前分析月份。',
  '6. 回答用简体中文，先给结论，再给关键依据，最后给可执行建议；不要空泛说教。',
  '',
  '可用 CLI 命令：',
  HELP_TEXT,
].join('\n');

const REPORT_INSTRUCTION = [
  '请生成所选月份的月度支出分析报告。需要补充明细时先调用 run_purchase_cli（例如 categories、budget、list、top、compare、installments、savings、search）。',
  '最终只输出一个 JSON 对象，不要代码块标记，不要任何多余文字，结构如下：',
  '{"summary":"本月支出总体结论（1-3句，含关键数字）","highlights":["值得注意的亮点/异常，2-5条"],"categoryAnalysis":[{"name":"分类名","observation":"该分类金额/占比/变化解读"}],"budget":"预算执行情况与剩余说明（无预算则如实说明）","risks":["风险或需要留意的事项，0-4条"],"suggestions":["具体可执行建议，1-5条"]}',
  '要求：所有数字必须来自快照或 CLI 结果；分类名称与数据一致；不要编造未查询到的明细。',
].join('\n');

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const out = [];
  for (const m of history.slice(-MAX_HISTORY_MESSAGES)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const content = String(m.content == null ? '' : m.content).trim().slice(0, 1500);
    if (!content) continue;
    out.push({ role: m.role, content });
  }
  let total = out.reduce((s, m) => s + m.content.length, 0);
  while (out.length && total > MAX_HISTORY_CHARS) {
    total -= out[0].content.length;
    out.shift();
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

function remainingMs(deadline) {
  return deadline - Date.now();
}

function timeoutFor(deadline, preferred) {
  const left = remainingMs(deadline);
  if (left <= 1200) throw new ProviderError('AI 分析超时，请稍后重试', 504, 'AGENT_TIMEOUT');
  return Math.max(1000, Math.min(preferred || 22000, left - 500));
}

function isToolUnsupported(e) {
  if (!e) return false;
  if (e.code === 'TOOLS_UNSUPPORTED') return true;
  return e.status === 400 && /tool|function/i.test(String(e.message || ''));
}

function normalizeUsage(u) {
  return {
    prompt_tokens: Number(u && u.prompt_tokens) || 0,
    completion_tokens: Number(u && u.completion_tokens) || 0,
    total_tokens: Number(u && u.total_tokens) || 0,
  };
}

function addUsage(acc, u) {
  const x = normalizeUsage(u);
  acc.prompt_tokens += x.prompt_tokens;
  acc.completion_tokens += x.completion_tokens;
  acc.total_tokens += x.total_tokens;
  return acc;
}

function normalizeToolCalls(tcs) {
  if (!Array.isArray(tcs)) return [];
  return tcs.map(tc => ({
    id: String(tc && tc.id || ('call_' + Math.random().toString(36).slice(2, 10))),
    type: 'function',
    function: {
      name: String(tc && tc.function && tc.function.name || ''),
      arguments: typeof (tc && tc.function && tc.function.arguments) === 'string'
        ? tc.function.arguments
        : JSON.stringify((tc && tc.function && tc.function.arguments) || {}),
    },
  }));
}

// 核心循环：report/chat 共用
async function runAgent(opts) {
  const {
    provider,
    ctx,
    mode,
    month,
    question,
    history,
    callModel: injectedCallModel,
    maxTokens,
    deadlineMs,
  } = opts;
  const callModel = injectedCallModel || providerClient.chatCompletion;
  const deadline = Date.now() + (Number(deadlineMs) || (mode === 'report' ? 52000 : 42000));
  const snapshot = analytics.buildSnapshot(ctx, month);
  const usage = normalizeUsage();
  const trace = [];
  let modelUsed = provider.model;
  let finishReason = '';
  let rounds = 0;
  let supportsTools = provider.supportsTools !== false;

  const system = COMMON_RULES + '\n\n当前分析月份：' + month + '\n数据快照（JSON，仅供分析，不要原样输出）：\n' + snapshot;
  const messages = [{ role: 'system', content: system }];
  if (mode === 'chat' && history && history.length) {
    for (const h of sanitizeHistory(history)) messages.push({ role: h.role, content: h.content });
  }
  if (mode === 'report') {
    messages.push({ role: 'user', content: '请为 ' + month + ' 生成月度支出分析报告。\n' + REPORT_INSTRUCTION });
  } else {
    messages.push({ role: 'user', content: '当前分析月份：' + month + '\n用户问题：' + question });
  }

  async function invoke(withTools, tokenBudget) {
    const req = {
      messages,
      maxTokens: tokenBudget,
      temperature: mode === 'report' ? 0.3 : 0.4,
      timeoutMs: timeoutFor(deadline, 22000),
    };
    if (withTools && supportsTools) {
      req.tools = [CLI_TOOL];
      req.toolChoice = 'auto';
    }
    try {
      const res = await callModel(provider, req);
      if (res && res.model) modelUsed = res.model;
      if (res && res.finishReason) finishReason = res.finishReason;
      addUsage(usage, res && res.usage);
      return res;
    } catch (e) {
      if (withTools && supportsTools && isToolUnsupported(e)) {
        supportsTools = false;
        trace.push({ fallback: 'no_tools' });
        const res = await callModel(provider, { ...req, tools: undefined, toolChoice: undefined });
        if (res && res.model) modelUsed = res.model;
        if (res && res.finishReason) finishReason = res.finishReason;
        addUsage(usage, res && res.usage);
        return res;
      }
      throw e;
    }
  }

  let finalText = '';
  let totalToolCalls = 0;
  let lastMsg = null;
  while (rounds < MAX_ROUNDS) {
    if (remainingMs(deadline) <= 1200) throw new ProviderError('AI 分析超时，请稍后重试', 504, 'AGENT_TIMEOUT');
    rounds += 1;
    const res = await invoke(supportsTools, maxTokens || (mode === 'report' ? 1300 : 900));
    const msg = (res && res.message) || {};
    const content = String(msg.content == null ? '' : msg.content);
    const toolCalls = normalizeToolCalls(msg.tool_calls);
    lastMsg = { content, toolCalls };
    if (!toolCalls.length || !supportsTools) {
      finalText = content.trim();
      break;
    }
    // 记录 assistant 的 tool_calls 消息
    const assistantMsg = {
      role: 'assistant',
      content: content ? content : null,
      tool_calls: toolCalls.map(tc => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.function.name, arguments: tc.function.arguments },
      })),
    };
    messages.push(assistantMsg);
    for (let i = 0; i < toolCalls.length; i++) {
      const tc = toolCalls[i];
      let resultStr;
      if (i >= MAX_TOOL_CALLS_PER_ROUND) {
        resultStr = JSON.stringify({ ok: false, error: '单轮最多执行 ' + MAX_TOOL_CALLS_PER_ROUND + ' 个命令，请减少调用', hint: '输入 help 查看命令' });
      } else if (tc.function.name !== 'run_purchase_cli') {
        resultStr = JSON.stringify({ ok: false, error: '未知工具：' + String(tc.function.name).slice(0, 60), hint: '只能使用 run_purchase_cli' });
        trace.push({ tool: String(tc.function.name).slice(0, 60), ok: false });
      } else if (totalToolCalls >= MAX_TOTAL_TOOL_CALLS) {
        resultStr = JSON.stringify({ ok: false, error: '本次已执行命令次数达到上限，请直接基于已有结果作答' });
      } else {
        let command = '';
        try {
          const parsedArgs = JSON.parse(tc.function.arguments || '{}');
          command = parsedArgs && typeof parsedArgs.command === 'string' ? parsedArgs.command : '';
        } catch (e) {
          command = '';
        }
        if (!command) {
          resultStr = JSON.stringify({ ok: false, error: '缺少 command 字符串参数', hint: '示例：{"command":"summary 2026-11"}' });
          trace.push({ command: '', ok: false });
        } else {
          totalToolCalls += 1;
          resultStr = runPurchaseCli(ctx, command);
          let ok = true;
          try { ok = !!JSON.parse(resultStr).ok; } catch (e) {}
          trace.push({ command: String(command).slice(0, 160), ok });
        }
      }
      messages.push({ role: 'tool', tool_call_id: tc.id, content: resultStr });
    }
  }

  if (!finalText && rounds >= MAX_ROUNDS && lastMsg && lastMsg.toolCalls.length) {
    // 达到最大工具轮次，强制基于已有结果收尾（不再给工具）
    if (remainingMs(deadline) <= 1200) throw new ProviderError('AI 分析超时，请稍后重试', 504, 'AGENT_TIMEOUT');
    messages.push({
      role: 'user',
      content: mode === 'report'
        ? '已达到查询轮次上限。请不要再调用工具，直接基于以上已有数据输出最终 JSON 报告。'
        : '已达到查询轮次上限。请不要再调用工具，直接基于以上已有数据回答用户问题。',
    });
    rounds += 1;
    const res = await invoke(false, maxTokens || (mode === 'report' ? 1300 : 900));
    const msg = (res && res.message) || {};
    finalText = String(msg.content == null ? '' : msg.content).trim();
  }

  if (!finalText) {
    throw new ProviderError(
      mode === 'report' ? '模型未返回有效的报告内容，请重试或更换模型' : '模型未返回有效回答，请重试或更换模型',
      502, 'EMPTY_REPLY');
  }
  return {
    text: finalText,
    usage: normalizeUsage(usage),
    toolCalls: trace,
    rounds,
    model: modelUsed || provider.model,
    finishReason,
    supportsTools,
  };
}

function normalizeStringArray(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return [];
  return v.map(x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, maxItems)
    .map(s => s.slice(0, maxLen));
}

function parseReportJson(text) {
  let raw = String(text == null ? '' : text).trim();
  raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let obj = null;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { obj = JSON.parse(raw.slice(start, end + 1)); } catch (x) { obj = null; }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const summary = String(obj.summary == null ? '' : obj.summary).replace(/\s+/g, ' ').trim().slice(0, 1200);
  const categoryAnalysis = Array.isArray(obj.categoryAnalysis)
    ? obj.categoryAnalysis.map(item => {
      if (typeof item === 'string') return { name: '分类', observation: item.trim().slice(0, 400) };
      if (!item || typeof item !== 'object') return null;
      const name = String(item.name == null ? '' : item.name).trim().slice(0, 40);
      const observation = String(item.observation == null ? (item.comment || item.note || '') : item.observation).replace(/\s+/g, ' ').trim().slice(0, 500);
      if (!name && !observation) return null;
      return { name: name || '其他', observation };
    }).filter(Boolean).slice(0, 10)
    : [];
  let budget = '';
  if (typeof obj.budget === 'string') budget = obj.budget.replace(/\s+/g, ' ').trim().slice(0, 1000);
  else if (obj.budget && typeof obj.budget === 'object') budget = JSON.stringify(obj.budget).slice(0, 1000);
  return {
    summary: summary || '本月支出分析已生成。',
    highlights: normalizeStringArray(obj.highlights, 8, 400),
    categoryAnalysis,
    budget,
    risks: normalizeStringArray(obj.risks, 6, 400),
    suggestions: normalizeStringArray(obj.suggestions, 6, 400),
  };
}

async function generateReport(opts) {
  const { provider, ctx, month, callModel, deadlineMs } = opts;
  const run = await runAgent({ provider, ctx, mode: 'report', month, callModel, deadlineMs, maxTokens: 1300 });
  const report = parseReportJson(run.text);
  if (!report) {
    throw new ProviderError('模型未返回有效的报告 JSON，请重试或更换模型', 502, 'REPORT_PARSE_FAILED');
  }
  return {
    report,
    meta: {
      providerId: provider.id,
      providerName: provider.name,
      model: run.model,
      generatedAt: new Date().toISOString(),
      promptVersion: PROMPT_VERSION,
      toolCalls: run.toolCalls,
      usage: run.usage,
      rounds: run.rounds,
    },
  };
}

async function chatAnalysis(opts) {
  const { provider, ctx, month, question, history, callModel, deadlineMs } = opts;
  const q = String(question == null ? '' : question).trim();
  if (!q) throw new ProviderError('问题不能为空', 400, 'EMPTY_QUESTION');
  if (q.length > MAX_QUESTION_CHARS) throw new ProviderError('问题过长（最多 ' + MAX_QUESTION_CHARS + ' 字）', 400, 'QUESTION_TOO_LONG');
  const cleanHistory = sanitizeHistory(history);
  const run = await runAgent({ provider, ctx, mode: 'chat', month, question: q, history: cleanHistory, callModel, deadlineMs, maxTokens: 900 });
  return {
    answer: run.text.slice(0, 6000),
    meta: {
      providerId: provider.id,
      providerName: provider.name,
      model: run.model,
      toolCalls: run.toolCalls,
      usage: run.usage,
      rounds: run.rounds,
    },
  };
}

module.exports = {
  PROMPT_VERSION,
  CLI_TOOL,
  MAX_ROUNDS,
  MAX_TOTAL_TOOL_CALLS,
  MAX_HISTORY_MESSAGES,
  MAX_QUESTION_CHARS,
  sanitizeHistory,
  runAgent,
  parseReportJson,
  generateReport,
  chatAnalysis,
};
