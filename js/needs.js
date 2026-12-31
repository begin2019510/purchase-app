// needs.js - 采购两级模型前端（需求 / 供应商 / 子采购单）PURCHASE-REDESIGN §4
// 加载顺序：expense.js 之后、items.js 之前。
// openDetailModal / closeDetailModal 是 project.js、todomodule.js 的对外入口，函数名不可改。
let needsList = [];
// 记账口径（全站唯一）：仅这三种状态的子单计入预算/统计/项目花费
const ACTIVE_BUY_STATUS = ['已下单', '已到', '已归档'];
const NEED_DEFAULT_DIMS = [
  { key: 'price', label: '价格', weight: 3 },
  { key: 'feature', label: '功能', weight: 2 },
  { key: 'design', label: '颜值', weight: 1 },
  { key: 'quality', label: '质量口碑', weight: 2 },
  { key: 'service', label: '售后', weight: 1 },
];
// 子单状态 → 可执行动作（与服务端 ORDER_TRANSITIONS 一致）
const NEED_ORDER_FLOW = {
  '待下单': [{ to: '已下单', label: '🛒 提交下单', cls: 'g' }, { to: '已取消', label: '✗ 取消单', cls: 'r' }],
  '已下单': [{ to: '已到', label: '📦 确认收货', cls: 'g' }, { to: '已退', label: '↩️ 退货', cls: 'r' }, { to: '已取消', label: '✗ 取消', cls: 'm' }],
  '已到': [{ to: '已归档', label: '🗄️ 归档', cls: 'p' }, { to: '已退', label: '↩️ 退货', cls: 'r' }, { to: '已取消', label: '✗ 取消', cls: 'm' }],
  // 退货后不能再归档：归档属于「已入账」口径，会把退货金额重新算进预算/统计
  '已退': [{ to: '已取消', label: '✗ 取消/关闭', cls: 'm' }],
  '已归档': [], '已取消': [],
};

function isActiveBuy(s) { return ACTIVE_BUY_STATUS.indexOf(String(s || '')) >= 0; }
// 特殊预算子单：金额由特殊预算台账管理，不进入一般预算/统计口径（v3.2.3）
function isSpecialOrder(o) {
  return !!o && (o['特殊预算'] === '1' || o['特殊预算'] === 1 || o['特殊预算'] === true || o.budget_type === 'special');
}
function findNeed(id) { id = String(id || ''); return (needsList || []).find(n => String(n.id) === id) || null; }
function fmtY(n) { return '¥' + (Number(n) || 0).toFixed(2); }
function todayBJ() { return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); }
function thisMonthBJ() { try { return getThisMonth(); } catch (e) { return todayBJ().slice(0, 7); } }
// 购买日期 → 分期开始月（YYYY-MM，东八区）；缺省回落到当前月
function needMonthOf(v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    try { return new Date(v + 8 * 3600000).toISOString().slice(0, 7); } catch (e) { return thisMonthBJ(); }
  }
  const m = /^(\d{4}-\d{2})/.exec(String(v || ''));
  return m ? m[1] : thisMonthBJ();
}
// kv: 引用 → 可展示 URL
// ===== Purchase Image Upload =====
var purchaseImageData = {};
function handlePurchaseImage(input, prefix) {
  var file = input.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function(e) {
    var img = new Image();
    img.onload = function() {
      var canvas = document.createElement('canvas');
      var MAX = 1600;
      var w = img.width, h = img.height;
      if (w > MAX || h > MAX) {
        if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
        else { w = Math.round(w * MAX / h); h = MAX; }
      }
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      purchaseImageData[prefix] = canvas.toDataURL('image/jpeg', 0.92);
      var preview = document.getElementById(prefix + 'ImagePreview');
      var wrap = document.getElementById(prefix + 'ImageWrap');
      var sizeInfo = document.getElementById(prefix + 'ImageSize');
      if (preview) preview.src = purchaseImageData[prefix];
      if (wrap) wrap.style.display = 'block';
      if (sizeInfo) { var kb = Math.round(purchaseImageData[prefix].length * 0.75 / 1024); sizeInfo.textContent = kb + 'KB'; }
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}
function needImgSrc(ref) {
  if (!ref || String(ref).startsWith('{')) return '';
  if (String(ref).startsWith('kv:')) return API_BASE + '/api/images?key=' + encodeURIComponent(String(ref).slice(3)) + '&token=' + encodeURIComponent(getPin());
  return String(ref);
}
function needBudgetText(n) {
  const a = n['预算下限'], b = n['预算上限'];
  // 3.0.43：迁移前的老记录本来就没有预算字段，不显示「预算待定」以免像出问题
  if (a == null && b == null) return n && n['历史'] === '1' ? '历史记录' : '预算待定';
  if (a != null && b != null) return a === b ? '¥' + Number(a) : '¥' + Number(a) + '-' + Number(b);
  return '¥' + Number(a != null ? a : b);
}
// 需求入账合计（ACTIVE_BUY 子单：实付 × 数量）
function needSpend(n) {
  return (n.orders || []).reduce(function (s, o) {
    if (!isActiveBuy(o['状态']) || isSpecialOrder(o)) return s;
    return s + (Number(o['实付']) || 0) * (Number(o['数量']) || 1);
  }, 0);
}

// ===== 虚拟商品聚合与月度审计（v3.2.9）=====
// 采购页把 API/云服务/会员/软件等小额虚拟采购收进一个文件夹，按子单逐笔按月审计。
// 口径与 needSpend 完全一致：仅 ACTIVE_BUY 且非特殊预算的「实付 × 数量」计入合计。
const VIRTUAL_CATEGORIES = ['API', '云服务', '会员', '软件'];
// 这些平台名只是「购买渠道」，不能当服务商；遇到时往供应商名/需求名里找
const VIRTUAL_GENERIC_PLATFORMS = [
  '', '其他', 'other', '京东', '淘宝', '天猫', '拼多多', '抖音', '超市',
  '线下', '实体店', '官方', '官网', '待定', '暂无', '未知',
];
// 已知虚拟服务商：既是识别依据，也是分组/筛选的规范名
const VIRTUAL_VENDOR_ALIASES = [
  { name: 'MiMo', keys: ['mimo', 'xiaomimimo', '小米mimo', '小米 mimo'] },
  { name: 'DeepSeek', keys: ['deepseek', '深度求索'] },
  { name: '阿里云', keys: ['阿里云', 'aliyun', 'alibaba cloud', '阿里千问', '通义千问', 'qwen'] },
  { name: '腾讯云', keys: ['腾讯云', 'tencentcloud', 'qcloud'] },
  { name: 'OpenAI', keys: ['openai', 'chatgpt'] },
  { name: 'Anthropic', keys: ['anthropic', 'claude'] },
  { name: 'Gemini', keys: ['gemini', 'google ai', '谷歌ai'] },
  { name: 'AWS', keys: ['aws', 'amazon web services', '亚马逊云'] },
  { name: '夸克', keys: ['夸克', 'quark'] },
  { name: '硅基流动', keys: ['硅基流动', 'siliconflow', 'silicon flow'] },
  { name: 'OpenRouter', keys: ['openrouter'] },
  { name: '智谱', keys: ['智谱', 'zhipu', 'glm'] },
  { name: 'Kimi', keys: ['kimi', 'moonshot', '月之暗面'] },
  { name: '华为云', keys: ['华为云', 'huaweicloud'] },
  { name: '百度智能云', keys: ['百度智能云', '百度云', 'baidu cloud'] },
  { name: '火山引擎', keys: ['火山引擎', 'volcengine'] },
  { name: '讯飞', keys: ['讯飞', 'iflytek'] },
];

function _vgNorm(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, ' ');
}
function _vgAscii(ch) { return /[a-z0-9]/.test(ch || ''); }
// anywhere=false：平台/词组开头匹配；anywhere=true：供应商名里任意位置命中，但 ASCII 词需边界
function _vgAliasFor(text, anywhere) {
  const t = _vgNorm(text);
  if (!t) return '';
  for (let i = 0; i < VIRTUAL_VENDOR_ALIASES.length; i++) {
    const item = VIRTUAL_VENDOR_ALIASES[i];
    for (let j = 0; j < item.keys.length; j++) {
      const key = _vgNorm(item.keys[j]);
      if (!key) continue;
      if (!anywhere) {
        if (t === key) return item.name;
        if (t.indexOf(key) === 0) {
          const after = t.charAt(key.length);
          // ASCII 别名必须以非字母数字结尾（aws 不能命中 awsome）
          if (!_vgAscii(key.charAt(key.length - 1)) || !_vgAscii(after)) return item.name;
        }
        continue;
      }
      let from = 0, hit = -1;
      while ((hit = t.indexOf(key, from)) >= 0) {
        const before = hit > 0 ? t.charAt(hit - 1) : '';
        const after = t.charAt(hit + key.length);
        if ((!_vgAscii(key.charAt(0)) || !_vgAscii(before))
          && (!_vgAscii(key.charAt(key.length - 1)) || !_vgAscii(after))) {
          return item.name;
        }
        from = hit + 1;
      }
    }
  }
  return '';
}
function _vgIsVirtualCategory(c) {
  const t = _vgNorm(c);
  return VIRTUAL_CATEGORIES.some(function (x) { return _vgNorm(x) === t; });
}
function _vgFlag(n) { return !!n && (n['虚拟'] === '1' || n['虚拟'] === 1 || n['虚拟'] === true); }
function _vgGenericPlatform(p) { return VIRTUAL_GENERIC_PLATFORMS.indexOf(_vgNorm(p)) >= 0; }

// 虚拟需求识别：显式标记 → 分类 → 供应商平台命中 → 供应商名命中。
// 不扫需求名，避免把「阿里云联名水杯」这类实体采购误折叠。
function isVirtualNeed(n) {
  if (!n) return false;
  if (_vgFlag(n)) return true;
  if (_vgIsVirtualCategory(n['分类'])) return true;
  const sups = n.suppliers || [];
  for (let i = 0; i < sups.length; i++) {
    if (_vgAliasFor(sups[i] && sups[i]['平台'], false)) return true;
    if (_vgAliasFor(sups[i] && sups[i]['谁'], true)) return true;
  }
  return false;
}

// 与 needSpend 同口径的单笔金额
function virtualOrderAmount(o) {
  if (!o || !isActiveBuy(o['状态']) || isSpecialOrder(o)) return 0;
  return (Number(o['实付']) || 0) * (Number(o['数量']) || 1);
}

function _vgSupplierOf(n, o) {
  const sups = (n && n.suppliers) || [];
  function byId(id) {
    if (id == null || id === '') return null;
    for (let i = 0; i < sups.length; i++) { if (String(sups[i].id) === String(id)) return sups[i]; }
    return null;
  }
  let s = o ? byId(o.supplierId) : null;
  if (!s && n) {
    const ids = Array.isArray(n['定点供应商IDs']) ? n['定点供应商IDs'] : [];
    s = byId(n['定点供应商ID']) || byId(ids[0]) || sups[0] || null;
  }
  return s;
}
function _vgMeaningfulName(name) {
  const t = _vgNorm(name);
  if (!t || t.length > 40) return '';
  const bad = ['api', 'api充值', '商家', '店铺', '官方', '官方旗舰店', '其他', '未知', '无', '-', '—'];
  return bad.indexOf(t) >= 0 ? '' : String(name).trim();
}
// 服务商规范名：平台 > 供应商名别名 > 需求名别名 > 供应商名 > 其他
function virtualVendorFor(n, o) {
  const s = _vgSupplierOf(n, o);
  const platform = s ? String(s['平台'] || '').trim() : '';
  if (platform && !_vgGenericPlatform(platform)) return _vgAliasFor(platform, false) || platform;
  let v = _vgAliasFor(s && s['谁'], true);
  if (!v) v = _vgAliasFor(n && n['名称'], true);
  if (!v) v = _vgMeaningfulName(s && s['谁']);
  return v || '其他';
}

// 北京时间安全的日期拆分：数字毫秒 / ISO 带时区 / 纯日期字符串
function virtualDateInfo(v) {
  const bad = { ym: '未设置日期', md: '', sort: -Infinity };
  if (v == null || v === '') return bad;
  function fromMs(ms) {
    const dt = new Date(ms + 8 * 3600000);
    if (isNaN(dt.getTime())) return null;
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }
  let parts = null;
  if (typeof v === 'number' && isFinite(v)) {
    parts = fromMs(v);
  } else {
    const s = String(v).trim();
    if (!s) return bad;
    if (/^\d{10,13}$/.test(s)) {
      parts = fromMs(s.length === 10 ? Number(s) * 1000 : Number(s));
    } else if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s) && /^\d{4}-/.test(s)) {
      parts = fromMs(Date.parse(s));
    } else {
      // 后端格式是「YYYY-MM-DD HH:mm」的北京时间，直接取日期，避免本地时区二次换算
      const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]|$)/.exec(s);
      if (m) parts = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
    }
  }
  if (!parts || !parts.y || !parts.m || !parts.d) return bad;
  const pad = function (x) { return String(x).padStart(2, '0'); };
  return {
    ym: parts.y + '-' + pad(parts.m),
    md: pad(parts.m) + '-' + pad(parts.d),
    sort: Date.UTC(parts.y, parts.m - 1, parts.d),
  };
}

