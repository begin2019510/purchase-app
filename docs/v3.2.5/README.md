# 特殊预算 v3.2.5 · 全量试运行包（2026-12-01 起）

本目录是 v3.2.5 的**切换与试运行操作包**。代码已合并到 `main`（PR #11，squash `1d5dd4f`，2026-11-30）；前端 3.2.5（Cloudflare Pages）与后端 3.2.5（`/opt/purchase-server`）均已按授权部署到生产，生产库迁移已完成（2026-11-30）；**`SPECIAL_BUDGET_ENABLED` 已由 systemd 定时任务于 2026-12-01 09:00 自动打开（flag=1，health=200，route=401），试运行进行中**。2026-12-01 补丁：关联采购选择器与 `linkOrder` 均排除极速免审单（`ORDER_QUICK_EXEMPT`）；选择器补下单日期、按日期新→旧排序并提示「已隐藏 N 张极速免审单」（SW `purchase-cache-v198`）。3.2.6（SW `purchase-cache-v199`）：选择器列出最近被隐藏的极速单名称/日期、打开时强制拉取最新采购数据并提供「刷新采购数据」、可关联单都较旧时提示先用普通采购（非极速）下单；旧客户端经版本自愈强制更新。3.2.7（SW `purchase-cache-v200`）：关联选择器改为列出**所有非免审申请单或完成单**——未下单的申请单按供应商报价逐家可选（选中即按报价定点该供应商并补建「待下单」正式单，再走 `linkOrder`；关联失败自动删除补建单并回退需求状态），已归档（完成单）允许关联并在确认框提示历史金额将从一般预算转入特殊预算；极速免审仍全部排除。

- 试运行开始：**2026-12-01 09:00（北京时间）**
- 观察期：**2026-12-01 ～ 2026-12-07（7×24）**
- Go/No-Go：**2026-12-08**
- 2026 年配置：年度 1000 / 月度常规 800 / 周六追加率 10%（周六上限 100）/ 大额阈值 800 / 不跨年，生效 2026-12-01
- 2027 年配置：年度 10000 / 月度常规 800 / 周六追加率 10% / 大额阈值 800 / 允许跨年，生效 2027-01-01

## 文件

| 文件 | 用途 |
| --- | --- |
| `SWITCH_CHECKLIST.md` | 12-01 切换逐项检查表（迁移 → 开关 → 前端 → UAT → 基线） |
| `MONITORING.sql` | 只读监控 SQL，日常巡检查超限/对账/审计缺口 |
| `DAILY_RECONCILIATION.md` | 每日对账流程与 `v325-daily-recon.js` 用法 |
| `ROLLBACK_RUNBOOK.md` | 回滚步骤（关开关、前端回退、不回滚库） |
| `ISSUE_LOG.md` | 试运行问题清单模板 + 分级定义 |
| `GO_NO_GO.md` | 12-08 决策模板与判定标准 |
| `TRIAL_POLICY.md` | 试运行期额度/年度上限锁定与二次确认规则 |

## 工具

```bash
# 切换前/后只读预检（默认 switch 阶段；prep 阶段允许开关关闭/健康接口不可用）
PURCHASE_SPECIAL_BUDGET=1 node server/scripts/v325-preflight.js --phase=prep
PURCHASE_SPECIAL_BUDGET=1 node server/scripts/v325-preflight.js            # 切换后
PURCHASE_SPECIAL_BUDGET=1 node server/scripts/v325-preflight.js --json --strict

# 每日只读对账
node server/scripts/v325-daily-recon.js
node server/scripts/v325-daily-recon.js --date=2026-12-01 --out=/tmp/recon-2026-12-01.json
```

管理端（App「🔍 审计」页顶部）也有一张**试运行监控卡**，数据来自 `GET /api/special-budget/monitor`，仅管理员可见、只读。

## 本地验收（2026-11-30）

