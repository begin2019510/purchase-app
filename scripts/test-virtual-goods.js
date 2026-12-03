// 虚拟商品识别 / 月度审计纯函数测试：vm 加载 js/needs.js，不依赖浏览器 DOM
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const code = fs.readFileSync(path.join(root, 'js', 'needs.js'), 'utf8');

const sandbox = {
  console,
  Date,
  JSON,
  Math,
  String,
  Number,
  Array,
  Object,
  isFinite,
  parseInt,
  parseFloat,
  App: {},
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'needs.js' });

const N = sandbox.App.needs;
let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    failed++;
    console.log('FAIL ' + label + '  actual=' + a + '  expected=' + e);
  } else {
    console.log('ok   ' + label + ' = ' + a);
  }
}
function near(label, actual, expected) {
  if (Math.abs(Number(actual) - Number(expected)) > 1e-9) {
    failed++;
    console.log('FAIL ' + label + '  actual=' + actual + '  expected=' + expected);
  } else {
    console.log('ok   ' + label + ' ≈ ' + actual);
  }
}

// ---- 夹具 ----
function supplier(id, who, platform) { return { id: id, '谁': who, '平台': platform || '' }; }
function order(id, status, paid, qty, date, extra) {
  return Object.assign({ id: id, '状态': status, '实付': paid, '数量': qty, '日期': date }, extra || {});
}
function need(id, name, category, sups, orders, extra) {
  return Object.assign({ id: id, '名称': name, '分类': category, suppliers: sups || [], orders: orders || [] }, extra || {});
}

// 1) 识别真值表
const flagged = need('n1', '夜灯', '生活用品', [supplier('s1', '某某灯具店', '拼多多')],
  [order('o1', '已到', 20, 1, '2026-12-01 10:00')], { '虚拟': '1', '定点供应商ID': 's1' });
const apiCat = need('n2', 'API 充值', 'API', [supplier('s2', 'API', '')],
  [order('o2', '已到', 10, 1, '2026-11-15 12:00')]);
const deepseek = need('n3', 'DeepSeek API', '其他', [supplier('s3', 'DeepSeek 官方', 'DeepSeek')],
  [order('o3', '已到', 15, 1, '2026-12-03 09:00')]);
const quark = need('n4', '夸克网盘旗舰店', '其他', [supplier('s4', '夸克网盘旗舰店', '京东')],
  [order('o4', '已到', 25.9, 1, '2026-12-02 20:00')]);
const mimo = need('n5', 'MiMo 充值', '其他', [supplier('s5', '小米 MiMo', 'MiMo')],
  [order('o5', '已到', 4, 1, '2026-12-01 08:00')]);
const unknownVendor = need('n6', '某某云服务', '云服务', [supplier('s6', '某某小店', '')],
  [order('o6', '已到', 15, 2, '2026-11-20 10:00')]);
const special = need('n7', '阿里云特殊单', '云服务', [supplier('s7', '阿里云', '阿里云')],
  [order('o7', '已到', 100, 1, '2026-11-10 10:00', { '特殊预算': '1' })]);
const refund = need('n8', 'DeepSeek 退款', 'API', [supplier('s8', 'DeepSeek', 'DeepSeek')],
  [order('o8', '已退', 99, 1, '2026-11-08 10:00')]);
const boundary = need('n9', '边界测试', 'API', [supplier('s9', '', '')], [
  order('o9a', '已到', 1, 1, Date.UTC(2026, 10, 30, 16, 30)), // 北京 2026-12-01 00:30
  order('o9b', '已到', 2, 1, '2026-12-01T00:10:00+08:00'),
  order('o9c', '已到', 4, 1, '2026-11-30 23:30'),
  order('o9d', '已到', 8, 1, Date.UTC(2026, 10, 30, 15, 30)), // 北京 2026-11-30 23:30
]);
const undated = need('n10', '无日期API', 'API', [supplier('s10', 'API', '')],
  [order('o10', '已到', 3, 1, '')]);
const syntheticNoOrder = need('n11', '待充值API', 'API', [], [], { '状态': '对比中', '创建时间': '2026-10-15 10:00' });
const noSupplier = need('n12', '无供应商API', 'API', [], [order('o12', '已到', 6, 1, '2026-12-02 11:00')]);