function _vgRowCmp(a, b) {
  const am = a.ym === '未设置日期', bm = b.ym === '未设置日期';
  if (am !== bm) return am ? 1 : -1;
  if (a.ym !== b.ym) return String(b.ym).localeCompare(String(a.ym));
  if (b.sort !== a.sort) return b.sort - a.sort;
  return String(a.name).localeCompare(String(b.name))
    || String(a.orderId).localeCompare(String(b.orderId))
    || String(a.needId).localeCompare(String(b.needId));
}

// 每个子单一行（无子单需求给一条合成行），月份取购买日期（东八区）
function buildVirtualAuditRows(vNeeds) {
  const rows = [];
  (vNeeds || []).forEach(function (n) {
    if (!n) return;
    const orders = n.orders || [];
    const base = {
      needId: String(n.id || ''),
      name: n['名称'] || '',
      category: n['分类'] || '',
      note: n['备注'] || '',
    };
    if (!orders.length) {
      const di = virtualDateInfo(n['创建时间']);
      rows.push({
        needId: base.needId, orderId: '',
        name: base.name, category: base.category, note: base.note,
        vendor: virtualVendorFor(n, null),
        amount: 0, counted: false,
        status: n['状态'] || '', special: false, synthetic: true,
        ym: di.ym, dateLabel: di.md, sort: di.sort,
      });
      return;
    }
    orders.forEach(function (o) {
      if (!o) return;
      const di = virtualDateInfo(o['日期'] != null ? o['日期'] : (o['创建时间'] || n['创建时间']));
      const counted = isActiveBuy(o['状态']) && !isSpecialOrder(o);
      rows.push({
        needId: base.needId, orderId: String(o.id || ''),
        name: base.name, category: base.category,
        note: String(o['备注'] || base.note || ''),
        vendor: virtualVendorFor(n, o),
        amount: counted ? virtualOrderAmount(o) : 0,
        counted: counted,
        status: o['状态'] || '',
        special: isSpecialOrder(o),
        synthetic: false,
        ym: di.ym, dateLabel: di.md, sort: di.sort,
      });
    });
  });
  rows.sort(_vgRowCmp);
  return rows;
}

// 月度汇总：count/amount 只统计 counted 行；只有未计入行的月份也保留，明细仍可看
function summarizeVirtualAudit(rows) {
  const byMonth = {};
  (rows || []).forEach(function (r) {
    if (!byMonth[r.ym]) byMonth[r.ym] = { month: r.ym, count: 0, amount: 0, rows: [], vendorMap: {} };
    const g = byMonth[r.ym];
    g.rows.push(r);
    if (!r.counted) return;
    g.count += 1;
    g.amount += r.amount;
    if (!g.vendorMap[r.vendor]) g.vendorMap[r.vendor] = { vendor: r.vendor, count: 0, amount: 0 };
    g.vendorMap[r.vendor].count += 1;
    g.vendorMap[r.vendor].amount += r.amount;
  });
  const out = Object.keys(byMonth).map(function (k) {
    const g = byMonth[k];
    const vendors = Object.keys(g.vendorMap).map(function (v) { return g.vendorMap[v]; });
    vendors.sort(function (a, b) { return b.amount - a.amount || String(a.vendor).localeCompare(String(b.vendor)); });
    return { month: g.month, count: g.count, amount: g.amount, rows: g.rows, vendors: vendors };
  });
  out.sort(function (a, b) {
    const am = a.month === '未设置日期', bm = b.month === '未设置日期';
    if (am !== bm) return am ? 1 : -1;
    return String(b.month).localeCompare(String(a.month));
  });
  return out;
}

// 服务商筛选选项（含只有未计入行的服务商，金额 0）
function virtualVendorOptions(rows) {
  const map = {};
  (rows || []).forEach(function (r) {
    if (!map[r.vendor]) map[r.vendor] = { vendor: r.vendor, count: 0, amount: 0, rows: [] };
    const v = map[r.vendor];
    v.rows.push(r);
    if (r.counted) { v.count += 1; v.amount += r.amount; }
  });
  return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
    return b.amount - a.amount || b.count - a.count || String(a.vendor).localeCompare(String(b.vendor));
  });
}
function virtualAuditTotal(rows) {
  return (rows || []).reduce(function (s, r) { return s + (r.counted ? r.amount : 0); }, 0);
}
function virtualAuditCount(rows) {
  return (rows || []).reduce(function (s, r) { return s + (r.counted ? 1 : 0); }, 0);
}
// 加权总分（与服务端 weightedTotal 同口径）：未打分维度分子按 0、权重仍进分母
function supplierWeightedTotal(dims, scores) {
  const d = Array.isArray(dims) && dims.length ? dims : NEED_DEFAULT_DIMS;
  const s = scores && typeof scores === 'object' ? scores : {};
  let num = 0, den = 0;
  for (const dim of d) {
    const w = Number(dim.weight) || 0;
    if (w <= 0) continue;
    den += w;
    const sc = Number(s[dim.key]);
    if (Number.isFinite(sc) && sc >= 1 && sc <= 5) num += sc * w;
  }
  if (den <= 0) return 0;
  return Math.round((num / den) * 100) / 100;
}
function needDims(n) {
  const d = n && Array.isArray(n['维度']) && n['维度'].length ? n['维度'] : NEED_DEFAULT_DIMS;
  return d;
}

