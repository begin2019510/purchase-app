# 个人管家 v3.1.11

多用户采购、记账、待办与项目管理应用。线上前端部署在 Cloudflare Pages；生产业务 API 经 Pages Functions 代理到 Express 服务，MySQL 保存业务数据，服务器磁盘保存图片。飞书 Bitable 代码保留为兼容/回退路径，不能代表当前生产主存储。

## 当前生产架构

```text
PWA (Pages root) / Android (Capacitor www)
                   │ /api/*
                   ▼
Cloudflare Pages Functions ── JWT 校验、服务端令牌、用户身份转发
                   │ DATA_BACKEND=mysql
                   ▼
Nginx HTTPS → Express (127.0.0.1) → MySQL
                                  └→ /var/lib/purchase-app/images
```

运行开关和密钥存放在 Cloudflare 与服务器配置中，仓库不包含生产值。`DATA_BACKEND=mysql` 是生产配置基准；选择 MySQL 后若缺少 `SERVER_API_BASE` 或 `SERVICE_TOKEN`，Functions 会失败关闭，避免写入飞书。明确将 `DATA_BACKEND` 设为 `feishu`（或未设置）才会选择兼容路径。回退能力并非完全等价，项目阶段和交付物 API 仅由 MySQL 服务实现。

## 功能

### 采购管理（两级模型，v3.0.40 重构）
- 五步主流程：提交需求（名称/分类/预算区间）→ 选择供应商 → 下单试用（可选）→ 定点供应商 → 正式采购
- 两级结构：`purchase_needs`（决策容器）→ `purchase_suppliers`（对比层，打分/排序，不入账）→ `purchase_orders`（执行层，唯一记账单元，试用单+正式单）
- 多供应商横向对比：对比维度可增删，逐家打分、加权排序、试用结果对比
- 快速采购：单弹窗一步下单（≤¥50 免审），底层自动生成需求+供应商+已到正式单
- 记账口径：仅子单 已下单/已到/已归档 计入预算、周报月报、项目花费与分类统计
- 旧 `/api/items` 为完全兼容层（旧状态 8 态 ⇄ 新 6 态映射），外部集成（MCP 等）零改动可用
- 搜索过滤：按状态、分类筛选

### 记账
- 收支记录（类型、分类、金额、备注、时间）
- 日历视图：按天聚合，点击查看明细
- 列表视图：按时间线展示
- 图片附件：拍照/相册上传，前端压缩后存服务器磁盘，MySQL 保存图片元数据
- 导出 CSV/TSV

### AI 功能（MiMo）
- 自然语言记账：说句话自动解析金额/分类/时间
- 智能分类：输入备注时自动推荐分类+标签
- 财务分析报告：消费异常、省钱建议、趋势洞察
- 消费画像：深度分析消费习惯、生活方式
- 自然语言查询：问问题直接回答（如"这个月奶茶花了多少？"）

### 统计
- 本月总计卡片
- 采购/记账分类饼图
- 每日支出趋势折线图
- 每周支出柱状对比
- 独立「存下」页：收入按**所属月**计入（7月工资8月到账记7月）+ 到账日到天；各月收入/支出/存下（自 2026-07）；与记账页解耦
- 存下页「怎么算的」逐项拆解：收入−记账−采购−特批=存下，审计可对账
- **全局数据断点 2026-07**：记账/采购/统计/仪表盘等一切累计只从 7 月起算，此前不累计；月份导航不可早于 2026-07
- 支出分类排行
- 仪表盘：KPI 总览 + 可自定义图卡（范围/图型/维度/指标、隐藏排序，本机按账号保存）
- 审计：勾稽对账差异为 0 为否决线；检查项定位差异；时间线 + 操作日志证明无静默改账（原「数据透视」入口已替换，透视底层能力保留供仪表盘使用）
- 关键词组：把品牌/商品词归组（如 奶茶 = 喜茶/蜜雪/茶百道，API = Claude/OpenAI/token），按账号保存，行选「商品组」即可单独统计