- 后端：`npm run test:special-budget` 12 个套件 **538 项断言全过**（含 Cloudflare 代理路由、账号/管理员闸门、whoami、未绑定付款/退款、全额退款后关联清理与订单已退、一般报表回归、`release_blocked`、显式解除关联、审计匿名化回归、过期释放关联/支付路径过期落库、部分退款保关联、退款额按实际归属、未绑定已付不可解除、`link_amount` 部分退款口径、`LINK_EXCEEDS_PAYABLE`、部分退款保留原状态、已付未退未关联告警、监控 P3-4/P3-5 回归）。
- 前端：`node scripts/smoke-v325.mjs` 单实例 headless Chromium **65 项通过**（含监控卡 19 项检查、403 降级、管理员入口隐藏、按单退款/多关联单付款、未绑定付款/退款、解除按钮禁用/启用与 unlink-order、未绑定已付未退禁用解除、未配置年份管理员入口、版本 3.2.5）。
- 说明：`special-budget-writes-api.test.js` 的「2026-11 大额拒绝」改为用 2026-11-21 种子单走 HTTP 审批，避免用例结果随运行日（申请窗口）漂移。
- 版本：`3.2.5` / `purchase-cache-v196`（index/chat/utils/help/sw 已同步 `www/`）；2026-12-01 已迭代到 `3.2.7` / `purchase-cache-v200`。
- 预检在隔离测试库 `purchase_app_test` 上验证；未触碰生产库。

## 评审后修复（2026-11-28，未合并）

针对上线前对抗性评审的 P0/P1/P2 问题，分支内已修复并有测试覆盖：

- **P0 接线**：新增 `/api/special-budget/*` Cloudflare Pages 函数（catch-all 转发），避免 SPA 回退把 API 返回 200 HTML；代理透传 `Idempotency-Key` 并在 CORS 预检放行。
- **P0 账号**：特殊预算路由校验账号仍存在（已删除用户的旧 JWT 不可再写）；`/api/auth` 删除用户时按 username 清理审批单/分期/关联/事件/幂等键，保留全局规则/快照。
- **P1 现金口径**：月度退款改为按 `special_budget_events` 事件发生月归集，跨月退款不再污染原月份；同月退款恢复当月 800。
- **P1 管理员闸门**：年度配置 PUT、月度快照 POST 需 `is_admin`（服务端 `FORBIDDEN` 403 兜底），前端隐藏入口。
- **P1 资金控制**：直接付未来年度分期返回 `USE_PREPAY`（走提前还款）；单采购单累计付款不得超过订单总额（`PAY_EXCEEDS_ORDER`）；改期禁止回到已过月份（`PAST_PERIOD`）。
- **P2 前端/AI 口径**：普通/大额申请窗口拆分（大额增加周六）；退款按采购单分别计算并可退已释放关联的剩余付款；多关联单逐单付款；一般需求「已入账」排除特殊预算单；`schema.sql` 补齐 7 张特殊预算表与 5 个订单列；事务对死锁/锁等待自动重试。
- 新增错误码：`USE_PREPAY`、`PAY_EXCEEDS_ORDER`、`PAST_PERIOD`、`FORBIDDEN`。

## 第二轮评审修复（2026-11-29，未合并）

- **P1 管理员入口**：新增 `GET /api/special-budget/whoami`，管理员身份不再依赖 `summary`（未配置年份时 `summary` 返回 404，但 whoami 仍返回 `is_admin`）；前端独立请求 whoami，未配置年份的管理员也能看到年度设置并新建配置。whoami 同样校验账号仍存在（401）。
- **P1 付款/退款死路**：单期金额超过所关联订单剩余额度时，前端改出「不绑定付款」（不写 `orderId`，分期保持未绑定），不再只显示必然失败的绑单按钮；新增 `POST /approvals/:id/refund-unbound` 与 `refundUnbound`，按审批维度对未绑定已付分期退款，存在生效关联时也可操作（原先只能借第一张关联单退款）。
- **P2 监控 SQL**：`MONITORING.sql` 第 4 项对账改为按分期所属年度 join 事件（pay/refund/release），不再用累计 `refund_amount`/`refunded_at`，跨月/跨年不会把历史退款算到最后一个退款年份。
- **P3 审计匿名化**：删除用户时，`approval_id IS NULL` 的全局审计事件保留，`actor` 改写为「已删除用户」。
- **P3 事务连接**：`tx.js` 死锁/锁等待重试时先 `release()` 连接再退避等待，避免占着连接池连接 sleep。
- **P3 提前还款上限**：`prepaySchedule` 在复制 `order_id` 到已付分期前也执行订单累计上限校验（`PAY_EXCEEDS_ORDER`）。
- **测试**：新增 whoami/未配置年份、未绑定付款与退款、全局审计匿名等断言。