const xiaomiPhysical = need('p1', '小米电饭煲', '电子', [supplier('ps1', '小米官方旗舰店', '京东')], []);
const jdPhysical = need('p2', '纸巾', '生活用品', [supplier('ps2', '京东超市', '京东')], []);
const nightLight = need('p3', '夜灯', '生活用品', [supplier('ps3', '某某灯具店', '拼多多')], []);
const nightLightVirtual = need('p4', '床垫', '家居', [supplier('ps4', '某某云小店', '')], []);
const awsNeed = need('p5', 'ECS', '其他', [supplier('ps5', 'awsome shop', 'awsome shop')], []);
const awsReal = need('p6', 'S3', '其他', [supplier('ps6', 'Amazon', 'aws')], []);
const claudeNeed = need('p7', 'Claude Pro', '其他', [supplier('ps7', 'Claude 官方', '')], []);
const aliyunName = need('p8', '阿里云服务器', '云服务', [], []);
const lowerCat = need('p9', 'foo', 'api', [], []);

eq('识别 显式虚拟标记', N.isVirtualNeed(flagged), true);
eq('识别 未勾选分类API', N.isVirtualNeed(apiCat), true);
eq('识别 平台DeepSeek', N.isVirtualNeed(deepseek), true);
eq('识别 供应商名夸克', N.isVirtualNeed(quark), true);
eq('识别 平台MiMo', N.isVirtualNeed(mimo), true);
eq('识别 分类云服务', N.isVirtualNeed(unknownVendor), true);
eq('识别 分类小写api', N.isVirtualNeed(lowerCat), true);
eq('识别 小米实体不折叠', N.isVirtualNeed(xiaomiPhysical), false);
eq('识别 京东实体不折叠', N.isVirtualNeed(jdPhysical), false);
eq('识别 拼多多夜灯不折叠', N.isVirtualNeed(nightLight), false);
eq('识别 店铺名无别名不折叠', N.isVirtualNeed(nightLightVirtual), false);

// 2) 服务商规范化
eq('服务商 平台直出', N.virtualVendorFor(deepseek, deepseek.orders[0]), 'DeepSeek');
eq('服务商 通用平台回落供应商名', N.virtualVendorFor(quark, quark.orders[0]), '夸克');
eq('服务商 MiMo 规范名', N.virtualVendorFor(mimo, mimo.orders[0]), 'MiMo');
eq('服务商 未知原名', N.virtualVendorFor(unknownVendor, unknownVendor.orders[0]), '某某小店');
eq('服务商 无供应商回落其他', N.virtualVendorFor(noSupplier, noSupplier.orders[0]), '其他');
eq('服务商 需求名取阿里云', N.virtualVendorFor(aliyunName, null), '阿里云');
eq('服务商 需求名取MiMo', N.virtualVendorFor(need('pn', 'MiMo API 充值', '其他', [], []), null), 'MiMo');
eq('服务商 awsome 不匹配 AWS', N.virtualVendorFor(awsNeed, null), 'awsome shop');
eq('服务商 aws 平台规范', N.virtualVendorFor(awsReal, null), 'AWS');
eq('服务商 Claude 名规范', N.virtualVendorFor(claudeNeed, null), 'Anthropic');
eq('服务商 通用店铺名回落其他', N.virtualVendorFor(need('px', 'x', 'API', [supplier('sx', '官方旗舰店', '京东')], []), null), '其他');
eq('识别 AWS 平台不误伤', N.isVirtualNeed(awsNeed), false);
eq('识别 aws 平台命中', N.isVirtualNeed(awsReal), true);
eq('识别 Claude 供应商名', N.isVirtualNeed(claudeNeed), true);

// 3) 单笔金额口径
near('金额 active × 数量', N.virtualOrderAmount(order('', '已到', 10.5, 2, '')), 21);
near('金额 特殊预算排除', N.virtualOrderAmount(order('', '已到', 10, 1, '', { '特殊预算': '1' })), 0);
near('金额 已退排除', N.virtualOrderAmount(order('', '已退', 10, 1, '')), 0);
near('金额 待下单排除', N.virtualOrderAmount(order('', '待下单', 10, 1, '')), 0);
near('金额 已下单计入', N.virtualOrderAmount(order('', '已下单', 10, 1, '')), 10);
near('金额 已归档计入', N.virtualOrderAmount(order('', '已归档', 10, 1, '')), 10);

// 4) 日期解析（北京时间）
eq('日期 毫秒跨月', [N.virtualDateInfo(Date.UTC(2026, 10, 30, 16, 30)).ym, N.virtualDateInfo(Date.UTC(2026, 10, 30, 16, 30)).md], ['2026-12', '12-01']);
eq('日期 ISO 带 +08:00', [N.virtualDateInfo('2026-12-01T00:10:00+08:00').ym, N.virtualDateInfo('2026-12-01T00:10:00+08:00').md], ['2026-12', '12-01']);
eq('日期 ISO UTC 换算', [N.virtualDateInfo('2026-11-30T15:30:00Z').ym, N.virtualDateInfo('2026-11-30T15:30:00Z').md], ['2026-11', '11-30']);
eq('日期 纯北京时间字符串', [N.virtualDateInfo('2026-11-30 23:30').ym, N.virtualDateInfo('2026-11-30 23:30').md], ['2026-11', '11-30']);
eq('日期 秒级时间戳', N.virtualDateInfo(String(Math.floor(Date.UTC(2026, 10, 30, 16, 30) / 1000))).ym, '2026-12');
eq('日期 空值', [N.virtualDateInfo('').ym, N.virtualDateInfo('').md, N.virtualDateInfo(null).sort], ['未设置日期', '', null]);
eq('日期 非法值', N.virtualDateInfo('abc').ym, '未设置日期');