### 推送提醒
- 飞书机器人推送（国内可用，无需 VPN）
- 每日 12:00/18:00 记账提醒
- 每天 10:00 归档检查（超3天未归档推送提醒）
- 每周日 12:03 周度汇总
- 每月1号 12:05 月度汇总

### 其他
- PWA 支持：添加到主屏幕，离线可用
- 暗色模式（跟随系统 + 手动切换）
- 骨架屏加载动画
- 下拉刷新
- 预算管理
- 固定支出管理

## 技术栈

| 层 | 技术 |
|----|------|
| 前端 | HTML + CSS + 原生 JS（模块化，无框架），PWA |
| API 前置层 | Cloudflare Pages Functions（JWT 校验、代理） |
| 业务服务 | Express（由 Nginx 暴露 TLS，服务监听 127.0.0.1） |
| 生产数据库 | MySQL（mysql2/promise） |
| 生产图片存储 | 服务器磁盘 + MySQL 图片元数据 |
| 兼容存储 | 飞书 Bitable / Cloudflare KV 旧路径（回退能力有限） |
| AI | MiMo API（xiaomimimo.com） |
| 认证 | JWT（HS256）+ PBKDF2 密码哈希 + Refresh Token |
| 推送 | 飞书自定义机器人 Webhook |
| 定时任务 | Cloudflare Worker Cron Triggers |
| 部署 | Cloudflare Pages + GitHub Actions（双通道） |

## 文件结构

```
purchase-app/
├── index.html              # 主页面（HTML 结构）
├── js/                     # 前端模块化 JS
│   ├── utils.js            # 版本号、工具函数（esc, toast, getMonth）
│   ├── auth.js             # 认证（登录/注册/JWT刷新/管理员/日志查看）
│   ├── api.js              # API 封装（采购/记账/预算/固定支出/图片）
│   ├── stats.js            # 统计图表（饼图/折线/柱状/排行）
│   ├── expense.js          # 记账渲染（列表/日历/周视图/CRUD）
│   ├── needs.js            # 新采购模块（需求/供应商对比/子单流转/需求详情）
│   ├── items.js            # 采购入口（快速采购弹窗/新旧接口回退/导出）
│   ├── ai.js               # AI 助手（记账/分类/分析/查询）
│   ├── budget.js           # 预算弹窗/导出
│   └── app.js              # 初始化/核心渲染/事件/离线检测/设置
├── theme.css               # 样式（主题+暗色模式+响应式）
├── sw.js                   # Service Worker（离线缓存+推送）
├── manifest.json           # PWA 清单
├── icon-192.png / icon-512.png
├── help.html               # 在线帮助文档
├── IMAGE_ARCH.md           # 图片存储架构说明
├── functions/              # Cloudflare Pages Functions（API）
│   └── api/
│       ├── _auth.js        # 公共认证模块（JWT/PBKDF2/Refresh Token/CORS）
│       ├── _proxy.js       # MySQL 反代（mysqlMode fail-closed / toServer 转发）
│       ├── auth.js         # 多用户认证（注册/登录/邀请码/管理员）
│       ├── items.js        # 旧采购 API：mysql 模式代理到 Express 兼容层，feishu 旧 CRUD
│       ├── needs/[[route]].js     # 新采购需求 API catch-all（mysql 模式代理）
│       ├── suppliers/[[route]].js # 供应商 API catch-all（mysql 模式代理）
│       ├── orders/[[route]].js    # 子采购单 API catch-all（mysql 模式代理）
│       ├── expenses.js     # 记账 CRUD
│       ├── images.js       # 图片 API（MySQL 模式代理到 Express）
│       ├── ai.js           # AI 代理（解析/分类/分析/画像/查询/评估）
│       ├── notify.js       # 飞书机器人消息推送
│       ├── budgets.js      # 预算存储
│       ├── recurring.js    # 固定支出存储
│       └── push/
│           ├── trigger.js  # 每日记账提醒
│           ├── summary.js  # 周度/月度汇总
│           └── archive-check.js # 归档检查（mysql 模式读子单，feishu 回退保留）
├── cron-worker/            # Cloudflare Worker Cron
│   ├── index.js            # 定时任务调度
│   └── wrangler.toml       # Worker 配置
├── .github/workflows/      # GitHub Actions 定时通知任务
│   ├── daily-reminder.yml
│   ├── archive-check.yml
│   ├── summary-weekly.yml
│   └── summary-monthly.yml
├── server/                 # Express 路由、MySQL 和图片磁盘存储
├── schema.sql              # MySQL 初始 schema
├── scripts/sync-ui.js      # 同步 Pages 前端、manifest 与图标到 Android webDir
├── www/                    # Capacitor Android webDir（由脚本同步）
└── _headers                # Cloudflare Pages 响应头
```