## 第三轮评审修复（2026-11-29，未合并）

- **P1 关联订单卡死**：未绑定退款后若审批单已无任何待付/未退分期（结清），自动把该审批单全部 `active` 关联置为 `released`，并将关联采购单恢复 `budget_type='general'`、`special_approval_id=NULL`，逐单写 `unlink` 审计事件；接口返回 `released_links`/`restored_orders`。若仍有待付分期且存在生效关联，`releaseFuture=true` 不再静默跳过，返回 `release_blocked=true` + 原因，前端 toast 明确提示。
- **P3 审计匿名化**：删除用户时同步匿名化全局配置审计 `before_json.changed_by`、`after_json.config.changed_by` 与 `special_budget_rules.changed_by`。
- **P3 提前还款悬空订单**：`prepaySchedule` 在分期带 `order_id` 但采购单已不存在时返回 `ORDER_NOT_FOUND` 409，不再复制悬空已付分期。
- **测试**：新增「全额未绑定退款 + 2 张 active 关联」清理回归、`release_blocked`、匿名化 payload/规则、提前还款订单缺失断言；后端 508 项、冒烟 60 项全过。

## 第四轮评审修复（2026-11-29，未合并）

- **P1 会计口径**：未绑定退款结清、订单恢复 `general` 时，若订单原状态为 `已下单/已到/已归档`，同步置为 `已退` 并写 `refunded_at`、`refund_amount=订单总额`；否则一般报表会把这些订单重新计入采购支出，与特殊预算已退款重复。`unlink` 审计记录前后状态与退款字段，`restored_orders` 返回最新状态。
- **P2 按单退款释放提示**：`refundOrder` 在仍有多张生效关联且存在未到期分期时返回 `release_blocked=true` + 原因；前端 `sbRefund` 不再把「实际未释放」提示成成功释放。
- **P3 显式解除关联**：新增 `POST /api/special-budget/approvals/:id/unlink-order`；只允许解除没有已付未退分期的订单，避免付款变成孤儿；审计写 `unlink`。审批详情生效关联行提供「解除」按钮。
- **P3 匿名化自由文本**：删除用户时同时替换全局事件 `reason`、年度规则 `change_reason` 中的用户名（`LOCATE` 精确匹配）。
- **测试**：新增「已退订单不进入一般采购报表」「按单退款 release_blocked」「显式解除/重复解除/已付未退拒绝」与自由文本匿名断言；后端 12 套件 **508 项**、冒烟 **60 项**全过。

## 第五轮评审修复（2026-11-30，未合并）

- **P1 过期清理死锁**：`applyApprovedExpiry` 过期时除释放分期外，还释放全部 `active` 关联并把关联订单恢复 `budget_type='general'`、`special_approval_id=NULL`（零已付不置「已退」），逐单写 `unlink` 审计（`actor=system:expire`）；`unlinkOrder` 对 `expired` 放行作锁竞争漏网兜底。否则 `/expire` 扫过后订单永久卡在 `special`，既不能正常流转也不能退款。
- **P1 过期判定移出付款事务**：新增只读谓词 `expiryDue`；付款路径在 `idem.run` 之前用独立事务 `preExpireApproval` 先落 `expired`，再在原事务只读抛 `APPROVAL_EXPIRED`（原先写入被 `tx` 回滚，审批永不真正过期；前端也无 `/expire` 入口）。
- **P1 部分退款不再释放整张关联**：`refundOrder` 仅在累计退款 ≥ 订单额时释放关联；否则保持 `active` 并按退款额下调 `linked_amount`，剩余可关联额度不再虚高死锁。
- **P2 退款额按实际归属**：`refundUnbound` 结清恢复订单时，`refund_amount` 按「绑定退款 + 未绑定退款 × 关联份额」封顶写入，不再无条件写订单总额、也不把只付了一部分的单标成全退；已是「已退」但金额偏低时 `topUpRefund` 补齐。
- **P2 全额按单退款恢复一般预算**：`refundOrder` 累计退款 ≥ 订单额时同步 `budget_type='general'`、清空 `special_approval_id`，后续退款不再 `NO_PAID_AMOUNT` 死路。
- **P2 匿名词边界**：删除用户时自由文本（事件 `reason`、规则 `change_reason`）用 JS 词边界替换，避免 `admin` 误伤 `administrator` / `sb_del_ux` 子串。
- **P3 解除按钮按状态**：有已付未退分期时禁用「解除」并提示，避免必 409；冒烟覆盖 stub + 禁用/启用/幂等键/toast。
- **测试**：新增过期释放关联与 `expired` 兜底解除、支付路径过期落库（分期/订单两路）、部分退款保关联后额度、全额退款恢复 general、退款额 800 非 1000、词边界匿名等回归；后端 12 套件 **525 项**、冒烟 **64 项 / 0 失败**全过。