// 5) 审计行：多子单 / 合成行 / 排序 / 标签
const allVirtual = [flagged, apiCat, deepseek, quark, mimo, unknownVendor, special, refund, boundary, undated, syntheticNoOrder, noSupplier];
const rows = N.buildVirtualAuditRows(allVirtual);
eq('行数 每子单一行+合成行', rows.length, 4 + 10 + 1);
eq('行 合成行', rows.filter(r => r.synthetic).length, 1);
const synth = rows.find(r => r.synthetic);
eq('行 合成行无金额未计入', [synth.orderId, synth.amount, synth.counted, synth.ym], ['', 0, false, '2026-10']);
eq('行 合成行状态', synth.status, '对比中');
const specialRow = rows.find(r => r.orderId === 'o7');
eq('行 特殊预算标签', [specialRow.counted, specialRow.special, specialRow.amount], [false, true, 0]);
const refundRow = rows.find(r => r.orderId === 'o8');
eq('行 已退未计入', [refundRow.counted, refundRow.amount], [false, 0]);
eq('行 多子单数量', rows.filter(r => r.needId === 'n9').length, 4);
eq('行 无供应商可用', rows.find(r => r.needId === 'n12').vendor, '其他');
eq('行 未知日期置底', rows[rows.length - 1].needId, 'n10');
const monthSeq = [];
rows.forEach(r => { if (monthSeq[monthSeq.length - 1] !== r.ym) monthSeq.push(r.ym); });
eq('月份顺序 降序+未设置日期', monthSeq, ['2026-12', '2026-11', '2026-10', '未设置日期']);
const decRows = rows.filter(r => r.ym === '2026-12');
eq('月内日期降序', decRows[0].sort >= decRows[decRows.length - 1].sort, true);

// 6) 审计合计 = Σ needSpend（不变式）
const expectedTotal = allVirtual.reduce((s, n) => s + N.needSpend(n), 0);
near('不变式 合计=ΣneedSpend', N.virtualAuditTotal(rows), expectedTotal);
near('合计 数值', N.virtualAuditTotal(rows), 128.9);
eq('计入笔数', N.virtualAuditCount(rows), rows.filter(r => r.counted).length);
eq('计入笔数 具体值', N.virtualAuditCount(rows), 12);

// 7) 月度汇总 / 服务商拆分
const auditRows = N.buildVirtualAuditRows([deepseek, quark, mimo, refund, syntheticNoOrder, need('n13', 'DeepSeek 二', 'API', [supplier('s13', 'DeepSeek', 'DeepSeek')],
  [order('o13', '已到', 10, 1, '2026-12-05 10:00')])]);
const months = N.summarizeVirtualAudit(auditRows);
eq('汇总 月份数', months.map(g => g.month), ['2026-12', '2026-11', '2026-10']);
const dec = months[0];
near('汇总 12月合计', dec.amount, 15 + 25.9 + 4 + 10);
eq('汇总 12月笔数', dec.count, 4);
eq('汇总 12月服务商拆分', dec.vendors.map(v => [v.vendor, v.count, Math.round(v.amount * 10) / 10]), [['夸克', 1, 25.9], ['DeepSeek', 2, 25], ['MiMo', 1, 4]]);
const nov = months[1];
eq('汇总 仅未计入月份保留', [nov.count, nov.amount, nov.rows.length, nov.vendors.length], [0, 0, 1, 0]);
const vendorOpts = N.virtualVendorOptions(auditRows);
eq('服务商选项 前三', vendorOpts.slice(0, 2).map(v => v.vendor), ['夸克', 'DeepSeek']);
eq('服务商选项 含0金额服务商', vendorOpts.some(v => v.vendor === '其他' && v.count === 0 && v.amount === 0), true);

// 8) 空输入
eq('空输入 行', N.buildVirtualAuditRows([]), []);
eq('空输入 汇总', N.summarizeVirtualAudit([]), []);
near('空输入 合计', N.virtualAuditTotal([]), 0);
eq('空输入 计数', N.virtualAuditCount([]), 0);
eq('空输入 服务商', N.virtualVendorOptions([]), []);

console.log('\n' + (failed ? ('FAILED: ' + failed) : 'ALL PASS'));
process.exit(failed ? 1 : 0);