// ===== /api/needs 专用请求（路径参数路由；非 JSON 响应标记 _http 供时序兜底判断）=====
async function needsApi(method, path, body) {
  const url = API_BASE + '/api' + path;
  const opts = { method: method, headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + getPin() } };
  if (body !== undefined && method !== 'GET') opts.body = JSON.stringify(body);
  try {
    let r = await fetch(url, opts);
    if (r.status === 401) {
      const newToken = await refreshAccessToken();
      if (newToken) { opts.headers['Authorization'] = 'Bearer ' + newToken; r = await fetch(url, opts); }
      if (r.status === 401) {
        if (typeof clearTokens === 'function') clearTokens();
        if (typeof setAuthLocked === 'function') setAuthLocked(true);
        return { error: '会话已过期，请重新登录', _http: 401 };
      }
    }
    let data = null;
    try { data = await r.json(); } catch (e) { data = null; }
    if (data === null || typeof data !== 'object') return { error: '服务响应异常（HTTP ' + r.status + '）', _http: r.status };
    if (!Array.isArray(data)) data._http = r.status;
    return data;
  } catch (e) {
    return { error: '网络错误，请重试', _net: 1 };
  }
}
// 该端点是否「不存在」（旧 server 未部署 / 飞书后端 501 / 后端 502）→ 调用方走旧接口兜底
function needEndpointMissing(r) {
  return !r || (r.error && (r._http === 404 || r._http === 405 || r._http === 501 || r._http === 502));
}

async function loadNeeds() {
  const r = await needsApi('GET', '/needs');
  return Array.isArray(r) ? r : null;
}

// ===== 旧 /api/items 行 → 伪需求（新前端 + 旧 server 的部署时序兜底）=====
// 状态映射与服务端 legacyToNeedStatus 一致；有一条正式子单使 orderRows 口径正确
function needsFromItems(rows) {
  const out = [];
  (rows || []).forEach(function (it, i) {
    const st = it['状态'] || '待评估';
    const needStatus = st === '待评估' ? '对比中' : st === '已取消' ? '已取消' : st === '已归档' ? '已完成' : '已定点';
    let bmin = null, bmax = null;
    const br = String(it['预算区间'] || '').trim();
    const m = /^(\d+(?:\.\d+)?)\s*[-~～—]\s*(\d+(?:\.\d+)?)$/.exec(br);
    if (m) { bmin = Number(m[1]); bmax = Number(m[2]); }
    else if (br) { const n = Number(br); if (Number.isFinite(n)) { bmin = n; bmax = n; } }
    const id = String(it.id || ('rec_fb' + i));
    const num = String(id).replace(/^rec_/, '') || String(i);
    const price = Number(it['单价']) || 0;
    const platform = it['平台'] || '';
    const suppliers = [], orders = [];
    if (platform || price > 0) {
      suppliers.push({
        id: 'rec_s' + num, needId: id,
        '谁': platform || '商家', '平台': platform, '报价': price, '图片': '',
        '优点': '', '缺点': '', '备注': '', '打分': {}, '排序': 0,
      });
    }
    if (st !== '待评估') {
      const os = (st === '待审批' || st === '已审批') ? '待下单' : st;
      orders.push({
        id: 'rec_o' + num, needId: id, supplierId: suppliers.length ? ('rec_s' + num) : '', role: 'formal',
        '数量': Number(it['数量']) || 1, '实付': price, '状态': os,
        '分期期数': Number(it['分期期数']) || 0, '分期金额': Number(it['分期金额']) || 0,
        '分期开始月': it['分期开始月'] || '', '分期已还': Number(it['分期已还']) || 0,
        '日期': it['日期'] != null && it['日期'] !== '' ? Number(it['日期']) : null,
        '图片': it['图片'] || '', '备注': it['备注'] || '', '极速': it['极速'] || '',
        '特殊预算': it['特殊预算'] || '', '特殊审批ID': it['特殊审批ID'] || '',
        '创建时间': it['创建时间'] || '', '审批时间': it['审批时间'] || '', '下单时间': it['下单时间'] || '',
        '到货时间': it['到货时间'] || '', '归档时间': it['归档时间'] || '',
      });
    }
    const winner = (needStatus === '对比中') ? '' : (suppliers.length ? suppliers[0].id : '');
    out.push({
      id: id,
      '名称': it['商品名称'] || '', '分类': it['分类'] || '其他',
      '预算下限': bmin, '预算上限': bmax,
      '状态': needStatus,
      '维度': NEED_DEFAULT_DIMS.map(d => ({ key: d.key, label: d.label, weight: d.weight })),
      '定点供应商ID': winner,
      '定点供应商IDs': winner ? [winner] : [],
      '项目ID': it['项目ID'] || '', '阶段': it['阶段'] != null && it['阶段'] !== '' ? Number(it['阶段']) : null,
      '虚拟': it['虚拟'] === '1' ? '1' : '', '极速': it['极速'] === '1' ? '1' : '',
      '取消原因': it['取消原因'] || '', '定点时间': '',
      '创建时间': it['创建时间'] || '',
      suppliers: suppliers, orders: orders,
    });
  });
  return out;
}

// ===== needsList → 旧 item 形态行（预算/统计复用；全部子单，由调用方按 ACTIVE_BUY 过滤）=====
function orderRows() {
  const out = [];
  (needsList || []).forEach(function (n) {
    const supMap = {};
    (n.suppliers || []).forEach(function (s) { supMap[s.id] = s; });
    (n.orders || []).forEach(function (o) {
      if (isSpecialOrder(o)) return; // 特殊预算单不进一般预算/统计
      const s = supMap[o.supplierId];
      out.push({
        id: o.id, _needId: n.id, _order: o, _role: o.role,
        '商品名称': n['名称'], '分类': n['分类'], '平台': s ? (s['平台'] || s['谁']) : '',
        '单价': Number(o['实付']) || 0, '数量': Number(o['数量']) || 1, '状态': o['状态'],
        '日期': o['日期'], '备注': o['备注'], '图片': o['图片'],
        '分期期数': o['分期期数'], '分期金额': o['分期金额'],
        '分期开始月': o['分期开始月'], '分期已还': o['分期已还'],
        '项目ID': n['项目ID'], '阶段': n['阶段'], '虚拟': n['虚拟'],
        '极速': o['极速'] || n['极速'], '创建时间': o['创建时间'] || n['创建时间'],
        '特殊预算': o['特殊预算'] || '', '特殊审批ID': o['特殊审批ID'] || '',
      });
    });
  });
  return out;
}

// 刷新 needs+items（+待办/项目账），可选重开需求详情
// forceOpen=true 用于「新建需求后进详情」；否则仅在操作发起时详情本来就开着才重开，
// 避免用户等待请求期间主动关掉详情后被强制弹回。
async function needRefresh(detailId, forceOpen) {
  const wasOpen = !!(document.getElementById('detailOverlay') || {}).classList
    && document.getElementById('detailOverlay').classList.contains('active');
  try {
    const r = await loadNeeds();
    if (Array.isArray(r)) { needsList = r; setCachedData('needs', r); }
  } catch (e) { /* 保持现值 */ }
  try {
    const its = await api('GET');
    if (Array.isArray(its)) { items = its; setCachedData('items', its); }
  } catch (e) { /* items 兼容行可缺失 */ }
  try { if (typeof loadTodos === 'function') loadTodos().then(function () { try { renderTodo(); } catch (e) {} }).catch(function () {}); } catch (e) {}
  try { if (typeof refreshProjectsAfterLinkedMoney === 'function') refreshProjectsAfterLinkedMoney(); } catch (e) {}
  try { render(); } catch (e) {}
  if (detailId) {
    const n = findNeed(detailId);
    if (n) { if (wasOpen || forceOpen) openDetailModal(detailId); }
    else { closeDetailModal(); toast('需求已删除'); }
  }
}