## 环境变量

### Cloudflare Pages

| 变量名 | 用途 |
|--------|------|
| `DATA_BACKEND` | 生产设为 `mysql`，选择 Express/MySQL 主路径 |
| `SERVER_API_BASE` | Express API 的 HTTPS 基础地址 |
| `SERVICE_TOKEN` | Pages Functions 到 Express 的服务鉴权 |
| `JWT_SECRET` | JWT 签名密钥 |
| `FEISHU_BOT_WEBHOOK` | 飞书机器人 Webhook |
| `MIMO_API_KEY` | MiMo AI API Key |
| `INVITE_CODE` | 注册邀请码（可重复使用） |
| `CRON_SECRET` | 定时推送接口密钥（必须配置；与 Worker/GitHub Actions 一致） |
| `IMAGE_STORE` | 旧图像与认证兼容路径使用的 KV namespace |

Express 服务器从 `/etc/purchase-app/db.env` 和 `/etc/purchase-app/server.env` 读取 MySQL、JWT、服务令牌及图片目录配置。具体生产值不应写入仓库。

### Cloudflare Worker (cron-worker)

| 变量名 | 用途 |
|--------|------|
| `API_BASE` | API 基础 URL（https://121212121.top） |
| `CRON_SECRET` | 调用密钥 |

## 认证系统

### 安全特性（v3.0）
- **密码哈希**: PBKDF2-SHA256（100,000 次迭代）+ 随机 salt
- **自动升级**: 旧版 SHA-256 用户登录时自动升级为 PBKDF2
- **JWT 会话**: HS256 签名，1小时 Access Token + 30天 Refresh Token
- **Token 轮换**: Refresh Token 使用后立即销毁，签发新的
- **登录限流**: 5次/15分钟，防止暴力破解
- **AI 限流**: 每用户每小时30次，防止滥用
- **输入校验**: 所有 API 端点有长度/范围/白名单校验

### 多用户（v2.6.0 新增）
1. **注册**：用户名 + 密码 + 邀请码 → 创建 MySQL 用户记录 → 返回 JWT
2. **登录**：用户名 + 密码 → 验证 → 返回 JWT + Refresh Token
3. **认证方式**：`Authorization: Bearer <jwt_token>`
4. **管理员**：`admin` 账户可创建邀请码、删除用户
5. **邀请码**：环境变量（可重复）+ KV 动态码（一次性）双模式

## 图片存储

详见 [IMAGE_ARCH.md](IMAGE_ARCH.md)

- 前端压缩（最长边 1600px, JPEG quality 0.92，体积超过约 2MB 时逐步降质；服务端单图上限 5MiB）
- 生产环境写入 `/var/lib/purchase-app/images/{username}`，MySQL `images` 表记录用户、文件 key、MIME 与大小
- `kv:key` 引用继续用于兼容旧数据；该前缀不表示生产新图片存入 Cloudflare KV
- GET 返回二进制图片（支持 `<img src>` 直接加载）
- 图片认证：`?token=jwt` 查询参数（浏览器 img 不支持自定义头）

## 部署

### Android 发布签名

发布构建通过环境变量读取签名信息，不要把 keystore 或密码提交到仓库：

```bash
ANDROID_KEYSTORE_PATH=/absolute/path/to/release-key.jks
ANDROID_KEYSTORE_PASSWORD=...
ANDROID_KEY_ALIAS=...
ANDROID_KEY_PASSWORD=...
```