## 第六轮评审修复（2026-11-30，未合并）

- **P2 未绑定已付不可解除**：`unlinkOrder` 在按单 `ORDER_HAS_PAID_SCHEDULE` 之后追加审批单维度校验——存在 `order_id IS NULL` 且已付未退的分期时返回 `APPROVAL_HAS_UNBOUND_PAID` 409。未绑定现金无法归属到任一关联单，解除后订单回一般报表、特殊预算现金仍计支出，同一笔钱重复计入。前端有未绑定已付时禁用全部「解除」按钮并提示先按审批单退清；错误码映射同步。
- **P3 监控误报**：`unlinked_approved` 增加 `EXISTS (schedules.status IN ('planned','overdue'))`——全额退款释放关联后只剩已付分期的审批单不再长期 warn。
- **P3 监控漏报**：`order_consistency` 并入「`budget_type='special'` 且无 active link」计数（detail 键 `special_no_active_link`），仍保持 19 项检查总数不变（冒烟/测试计数不动）。
- **测试**：新增未绑定已付 409 + 退清后可解除、关联释放后不误报/有待付仍 warn、special 无关联检出与清理回归；后端 12 套件 **533 项**、冒烟 **64 项 / 0 失败**全过。

## 第七轮评审修复（2026-11-30，未合并）

评审优先级：P2-5 → P2-6 → 四条 P3 → 补一条冒烟。

- **P2-5 监控 `link_amount` 口径**：恒等式改为 `关联金额 + 已退 = 采购单金额`（`price_paid × qty`）。部分退款会把 `linked_amount` 按退款额 1:1 下调，原「关联金额 = 订单金额」在部分退款后永久 FAIL，试运行告警不可信。`CHECK_LABEL`、监控 SQL、`MONITORING.sql` 第 7 项、冒烟 `MON_LABELS` 四处同步；回归：部分退款后 `linked 200 + 已退 100 = 300 → pass`。
- **P2-6 关联不得超剩余待付**：`linkOrder` 在 `LINK_EXCEEDS_APPROVED` 之后追加校验——无待付分期、或 `linkedAmount > Σ(planned/overdue)+0.005` → 新错误码 `LINK_EXCEEDS_PAYABLE` 409（`payable_total` / `payable_count` / `order_total`）。否则关联金额可超剩余待付，后续付款口径失真。前端错误映射同步；资金测试改写「额度内但无待付」用例并新增两笔正向（有待付可关联 / 额度耗尽回 `LINK_EXCEEDS_APPROVED`）。
- **P3-1 `preExpireApproval` 失败只记日志**：catch 打 `console.error('preExpireApproval failed:', approvalId, e.message)`，不再静默吞掉，试运行期间过期落库失败可追溯。
- **P3-2 支付路径属主校验前置**：`paySchedule` / `payOrder` / `prepaySchedule` 在 `idem.run` 之前用只读 join（分期/订单 → 审批 → 用户）确认 `username` 属主，非属主直接 404/403，不再先进写事务再回滚。
- **P3-3 `refundUnbound` 份额按订单总额**：份额分母改为 `price_paid × qty`（无金额时回退 `linked_amount`），`shareBase` 按 link.id 缓存；原先按 `linked_amount` 比例在部分关联时会低估退款归属。
- **P3-4 `release_blocked` 口径收紧**：仅当 `live>0 && releaseFuture && activeLinks>0 && pendingScheds.length>0` 才置 `release_blocked`；无待付分期时不再误报（`refundOrder` 原有 `future.length>0` 守卫对齐）。
- **冒烟补一条**：解除重拉详情后本单已退清 + 存在未绑定已付未退 → 首个「解除」按钮 `disabled` 且 title 含「未绑定」。
- **测试**：资金 122→125、监控 43→44；后端 12 套件 **537 项**、冒烟 **65 项 / 0 失败**全过。