// ============================================================
// 需求详情（#detailOverlay）
// ============================================================
function openDetailModal(id) {
  const n = findNeed(id);
  if (!n) { toast('未找到该需求'); return; }
  const needId = String(n.id);
  const st = n['状态'] || '对比中';
  const dims = needDims(n);
  const sups = n.suppliers || [];
  const ords = n.orders || [];
  const pinnedIds = Array.isArray(n['定点供应商IDs']) && n['定点供应商IDs'].length
    ? n['定点供应商IDs']
    : (n['定点供应商ID'] ? [n['定点供应商ID']] : []);
  const winnerId = pinnedIds.length ? pinnedIds[0] : (n['定点供应商ID'] || '');
  const isCompare = st === '对比中';
  const winner = winnerId ? (sups.find(s => s.id === winnerId) || null) : null;
  const formals = ords.filter(o => o.role === 'formal');
  const formal = formals.find(o => o.supplierId === winnerId) || formals[0] || null;
  const booked = formals.reduce(function (sum, o) {
    // 特殊预算单金额归特殊预算台账，不再计入一般需求「已入账」，与 needSpend/orderRows 同口径。
    if (!isActiveBuy(o['状态']) || isSpecialOrder(o)) return sum;
    return sum + (Number(o['实付']) || 0) * (Number(o['数量']) || 1);
  }, 0);
  const trials = ords.filter(o => o.role === 'trial');

  let html = '<div class="detail-header">';
  html += '<div class="detail-title">' + (n['极速'] === '1' ? '<span class="quick-badge" style="position:static;display:inline-block;margin-right:6px;vertical-align:2px">极速免审</span>' : '')
    + (n['虚拟'] === '1' ? '<span class="virtual-badge" style="position:static;display:inline-block;margin-right:6px;vertical-align:2px">虚拟商品</span>' : '')
    + esc(n['名称'] || '') + '</div>';
  html += '<div class="detail-price">' + esc(needBudgetText(n)) + (booked > 0 ? ' <span style="font-size:13px;color:var(--muted);font-weight:400">已入账 ' + fmtY(booked) + '</span>' : '') + '</div>';
  html += '<div class="detail-meta"><span class="badge badge-' + escAttr(st) + '">' + esc(st) + '</span>'
    + '<span class="cat-badge">' + esc(n['分类'] || '其他') + '</span>'
    + (n['历史'] === '1' ? '<span class="cat-badge">历史</span>' : '')
    + (n['创建时间'] ? '<span>📅 ' + esc(n['创建时间']) + '</span>' : '')
    + (n['项目ID'] ? '<span>📁 已关联项目</span>' : '') + '</div>';
  if (st === '已取消' && n['取消原因']) {
    html += '<div style="background:var(--bg);border-radius:10px;padding:10px;margin-top:8px;font-size:13px;border-left:3px solid var(--red)"><div style="font-weight:600;margin-bottom:2px">❌ 取消原因</div><div style="color:var(--muted)">' + esc(n['取消原因']) + '</div></div>';
  }
  // 综合推荐：对比结论（agent/用户代写），优先于逐家优缺点
  const recText = n['综合推荐'] || '';
  const recSupId = n['推荐供应商ID'] || '';
  if (recText) {
    const recSup = recSupId ? (sups.find(function (s) { return s.id === recSupId; }) || null) : null;
    html += '<div class="nd-rec" id="ndRecBanner">'
      + '<div class="nd-rec-title">💡 综合推荐' + (recSup ? ' · <b>' + esc(recSup['谁'] || '') + '</b>' : '') + '</div>'
      + '<div class="nd-rec-body">' + esc(recText).replace(/\n/g, '<br>') + '</div>'
      + '</div>';
  }
  html += '</div>';

  // ===== ① 对比：矩阵 + 供应商卡（已定点且只有一家时折叠成一行）=====
  const collapseCompare = !isCompare && sups.length <= 1;
  html += '<div class="detail-section-title">🔍 供应商对比 <span style="font-weight:400;color:var(--muted);font-size:12px">' + sups.length + ' 家</span></div>';
  if (sups.length === 0) {
    if (isCompare) html += '<div class="nd-hint">还没有供应商，点下方「＋ 添加供应商」开始对比</div>';
  } else if (collapseCompare) {
    const w = winner || sups[0];
    html += '<div class="nd-winner">🎯 已定点 <b>' + esc(w['谁'] || '') + '</b>' + (w['平台'] ? ' · ' + esc(w['平台']) : '') + ' · 报价 ' + fmtY(w['报价'])
      + ' · 总分 ' + supplierWeightedTotal(dims, w['打分']).toFixed(2) + '</div>';
  } else {
    if (sups.length >= 2) {
      html += '<div class="nd-matrix-wrap"><table class="nd-matrix"><tr><th></th>'
        + sups.map(s => '<th' + (pinnedIds.indexOf(s.id) >= 0 ? ' class="win"' : '') + '>' + esc(s['谁'] || '') + '</th>').join('') + '</tr>';
      html += '<tr><td>报价</td>' + sups.map(s => '<td>' + (s['报价'] != null ? fmtY(s['报价']) : '–') + '</td>').join('') + '</tr>';
      dims.forEach(function (d) {
        html += '<tr><td>' + esc(d.label) + ' <em>' + (Number(d.weight) || 1) + '</em></td>'
          + sups.map(s => { const v = Number((s['打分'] || {})[d.key]); return '<td>' + (v >= 1 && v <= 5 ? v : '–') + '</td>'; }).join('') + '</tr>';
      });
      html += '<tr class="nd-total"><td>加权总分</td>'
        + sups.map(s => '<td>' + supplierWeightedTotal(dims, s['打分']).toFixed(2) + '</td>').join('') + '</tr></table></div>';
    }
    sups.forEach(function (s) {
      const sid = String(s.id);
      const scores = s['打分'] || {};
      const activeTrial = trials.find(o => o.supplierId === sid && ['待下单', '已下单', '已到'].indexOf(o['状态']) >= 0);
      const isPinned = pinnedIds.indexOf(sid) >= 0;
      const isRec = !!recSupId && sid === recSupId;
      html += '<div class="nd-sup' + (isPinned ? ' win' : '') + (isRec ? ' rec' : '') + '">';
      html += '<div class="nd-sup-head"><span class="nd-sup-name">' + esc(s['谁'] || '')
        + (isPinned ? ' <span class="badge badge-已定点">定点</span>' : '')
        + (isRec ? ' <span class="badge badge-推荐">推荐</span>' : '') + '</span>'
        + '<span class="nd-sup-meta">' + (s['平台'] ? esc(s['平台']) + ' · ' : '') + (s['报价'] != null ? fmtY(s['报价']) : '') + '</span></div>';
      const img = needImgSrc(s['图片']);
      if (img) html += '<img class="nd-sup-img" src="' + escAttr(img) + '" onclick="showFullscreenImg(this.src)" alt="">';
      if (s['优点']) html += '<div class="nd-sup-line"><b style="color:var(--green)">👍</b> ' + esc(s['优点']) + '</div>';
      if (s['缺点']) html += '<div class="nd-sup-line"><b style="color:var(--red)">👎</b> ' + esc(s['缺点']) + '</div>';
      if (s['备注']) html += '<div class="nd-sup-line" style="color:var(--muted)">💬 ' + esc(s['备注']) + '</div>';
      // 打分（定点后仍可微调）
      html += '<div class="nd-scores">';
      dims.forEach(function (d) {
        const cur = Number(scores[d.key]);
        html += '<div class="nd-score-row"><span class="nd-score-label">' + esc(d.label) + '<em>' + (Number(d.weight) || 1) + '</em></span><span class="nd-score-btns">'
          + [1, 2, 3, 4, 5].map(v => '<button type="button" class="nd-score' + (cur === v ? ' on' : '') + '" onclick="needSetScore(\'' + escAttr(needId) + '\',\'' + escAttr(sid) + '\',\'' + escAttr(d.key) + '\',' + v + ')" aria-label="' + escAttr(d.label) + v + '分">' + v + '</button>').join('')
          + '</span></div>';
      });
      html += '<div class="nd-score-total">加权总分 <b>' + supplierWeightedTotal(dims, scores).toFixed(2) + '</b></div></div>';
      // 操作
      if (isCompare) {
        html += '<div class="nd-actions">';
        if (!activeTrial) html += '<button type="button" class="nd-btn g" onclick="needTrialCreate(\'' + escAttr(needId) + '\',\'' + escAttr(sid) + '\')">📦 下单试用</button>';
        else html += '<span class="nd-chip">试用中 · ' + esc(activeTrial['状态']) + '</span>';
        if (!isPinned) html += '<button type="button" class="nd-btn p" onclick="needDecidePick(\'' + escAttr(needId) + '\',\'' + escAttr(sid) + '\')">🎯 定点这家</button>';
        html += '<button type="button" class="nd-btn r" onclick="needSupplierDelete(\'' + escAttr(needId) + '\',\'' + escAttr(sid) + '\')">🗑️</button>';
        html += '</div>';
      }
      html += '</div>';
    });
  }
  // 添加供应商 / 维度编辑（仅对比中；供应商为 0 家时也必须保留入口）
  if (isCompare) {
    html += '<div class="nd-actions" style="margin-top:10px">'
      + '<button type="button" class="nd-btn m" onclick="needSupplierFormToggle()">＋ 添加供应商</button>'
      + '<button type="button" class="nd-btn m" onclick="needDimsFormToggle()">⚙️ 对比维度</button></div>';
    html += buildSupplierForm(needId);
    html += buildDimsForm(needId, dims);
  }

  // ===== ② 试用子单 =====
  if (trials.length) {
    html += '<div class="detail-section-title">📦 试用单 <span style="font-weight:400;color:var(--muted);font-size:12px">不与正式单冲突，可同时入账</span></div>';
    trials.forEach(function (o) { html += buildOrderCard(n, o, sups); });
  }

  // ===== ③ 定点 / 正式 =====
  html += '<div class="detail-section-title">🎯 定点与正式采购</div>';
  if (st === '对比中') {
    if (!sups.length) {
      html += '<div class="nd-hint">先添加供应商，再来定点</div>';
    } else {
      // 默认选总分最高者
      let best = sups[0], bestScore = -1;
      sups.forEach(function (s) { const t = supplierWeightedTotal(dims, s['打分']); if (t > bestScore) { bestScore = t; best = s; } });
      const bestPromote = trials.find(o => o.supplierId === best.id && ['已下单', '已到'].indexOf(o['状态']) >= 0);
      html += '<div class="nd-form" id="ndDecideForm" data-need-id="' + escAttr(needId) + '">';
      html += '<div class="nd-radio-list">' + sups.map(function (s) {
        return '<label class="nd-radio"><input type="radio" name="decideSup" value="' + escAttr(s.id) + '"' + (s.id === best.id ? ' checked' : '') + ' onchange="needDecideChanged()">'
          + '<span>' + esc(s['谁'] || '') + (s['平台'] ? ' · ' + esc(s['平台']) : '') + ' · ' + fmtY(s['报价'])
          + ' <em>' + supplierWeightedTotal(dims, s['打分']).toFixed(2) + '分</em></span></label>';
      }).join('') + '</div>';
      html += '<div class="form-group"><label>定点方式</label><select id="decideMode" onchange="needDecideModeChanged()">' + buildDecideModeOptions(bestPromote) + '</select></div>';
      html += '<div id="decideNewFields">'
        + '<div class="form-row">'
        + '<div class="form-group" style="flex:1"><label>数量</label><input id="decideQty" type="number" min="1" value="1"></div>'
        + '<div class="form-group" style="flex:1"><label>实付单价（元）</label><input id="decidePrice" type="number" step="0.01" min="0" value="' + (best['报价'] != null ? Number(best['报价']) : '') + '"></div>'
        + '</div>'
        + '<div class="form-row">'
        + '<div class="form-group" style="flex:1"><label>日期</label><input id="decideDate" type="date" value="' + todayBJ() + '"></div>'
        + '<div class="form-group" style="flex:1"><label>📦 分期期数</label><input id="decideInst" type="number" min="0" max="120" placeholder="0=不分期"></div>'
        + '</div>'
        + '<div class="form-group"><label>备注</label><input id="decideNote" placeholder="选填"></div>'
        + '</div>';
      html += '<label class="nd-check"><input type="checkbox" id="decideRetire" checked> 落选的试用单自动退货</label>';
      html += '<div class="nd-actions"><button type="button" class="nd-btn p" onclick="needDecide(\'' + escAttr(needId) + '\')">🎯 确认定点</button></div>';
      html += '</div>';
    }
  } else if (st === '已定点') {
    // 多定点：每家一张正式单，逐张展示；未下单的可单独回退这一家
    if (formals.length) {
      html += '<div class="nd-winner">🎯 已定点 <b>' + formals.length + ' 家</b>'
        + (n['定点时间'] ? ' · <span style="color:var(--muted)">' + esc(n['定点时间']) + '</span>' : '') + '</div>';
      formals.forEach(function (f) {
        html += buildOrderCard(n, f, sups, true);
        if (f['状态'] === '待下单') {
          html += '<div class="nd-actions"><button type="button" class="nd-btn m" onclick="needUndecided(\'' + escAttr(needId) + '\',\'' + escAttr(String(f.supplierId || '')) + '\')">↩️ 回退这家定点</button></div>';
        }
      });
    } else if (winner) {
      // 正式单缺失（回退定点边缘态）→ 补建
      html += '<div class="nd-form">'
        + '<div class="form-row">'
        + '<div class="form-group" style="flex:1"><label>数量</label><input id="fcQty" type="number" min="1" value="1"></div>'
        + '<div class="form-group" style="flex:1"><label>实付单价（元）</label><input id="fcPrice" type="number" step="0.01" min="0" value="' + (winner['报价'] != null ? Number(winner['报价']) : '') + '"></div>'
        + '</div>'
        + '<div class="form-group"><label>日期</label><input id="fcDate" type="date" value="' + todayBJ() + '"></div>'
        + '<div class="nd-actions"><button type="button" class="nd-btn p" onclick="needFormalCreate(\'' + escAttr(needId) + '\',\'' + escAttr(winnerId) + '\')">🛒 创建正式单</button>'
        + '<button type="button" class="nd-btn m" onclick="needUndecided(\'' + escAttr(needId) + '\',\'' + escAttr(winnerId) + '\')">↩️ 回退定点</button></div></div>';
    }
    // 还有没定点的供应商 → 可追加定点（买衣服两家都合适就各买一件）
    const unpinned = sups.filter(function (s) { return pinnedIds.indexOf(s.id) < 0; });
    if (unpinned.length) {
      const first = unpinned[0];
      const firstPromo = trials.find(o => o.supplierId === first.id && ['已下单', '已到'].indexOf(o['状态']) >= 0);
      html += '<div class="nd-actions" style="margin-top:10px"><button type="button" class="nd-btn m" onclick="needDecideAddFormToggle()">＋ 再定点一家</button></div>';
      html += '<div class="nd-form" id="ndDecideAddForm" data-need-id="' + escAttr(needId) + '" style="display:none">';
      html += '<div class="nd-radio-list">' + unpinned.map(function (s, i) {
        return '<label class="nd-radio"><input type="radio" name="decideAddSup" value="' + escAttr(s.id) + '"' + (i === 0 ? ' checked' : '') + ' onchange="needDecideAddChanged()">'
          + '<span>' + esc(s['谁'] || '') + (s['平台'] ? ' · ' + esc(s['平台']) : '') + ' · ' + fmtY(s['报价'])
          + ' <em>' + supplierWeightedTotal(dims, s['打分']).toFixed(2) + '分</em></span></label>';
      }).join('') + '</div>';
      html += '<div class="form-group"><label>定点方式</label><select id="decideAddMode" onchange="needDecideAddModeChanged()">' + buildDecideModeOptions(firstPromo) + '</select></div>';
      html += '<div id="decideAddNewFields">'
        + '<div class="form-row">'
        + '<div class="form-group" style="flex:1"><label>数量</label><input id="decideAddQty" type="number" min="1" value="1"></div>'
        + '<div class="form-group" style="flex:1"><label>实付单价（元）</label><input id="decideAddPrice" type="number" step="0.01" min="0" value="' + (first['报价'] != null ? Number(first['报价']) : '') + '"></div>'
        + '</div>'
        + '<div class="form-row">'
        + '<div class="form-group" style="flex:1"><label>日期</label><input id="decideAddDate" type="date" value="' + todayBJ() + '"></div>'
        + '<div class="form-group" style="flex:1"><label>📦 分期期数</label><input id="decideAddInst" type="number" min="0" max="120" placeholder="0=不分期"></div>'
        + '</div>'
        + '<div class="form-group"><label>备注</label><input id="decideAddNote" placeholder="选填"></div>'
        + '</div>';
      html += '<div class="nd-actions"><button type="button" class="nd-btn p" onclick="needDecideAdd(\'' + escAttr(needId) + '\')">🎯 确认追加定点</button></div></div>';
    }
    // 已定点后也可以补录新供应商，再追加定点
    html += '<div class="nd-actions" style="margin-top:10px"><button type="button" class="nd-btn m" onclick="needSupplierFormToggle()">＋ 添加供应商</button></div>';
    html += buildSupplierForm(needId);
  } else if (st === '已完成') {
    html += '<div class="nd-winner done">✅ 需求已完成'
      + (formals.length ? ' · 正式单 ' + formals.length + ' 张' : '')
      + (booked > 0 ? ' · 已入账 ' + fmtY(booked) : '') + '</div>';
  } else if (st === '已取消') {
    html += '<div class="nd-winner cancelled">🚫 需求已取消</div>';
  }

  // ===== footer =====
  html += '<div class="nd-actions" style="margin-top:16px">';
  if (typeof aixIsAdmin === 'function' && aixIsAdmin()) {
    html += '<button type="button" class="nd-btn m" onclick="openAiReview(\'need\',\'' + escAttr(needId) + '\')">🤖 AI 评审</button>';
  }
  if (st === '对比中' || st === '已定点') {
    html += '<button type="button" class="nd-btn m" onclick="closeDetailModal();openNeedEdit(\'' + escAttr(needId) + '\')">✏️ 编辑需求</button>';
    html += '<button type="button" class="nd-btn r" onclick="needCancel(\'' + escAttr(needId) + '\')">❌ 取消需求</button>';
  }
  html += '<button type="button" class="nd-btn r" onclick="deleteNeed(\'' + escAttr(needId) + '\')">🗑️ 删除</button>';
  html += '</div>';

  document.getElementById('detailContent').innerHTML = html;
  document.getElementById('detailOverlay').classList.add('active');
  // 定点方式默认可能是「试用转正」，首渲染即隐藏新建正式单字段，避免填写后被忽略
  try { needDecideModeChanged(); } catch (e) {}
  try { needDecideAddModeChanged(); } catch (e) {}
}
function closeDetailModal() { const el = document.getElementById('detailOverlay'); if (el) el.classList.remove('active'); }