缺少以上变量时，Gradle 会生成未签名的 release 构建产物；发布到应用商店前必须配置签名变量。

### Cloudflare Pages

```bash
# 安装依赖
npm install

# 部署
npx wrangler pages deploy . --project-name=purchase-app

# DATA_BACKEND、SERVER_API_BASE、SERVICE_TOKEN 和其它 secrets
# 在 Cloudflare Pages 项目设置中配置；生产 secret 不写入仓库或命令历史。
```

Express/MySQL 部署和备份需要在服务器上单独管理；先将 `schema.sql` 应用到目标数据库，再按服务器部署手册发布服务。MySQL 与图片目录应一起备份并做恢复演练。

### Cloudflare Worker Cron

```bash
cd cron-worker
npx wrangler deploy
```

### GitHub Actions

仓库内 GitHub Actions 用于定时通知；Pages 的部署由当前仓库工作流/Cloudflare 设置决定，不能据此推断生产 MySQL 或 server 配置已经成功。Android 打包前运行 `node scripts/sync-ui.js`，将 Pages 根目录前端同步到 Capacitor 的 `www/`。

## 版本历史

| 版本 | 日期 | 主要变更 |
|------|------|----------|
| v3.1.11 | 2026-11-19 | 采购对比新增「综合推荐」：需求可写整体结论并指定推荐供应商，详情页横幅+高亮；MCP `purchase.update` 可写 `recommendation`/`recommendSupplierId`（T0） |
| v3.1.10 | 2026-11-17 | 统计页新增「仪表盘」：KPI 四联（本月支出+环比、今年支出+笔数、采购/记账/固定、预算使用率）+ 4 张预设图卡；每卡可改范围/图型/维度/指标、可隐藏排序，布局按账号存本机；仅统计页入口、全屏独立页 |
| v3.1.9 | 2026-11-17 | 数据透视改为打开即图表：问题条一键出图、字段货架即时重绘；筛选收次级；表格作次级视图 |
| v3.1.7 | 2026-11-16 | 统计页新增数据透视：行/列/指标/范围/来源自由组合，分类/商品/平台/月份交叉汇总；新增按账号保存的关键词组（奶茶/API/日用品/衣服等），支持明细下钻、关键词过滤与 CSV 导出；采购分期按月拆入、未来期供不计，旧 [采购] 镜像不重复计入 |
| v3.1.6 | 2026-11-16 | 修复项目步骤可同时多个「进行中」：开始某步会把其它进行中步骤退回待开始；跳过步骤不再自动开始下一步；重复提交同一步骤不改时间/指针 |
| v3.1.5 | 2026-11-16 | 补强 Claude 对话恢复去重：历史只有半截回复时，补全并移除旧片段；只比较当前轮次，避免误删更早的相同内容 |
| v3.1.4 | 2026-11-15 | 修复手机端重新打开 Claude 对话时同一条回复显示两遍：恢复任务前先确认任务状态，已结束的任务直接复用历史回复、不再新建气泡，并清理残留任务标记；仍在生成时完成后也按历史内容去重 |
| v3.1.3 | 2026-11-15 | 「和 Claude 对话」改为独立整页 chat.html（不再弹窗）：桌面会话侧栏、手机抽屉、宽屏居中消息流、欢迎页快捷提问；轮询加快到约 0.8s 接近流式，新增停止生成并保留已输出内容；代码块语言标签与一键复制、AI 消息复制、完整 Markdown；手机键盘跟随与回到底部 |
| v3.1.2 | 2026-11-15 | 采购支持一需求定点多家供应商：每家一张正式单、独立记账；已定点后可追加定点/补供应商、逐家回退；最后一张在途正式单归档才完成需求 |
| v3.1.1 | 2026-11-14 | 采购审计修复：0 家供应商也能添加；删除供应商 500、退货后可重新归档、终态/并发状态校验；阶段项目预算可编辑、跟踪项目编辑信息后返回详情、截止日期类型；删除用户清理采购/跟踪数据；静默刷新与账目误删保护 |
| v3.1.0 | 2026-11-14 | 项目新增「长期跟踪」类型：目标→里程碑→记录→周/月汇总→结项；模板化字段与统计口径；详情表格/看板/仪表盘、自动汇总与结项报告；全局项目看板（KPI/分栏/筛选/快捷记一笔） |
| v3.0.44 | 2026-11-14 | 待办可取消（原因选填）、取消后停止提醒、详情/列表显示原因并可恢复 |
| v3.0.43 | 2026-11-09 | 老采购记录不再显示「预算待定」→「历史记录」；预算跟踪从 3.0.40 重构为新起点 |
| v3.0.42 | 2026-11-09 | 待办每日固定提醒时刻 daily_times（与截止提醒并存）；notify-todos 每 5 分钟按日期+时刻幂等推送 |
| v3.0.41 | 2026-11-09 | AI 拆步停止自动生成子待办：prompt/预览/保存/服务端四层去掉 todos；服务端忽略 steps[].todos；清理项目47 误生成的 15 条 |
| v3.0.40 | 2026-11-09 | 采购两级模型重构：需求→供应商对比（打分/试用）→定点→正式采购五步流程；快速采购保留（≤¥50 免审，自动生成需求+供应商+正式单）；旧 /api/items 兼容层（8 态⇄6 态映射）；记账口径统一为子单 已下单/已到/已归档 |
| v3.0.1 | 2026-10-29 | 设置 → 连接 Agent（MCP）：生成一次性安装链接，任意 agent 运行 install 即可自动注册 MCP、安装 skill 并换取独立凭据；链接 10 分钟内有效、只能使用一次，票据只放在 URL 片段中，不需要 App 密码 |
| v3.0.0（新版本线） | 2026-10-29 | 版本线重置为 3.0.0；全面安全与稳定性评审：登录限流按真实 IP、邀请码原子消费、图片跨账号隔离（含历史 KV 图回退授权）、字段/状态校验、待办月度续期原子领取、报告区间与跨年边界修正 |
| v4.0.61 | 2026-10-28 | 统计页同时展示最新周报与月报两张卡片，可分别查看；报告接口支持按周期读取，自动弹窗只弹最新生成的一份 |
| v4.0.60 | 2026-10-28 | 修复统计页/周报/月报把分期采购按全款显示：分期商品按每月分期金额计入，分类与平台合计和「直接+分期」一致；分期卡片标注「商品总价」避免误读 |
| v4.0.59 | 2026-10-27 | 项目步骤不必写满 6 步：只写 4 步时最后一步固定排第 6 步，中间空位收进「未使用」且不计进度；第 1/6 步强制完成、中间可跳过；待办与阶段彻底解绑 |
| v4.0.58 | 2026-10-25 | 项目模块可用性修复：待办分类可选、阶段时间精确到分钟、清单与阶段待办合一、记账后留在项目账本、阶段花费逐笔明细、步骤可折叠、首尾步强制完成其余可跳过、补全清单/阶段关系说明 |
| v3.0.0 | 2026-06-02 | 全面重构：前端模块化(9文件)/PBKDF2密码哈希/移除旧PIN认证/AI限流/输入校验/后端公共模块提取 |
| v2.11.0 | 2026-06-01 | 分期管理/固定支出自动记账/AI需求评估优化 |
| v2.10.0 | 2026-05-27 | 采购评估流程优化：新增购买理由输入、评估摘要窗口 |
| v2.9.0 | 2026-05-27 | 安全加固：登录限流/XSS修复/AI提示注入防护 |
| v2.8.0 | 2026-05-25 | AI 需求评估：输入商品名AI分析历史采购+预算 |
| v2.7.0 | 2026-05-24 | 导出增强/统计页重架/离线优化/帮助文档/代码审查修复 |
| v2.6.0 | 2026-05-23 | 代码重构：JS提取为独立文件；多用户登录系统 |
| v2.5.0 | 2026-05-20 | 归档功能 + 完整审批流 |
| v2.4.0 | 2026-05-20 | 采购审批流 + 暗色模式 + 记账图片附件 |