## 第八轮评审修复（2026-11-30，未合并）

评审结论：第七轮代码可合并，无 P0/P1/P2；本轮为三条 P3。

- **P3-A 部分退款不再提前置「已退」**：`refundOrder` 仅在累计退款 ≥ 订单总额时写 `status='已退'`，部分退款保留原状态（如「已下单」），退款额与 `refunded_at` 照常记录。否则监控 `special_amount_month`（只统计 `已下单/已到/已归档`）会漏算这张仍在口径内的特殊单，列表按状态筛选也会少一张。测试期望同步更新。
- **P3-B 关联↔分期精确匹配（登记为已知限制）**：`LINK_EXCEEDS_PAYABLE` 是审批单总额级校验，不做订单与分期的精确匹配。单张订单小于某个待付分期时无法用该单绑定付款，但既有的「不绑定付款」（`order_id` 保持 NULL）路径仍可完成付款，故不硬拦；操作指引见「已知限制」。
- **P3-C 监控「已付未绑定」盲点**：`unlinked_approved` 的 `EXISTS` 条件扩为「有待付分期 **或** 有已付未退分期」。审批单分期全部付完但从未关联（或关联释放后仍有未退余额）时不再静默；真实全额退款（分期已退）仍不误报。`MONITORING.sql` 第 11 项同步；监控回归新增「已付未退且无生效关联 → warn」，并把原 P3-4 用例改成真实退款后的分期已退状态。
- **测试**：后端 12 套件 **538 项**、冒烟 **65 项 / 0 失败**全过。

## 已知限制（2026-11-30）

- **关联与分期非精确匹配**：`linkOrder` 只校验审批单剩余待付总额，不保证每张关联订单都能独立绑定付某一期。若订单金额小于某期待付金额，绑单付款会被 `PAY_EXCEEDS_ORDER` 拒绝，请改用「不绑定付款」完成该期付款；审批结清时关联会按规则释放并恢复订单一般预算。
- **关联未下单申请单会补建采购单（3.2.7）**：选中「申请单（未下单）」时，服务端按该供应商报价创建一张 `待下单` 正式单并把需求置为「已定点」；这是真实写入，关联成功后在采购页可见。若关联校验失败（额度/待付不足等），服务端会删除刚补建的单并回退需求状态；极端情况下回滚失败会留下可在采购页删除的待下单孤儿单并打印错误日志。
- **已归档完成单关联（3.2.7）**：允许把 `已归档` 采购单关联到特殊预算，用于审批晚于采购完成的场景；关联后该单历史金额从一般预算统计口径转入特殊预算，确认框会提示。
- **2026 试运行**：仅 12 月、不跨年；跨年结转留 v3.3.0。
- **监控为只读**：不提供任何金额修改入口；告警需人工处置。

## 硬性约束

- 未获用户明确授权：**不部署、不对生产库执行迁移、不 commit/push**。
- 两个 CLI 只执行 SELECT，并使用 `START TRANSACTION READ ONLY` + `ROLLBACK`；不会写库、不改快照。
- 生产服务目录是 `/opt/purchase-server`，环境变量在 `/etc/purchase-app/server.env`；本仓库 `/root/purchase-app/server` 是源目录。
- 监控/审计不提供任何金额修改入口；试运行期间年度上限修改需同一账号二次确认。