function buildDecideModeOptions(promotableTrial) {
  let h = '<option value="new">新建正式单</option>';
  if (promotableTrial) h = '<option value="promote">试用转正（不重复记账）</option>' + h;
  return h;
}
// 换定点候选时联动模式选项与默认报价
function needDecideChanged() {
  const n = findNeed(_decideNeedId()); if (!n) return;
  const sid = (document.querySelector('input[name="decideSup"]:checked') || {}).value;
  const s = (n.suppliers || []).find(x => x.id === sid);
  const promo = (n.orders || []).find(o => o.role === 'trial' && o.supplierId === sid && ['已下单', '已到'].indexOf(o['状态']) >= 0);
  const sel = document.getElementById('decideMode');
  if (sel) sel.innerHTML = buildDecideModeOptions(promo);
  const priceEl = document.getElementById('decidePrice');
  if (priceEl && s && s['报价'] != null) priceEl.value = Number(s['报价']);
  needDecideModeChanged();
}
function needDecideModeChanged() {
  const sel = document.getElementById('decideMode');
  const nf = document.getElementById('decideNewFields');
  if (sel && nf) nf.style.display = sel.value === 'promote' ? 'none' : '';
}
function _decideNeedId() {
  const el = document.getElementById('ndDecideForm');
  if (el && el.dataset.needId) return el.dataset.needId;
  return '';
}
// ===== 追加定点（已定点后再定点一家）=====
function needDecideAddFormToggle() {
  const f = document.getElementById('ndDecideAddForm'); if (!f) return;
  f.style.display = f.style.display === 'none' ? '' : 'none';
  if (f.style.display === '') needDecideAddChanged();
}
function _decideAddNeedId() {
  const el = document.getElementById('ndDecideAddForm');
  return (el && el.dataset.needId) || '';
}
function needDecideAddChanged() {
  const n = findNeed(_decideAddNeedId()); if (!n) return;
  const sid = (document.querySelector('input[name="decideAddSup"]:checked') || {}).value;
  const s = (n.suppliers || []).find(x => x.id === sid);
  const promo = (n.orders || []).find(o => o.role === 'trial' && o.supplierId === sid && ['已下单', '已到'].indexOf(o['状态']) >= 0);
  const sel = document.getElementById('decideAddMode');
  if (sel) sel.innerHTML = buildDecideModeOptions(promo);
  const priceEl = document.getElementById('decideAddPrice');
  if (priceEl && s && s['报价'] != null) priceEl.value = Number(s['报价']);
  needDecideAddModeChanged();
}
function needDecideAddModeChanged() {
  const sel = document.getElementById('decideAddMode');
  const nf = document.getElementById('decideAddNewFields');
  if (sel && nf) nf.style.display = sel.value === 'promote' ? 'none' : '';
}
// 「定点这家」快捷入口：勾选对应 radio 并滚动到定点区
function needDecidePick(needId, supId) {
  const radio = document.querySelector('input[name="decideSup"][value="' + supId + '"]');
  if (radio) { radio.checked = true; needDecideChanged(); }
  const form = document.getElementById('ndDecideForm');
  if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// 子单卡片（试用/正式通用）：状态 + 分期 + 流转按钮
function buildOrderCard(n, o, sups, isFormal) {
  const sup = (sups || []).find(s => s.id === o.supplierId);
  const qty = Number(o['数量']) || 1;
  const price = Number(o['实付']) || 0;
  const total = Math.round(price * qty * 100) / 100;
  const st = o['状态'] || '待下单';
  const sp = isSpecialOrder(o);
  const okey = String(o.id).replace(/[^A-Za-z0-9_-]/g, ''); // 多张正式单时输入框 id 必须唯一
  let h = '<div class="nd-order' + (isFormal ? ' formal' : '') + (sp ? ' special' : '') + '">';
  h += '<div class="nd-order-head"><span>' + (isFormal ? '🛒 正式单' : '🧪 试用单') + ' · ' + esc(sup ? (sup['谁'] || '') : '未指定供应商')
    + (sp ? ' · <b style="color:#4f46e5">🧾 特殊预算</b>' : '') + '</span>'
    + '<span class="badge badge-' + escAttr(st) + '">' + esc(st) + '</span></div>';
  h += '<div class="nd-order-money">' + fmtY(price) + (qty > 1 ? ' × ' + qty + ' = <b>' + fmtY(total) + '</b>' : '')
    + (o['日期'] ? ' <span style="color:var(--muted)">📅 ' + (function (d) { try { return new Date(d).toISOString().slice(0, 10); } catch (e) { return ''; } })(o['日期']) + '</span>' : '') + '</div>';
  if (o['备注']) h += '<div style="font-size:12px;color:var(--muted)">💬 ' + esc(o['备注']) + '</div>';
  // 分期进度
  const tp = Number(o['分期期数']) || 0;
  if (tp > 0) {
    const pd = getEffectivePaid(o);
    const ia = Number(o['分期金额']) || Math.round(total / tp * 100) / 100;
    const paidAmt = ia * pd;
    const pct = Math.min(total > 0 ? paidAmt / total * 100 : 0, 100);
    h += '<div class="nd-inst"><div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px"><span>¥' + ia + '/期 · 共' + tp + '期</span><span>已付 ' + pd + ' 期</span></div>'
      + '<div class="nd-inst-bar"><i style="width:' + pct + '%"></i></div></div>';
  }
  // 正式单待下单：可改数量/实付/日期/分期（特殊预算单锁定，金额只能走特殊预算）
  if (isFormal && st === '待下单' && !sp) {
    h += '<div class="nd-form" style="margin-top:8px"><div class="form-row">'
      + '<div class="form-group" style="flex:1"><label>数量</label><input id="foQty_' + okey + '" type="number" min="1" value="' + qty + '"></div>'
      + '<div class="form-group" style="flex:1"><label>实付单价</label><input id="foPrice_' + okey + '" type="number" step="0.01" min="0" value="' + price + '"></div></div>'
      + '<div class="form-row">'
      + '<div class="form-group" style="flex:1"><label>日期</label><input id="foDate_' + okey + '" type="date" value="' + (o['日期'] ? new Date(o['日期']).toISOString().slice(0, 10) : todayBJ()) + '"></div>'
      + '<div class="form-group" style="flex:1"><label>分期期数</label><input id="foInst_' + okey + '" type="number" min="0" max="120" value="' + (tp || '') + '"></div></div>'
      + '<div class="nd-actions"><button type="button" class="nd-btn m" onclick="needOrderSave(\'' + escAttr(String(o.id)) + '\',\'' + escAttr(String(n.id)) + '\')">💾 保存修改</button></div></div>';
  }
  // 流转按钮：特殊预算单禁止在前端退货/取消（退款与释放必须走特殊预算接口）
  const actions = (NEED_ORDER_FLOW[st] || []).filter(function (a) {
    return !(sp && (a.to === '已退' || a.to === '已取消'));
  });
  if (actions.length) {
    h += '<div class="nd-actions">' + actions.map(function (a) {
      return '<button type="button" class="nd-btn ' + a.cls + '" onclick="needOrderTransition(\'' + escAttr(String(o.id)) + '\',\'' + escAttr(String(n.id)) + '\',\'' + escAttr(a.to) + '\')">' + a.label + '</button>';
    }).join('') + '</div>';
  }
  if (sp) {
    h += '<div style="font-size:11px;color:var(--muted);margin-top:6px">🧾 特殊预算单：金额、退款、取消请在特殊预算页操作。</div>';
    if (o['特殊审批ID']) {
      h += '<div class="nd-actions"><button type="button" class="nd-btn m" onclick="openSpecialBudget(\'' + escAttr(String(o['特殊审批ID'])) + '\')">查看特殊审批</button></div>';
    }
  }
  h += '</div>';
  return h;
}

// ===== 添加供应商表单（对比中 / 已定点追加都可用）=====
function buildSupplierForm(needId) {
  return '<div class="nd-form" id="ndSupForm" style="display:none">'
    + '<div class="form-row"><div class="form-group" style="flex:1"><label>谁 *</label><input id="ndSupName" placeholder="如：官方旗舰店"></div>'
    + '<div class="form-group" style="flex:1"><label>平台</label><input id="ndSupPlatform" placeholder="如：京东"></div></div>'
    + '<div class="form-row"><div class="form-group" style="flex:1"><label>报价（元）</label><input id="ndSupPrice" type="number" step="0.01" min="0"></div>'
    + '<div class="form-group" style="flex:1"><label>图片</label><div style="display:flex;gap:8px">'
    + '<button type="button" class="nd-btn m" style="flex:1" onclick="document.getElementById(\'ndSupCam\').click()">📷 拍照</button>'
    + '<button type="button" class="nd-btn m" style="flex:1" onclick="document.getElementById(\'ndSupGal\').click()">🖼️ 相册</button></div>'
    + '<input type="file" id="ndSupCam" accept="image/*" capture="environment" style="display:none" onchange="handlePurchaseImage(this,\'ns\')">'
    + '<input type="file" id="ndSupGal" accept="image/*" style="display:none" onchange="handlePurchaseImage(this,\'ns\')">'
    + '<div id="nsImageWrap" style="display:none;margin-top:6px"><img id="nsImagePreview" style="max-width:100%;max-height:140px;border-radius:8px"></div></div></div>'
    + '<div class="form-group"><label>优点</label><textarea id="ndSupPros" rows="2" style="resize:none"></textarea></div>'
    + '<div class="form-group"><label>缺点</label><textarea id="ndSupCons" rows="2" style="resize:none"></textarea></div>'
    + '<div class="form-group"><label>备注</label><textarea id="ndSupNote" rows="1" style="resize:none"></textarea></div>'
    + '<div class="nd-actions"><button type="button" class="nd-btn m" onclick="needSupplierFormToggle()">收起</button>'
    + '<button type="button" class="nd-btn p" onclick="needSupplierAdd(\'' + escAttr(needId) + '\')">✅ 添加</button></div></div>';
}

// ===== 维度编辑面板（仅对比中）=====
function buildDimsForm(needId, dims) {
  let h = '<div class="nd-form" id="ndDimsForm" style="display:none"><div style="font-size:13px;font-weight:600;margin-bottom:6px">⚖️ 对比维度（权重 1-9，总分 = Σ分×权 ÷ Σ权）</div>';
  h += '<div id="ndDimsRows">' + dims.map((d, i) => dimRowHtml(d, i)).join('') + '</div>';
  h += '<div class="nd-actions"><button type="button" class="nd-btn m" onclick="needDimsAddRow()">＋ 加一维</button>'
    + '<button type="button" class="nd-btn m" onclick="needDimsFormToggle()">收起</button>'
    + '<button type="button" class="nd-btn p" onclick="needDimsSave(\'' + escAttr(needId) + '\')">✅ 保存维度</button></div></div>';
  return h;
}
function dimRowHtml(d, i) {
  const key = d && d.key ? d.key : ('k' + i + Date.now().toString(36));
  return '<div class="nd-dim-row" data-key="' + escAttr(key) + '">'
    + '<input class="nd-dim-label" placeholder="名称" value="' + escAttr((d && d.label) || '') + '" maxlength="30">'
    + '<input class="nd-dim-weight" type="number" min="1" max="9" value="' + (d && Number(d.weight) ? Number(d.weight) : 1) + '">'
    + '<button type="button" class="nd-btn r" style="padding:6px 9px" onclick="this.parentNode.remove()" aria-label="删除维度">✕</button></div>';
}
function needSupplierFormToggle() {
  const f = document.getElementById('ndSupForm'); if (!f) return;
  f.style.display = f.style.display === 'none' ? '' : 'none';
  if (f.style.display === '') setTimeout(function () { const el = document.getElementById('ndSupName'); if (el) el.focus(); }, 50);
}
function needDimsFormToggle() {
  const f = document.getElementById('ndDimsForm'); if (!f) return;
  f.style.display = f.style.display === 'none' ? '' : 'none';
}

// ============================================================
// 详情内动作
// ============================================================
async function needSetScore(needId, supId, key, val) {
  const n = findNeed(needId); if (!n) return;
  const s = (n.suppliers || []).find(x => x.id === supId); if (!s) return;
  // 只提交当前维度内的分数：删过维度后旧 scores 里可能残留 key，全量提交会被服务端判为未知维度
  const allowed = {};
  needDims(n).forEach(function (d) { allowed[d.key] = 1; });
  const scores = {};
  Object.keys(s['打分'] || {}).forEach(function (k) {
    if (allowed[k]) scores[k] = s['打分'][k];
  });
  scores[key] = val;
  s['打分'] = scores; // 乐观更新
  const scroller = document.getElementById('detailContent');
  const keepTop = scroller ? scroller.scrollTop : 0;
  openDetailModal(needId);
  if (scroller) scroller.scrollTop = keepTop;
  const r = await needsApi('PUT', '/suppliers/' + supId + '/scores', { scores: scores });
  if (r && r.error) { toast('打分保存失败: ' + r.error); needRefresh(needId); }
}

let _needCreateBusy = false;
async function needSupplierAdd(needId) {
  if (_needCreateBusy) return;
  const el = id => document.getElementById(id);
  const name = (el('ndSupName').value || '').trim();
  if (!name) { toast('请填写供应商名称'); return; }
  _needCreateBusy = true;
  try {
    return await _needSupplierAdd(needId, el, name);
  } finally { _needCreateBusy = false; }
}
async function _needSupplierAdd(needId, el, name) {
  const body = {
    name: name,
    platform: (el('ndSupPlatform').value || '').trim(),
    price: el('ndSupPrice').value === '' ? null : parseFloat(el('ndSupPrice').value),
    pros: (el('ndSupPros').value || '').trim(),
    cons: (el('ndSupCons').value || '').trim(),
    note: (el('ndSupNote').value || '').trim(),
  };
  if (typeof purchaseImageData !== 'undefined' && purchaseImageData['ns']) body.image = purchaseImageData['ns'];
  const r = await needsApi('POST', '/needs/' + needId + '/suppliers', body);
  if (r && r.error) { toast('添加失败: ' + r.error); return; }
  if (typeof purchaseImageData !== 'undefined') purchaseImageData['ns'] = '';
  toast('已添加供应商');
  await needRefresh(needId);
}

async function needSupplierDelete(needId, supId) {
  const n = findNeed(needId); if (!n) return;
  if ((n.orders || []).some(o => o.supplierId === supId)) { toast('该供应商已有子单，不可删除'); return; }
  if (!confirm('删除该供应商？')) return;
  const r = await needsApi('DELETE', '/suppliers/' + supId);
  if (r && r.error) { toast('删除失败: ' + r.error); return; }
  toast('已删除');
  await needRefresh(needId);
}

async function needDimsAddRow() {
  const box = document.getElementById('ndDimsRows'); if (!box) return;
  if (box.children.length >= 20) { toast('最多 20 个维度'); return; }
  const div = document.createElement('div');
  div.innerHTML = dimRowHtml(null, box.children.length);
  box.appendChild(div.firstChild);
}
async function needDimsSave(needId) {
  const box = document.getElementById('ndDimsRows'); if (!box) return;
  const dims = [];
  for (const row of box.querySelectorAll('.nd-dim-row')) {
    const label = (row.querySelector('.nd-dim-label').value || '').trim();
    const weight = parseInt(row.querySelector('.nd-dim-weight').value, 10);
    if (!label) { toast('维度名称不能为空'); return; }
    if (!(weight >= 1 && weight <= 9)) { toast('权重需为 1~9'); return; }
    dims.push({ key: row.dataset.key || ('k' + dims.length), label: label.slice(0, 30), weight: weight });
  }
  if (!dims.length) { toast('至少保留一个维度'); return; }
  const r = await needsApi('PUT', '/needs/' + needId, { dimensions: dims });
  if (r && r.error) { toast('保存失败: ' + r.error); return; }
  toast('维度已保存');
  await needRefresh(needId);
}

async function needTrialCreate(needId, supId) {
  if (_needCreateBusy) return;
  const n = findNeed(needId); if (!n) return;
  const s = (n.suppliers || []).find(x => x.id === supId);
  const price = s && s['报价'] != null ? Number(s['报价']) : 0;
  if (!confirm('以 ' + fmtY(price) + ' × 1 下单试用「' + (s ? s['谁'] : '') + '」？')) return;
  _needCreateBusy = true;
  try {
    const r = await needsApi('POST', '/needs/' + needId + '/orders', {
      role: 'trial', supplierId: supId, qty: 1, pricePaid: price, date: todayBJ(),
    });
    if (r && r.error) { toast('创建失败: ' + r.error); return; }
    toast('试用单已创建（待下单）');
    await needRefresh(needId);
  } finally { _needCreateBusy = false; }
}

async function needOrderTransition(orderId, needId, to) {
  const tips = {
    '已下单': '确认提交下单？', '已到': '确认收货？', '已退': '确认退货？退货后不再计入预算',
    '已归档': '确认归档？', '已取消': '确认取消该子单？',
  };
  if (!confirm(tips[to] || ('确认流转到「' + to + '」？'))) return;
  const r = await needsApi('POST', '/orders/' + orderId + '/transition', { to: to });
  if (r && r.error) { toast('流转失败: ' + r.error); return; }
  toast('已更新为「' + to + '」');
  await needRefresh(needId);
}

async function needOrderSave(orderId, needId) {
  const okey = String(orderId).replace(/[^A-Za-z0-9_-]/g, '');
  const el = id => document.getElementById(id + '_' + okey);
  const body = {};
  if (el('foQty')) body.qty = parseInt(el('foQty').value, 10) || 1;
  if (el('foPrice')) body.pricePaid = parseFloat(el('foPrice').value) || 0;
  if (el('foDate')) body.date = el('foDate').value || null;
  if (el('foInst')) {
    const tp = parseInt(el('foInst').value, 10) || 0;
    body.installments = tp;
    if (tp > 0) {
      const n = findNeed(needId);
      const o = n && (n.orders || []).find(x => x.id === orderId);
      const total = (body.pricePaid != null ? body.pricePaid : (o ? Number(o['实付']) : 0)) * (body.qty || (o ? Number(o['数量']) : 1));
      body.installmentAmount = Math.round(total / tp * 100) / 100;
      // 已有开始月保持不变；新建时按购买日期所在月份，而不是每次保存都改成当月
      const start0 = o ? String(o['分期开始月'] || '') : '';
      body.installmentStart = start0 || needMonthOf(body.date);
    } else { body.installmentAmount = 0; body.installmentStart = ''; }
  }
  const r = await needsApi('PUT', '/orders/' + orderId, body);
  if (r && r.error) { toast('保存失败: ' + r.error); return; }
  toast('已保存');
  await needRefresh(needId);
}

async function needDecide(needId) {
  if (_needCreateBusy) return;
  const radio = document.querySelector('input[name="decideSup"]:checked');
  if (!radio) { toast('请选择供应商'); return; }
  const mode = (document.getElementById('decideMode') || {}).value || 'new';
  const body = { supplierId: radio.value, mode: mode, retireLosers: !!(document.getElementById('decideRetire') || {}).checked };
  if (mode === 'new') {
    const el = id => document.getElementById(id);
    body.qty = parseInt((el('decideQty') || {}).value, 10) || 1;
    body.pricePaid = parseFloat((el('decidePrice') || {}).value) || 0;
    body.date = (el('decideDate') || {}).value || todayBJ();
    body.note = ((el('decideNote') || {}).value || '').trim();
    const tp = parseInt((el('decideInst') || {}).value, 10) || 0;
    if (tp > 0) {
      body.installments = tp;
      body.installmentAmount = Math.round(body.pricePaid * body.qty / tp * 100) / 100;
      body.installmentStart = needMonthOf(body.date);
    }
  }
  const n = findNeed(needId);
  const proposal = {
    action: 'decide', supplierId: radio.value, mode: mode, retireLosers: body.retireLosers,
    qty: body.qty, pricePaid: body.pricePaid, date: body.date, note: body.note,
    installments: body.installments, installmentAmount: body.installmentAmount, installmentStart: body.installmentStart
  };
  _needCreateBusy = true;
  try {
    if (typeof aixPrecheckReview === 'function') {
      const pre = await aixPrecheckReview('need', needId, n ? (n['名称'] || '') : '', proposal, '定点');
      if (!pre || !pre.proceed) return;
    }
    const r = await needsApi('POST', '/needs/' + needId + '/decide', body);
    if (r && r.error) { toast('定点失败: ' + r.error); return; }
    toast(r && r.promoted ? '已定点（试用转正）' : '已定点');
    await needRefresh(needId);
  } finally { _needCreateBusy = false; }
}

// 已定点后追加另一家供应商：各自生成一张正式单，互不影响
async function needDecideAdd(needId) {
  if (_needCreateBusy) return;
  const radio = document.querySelector('input[name="decideAddSup"]:checked');
  if (!radio) { toast('请选择供应商'); return; }
  const mode = (document.getElementById('decideAddMode') || {}).value || 'new';
  const body = { supplierId: radio.value, mode: mode, retireLosers: false };
  if (mode === 'new') {
    const el = id => document.getElementById(id);
    body.qty = parseInt((el('decideAddQty') || {}).value, 10) || 1;
    body.pricePaid = parseFloat((el('decideAddPrice') || {}).value) || 0;
    body.date = (el('decideAddDate') || {}).value || todayBJ();
    body.note = ((el('decideAddNote') || {}).value || '').trim();
    const tp = parseInt((el('decideAddInst') || {}).value, 10) || 0;
    if (tp > 0) {
      body.installments = tp;
      body.installmentAmount = Math.round(body.pricePaid * body.qty / tp * 100) / 100;
      body.installmentStart = needMonthOf(body.date);
    }
  }
  const n = findNeed(needId);
  const proposal = {
    action: 'decide_add', supplierId: radio.value, mode: mode, retireLosers: false,
    qty: body.qty, pricePaid: body.pricePaid, date: body.date, note: body.note,
    installments: body.installments, installmentAmount: body.installmentAmount, installmentStart: body.installmentStart
  };
  _needCreateBusy = true;
  try {
    if (typeof aixPrecheckReview === 'function') {
      const pre = await aixPrecheckReview('need', needId, n ? (n['名称'] || '') : '', proposal, '追加定点');
      if (!pre || !pre.proceed) return;
    }
    const r = await needsApi('POST', '/needs/' + needId + '/decide', body);
    if (r && r.error) { toast('追加定点失败: ' + r.error); return; }
    toast('已追加定点（共 ' + (r.pinnedCount || 2) + ' 家）');
    await needRefresh(needId);
  } finally { _needCreateBusy = false; }
}

async function needUndecided(needId, supId) {
  if (!confirm(supId ? '回退这家定点？该供应商未下单的正式单将一并移除' : '回退定点？正式单若未下单将一并移除')) return;
  const body = supId ? { supplierId: supId } : {};
  const r = await needsApi('POST', '/needs/' + needId + '/undecided', body);
  if (r && r.error) { toast('回退失败: ' + r.error); return; }
  toast(r && r.remaining ? '已回退该家定点，仍保留其它定点' : '已回到对比中');
  await needRefresh(needId);
}

async function needFormalCreate(needId, supId) {
  const el = id => document.getElementById(id);
  const body = {
    role: 'formal',
    qty: parseInt((el('fcQty') || {}).value, 10) || 1,
    pricePaid: parseFloat((el('fcPrice') || {}).value) || 0,
    date: (el('fcDate') || {}).value || todayBJ(),
  };
  if (supId) body.supplierId = supId;
  const r = await needsApi('POST', '/needs/' + needId + '/orders', body);
  if (r && r.error) { toast('创建失败: ' + r.error); return; }
  toast('正式单已创建');
  await needRefresh(needId);
}

async function needCancel(needId) {
  const n = findNeed(needId); if (!n) return;
  // prompt 点「取消」返回 null；不能先 || '' 再判 null（那会让用户放弃操作也真的取消需求）
  const reasonRaw = prompt('取消原因（可空）：', '');
  if (reasonRaw === null) return;
  const reason = String(reasonRaw).trim().slice(0, 200);
  const r = await needsApi('POST', '/needs/' + needId + '/cancel', { reason: reason });
  if (r && r.error) { toast('取消失败: ' + r.error); return; }
  toast('需求已取消');
  await needRefresh(needId);
}

async function deleteNeed(id) {
  const n = findNeed(id);
  if (!n) return;
  if (!confirm('确定删除需求「' + (n['名称'] || '') + '」及其供应商/子单？')) return;
  // 先删服务端需求：失败时不要提前清掉本地关联账目
  const r = await needsApi('DELETE', '/needs/' + id);
  if (r && r.error) { toast('删除失败: ' + r.error); return; }
  if (typeof deletePurchaseExpenses === 'function' && n['名称']) {
    try { await deletePurchaseExpenses(n['名称']); } catch (e) { console.error('deletePurchaseExpenses:', e); }
  }
  toast('已删除');
  closeDetailModal();
  await needRefresh();
}

// === App.needs namespace exports ===
App.needs = {
  needsList: function () { return needsList; },
  loadNeeds: loadNeeds, needsFromItems: needsFromItems, orderRows: orderRows,
  needsApi: needsApi, needEndpointMissing: needEndpointMissing, needRefresh: needRefresh,
  openDetailModal: openDetailModal, closeDetailModal: closeDetailModal,
  deleteNeed: deleteNeed, needSpend: needSpend, needBudgetText: needBudgetText,
  isActiveBuy: isActiveBuy, supplierWeightedTotal: supplierWeightedTotal, needDims: needDims,
  findNeed: findNeed, needImgSrc: needImgSrc,
  isVirtualNeed: isVirtualNeed, virtualOrderAmount: virtualOrderAmount,
  virtualVendorFor: virtualVendorFor, virtualDateInfo: virtualDateInfo,
  buildVirtualAuditRows: buildVirtualAuditRows, summarizeVirtualAudit: summarizeVirtualAudit,
  virtualVendorOptions: virtualVendorOptions, virtualAuditTotal: virtualAuditTotal,
  virtualAuditCount: virtualAuditCount,
};
