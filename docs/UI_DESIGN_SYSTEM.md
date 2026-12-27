# UI 与动效规范

> v3.5.0「安静账本 Quiet Ledger」：在原有 `theme.css → ui-refresh.css → special-budget.css → exercises.css → ai-expense.css` 之上新增最终覆盖层 `aesthetic.css`。本层不改变任何业务字段、接口或交互逻辑，只统一视觉、图标与动效。

## 视觉原则

- **暖纸感中性底 + 单一靛蓝强调色**：背景 `#f4f3ef`、内容表面 `#fffefb`，层级由细描边与次级表面区分；强调色只用于主操作、当前导航、焦点与进度。
- **去装饰**：不用渐变、发光、重阴影和呼吸动画；采购卡左侧彩条改为彩色圆点；项目卡保留单个状态点。
- **排版优先**：金额使用 `font-variant-numeric: tabular-nums`；标题字重 550–600；弱化辅助文字与徽章，语义色低饱和。
- **静默反馈**：只在 hover/active 给轻微表面变化，删除等危险操作仅 hover 时变红；动效克制、可关闭。
- 保留采购、记账、统计、待办、项目五个入口及现有字段/业务行为，**品牌双环 L logo 不变**。
- 卡片优先呈现名称、金额/状态和一行上下文；辅助信息降低对比度。

## 共享 token（`aesthetic.css`）

| 类别 | Token | 浅色 | 暗色 |
|------|-------|------|------|
| 背景 | `--ui-bg` | `#f4f3ef` | `#111110` |
| 内容表面 | `--ui-surface` | `#fffefb` | `#1b1a18` |
| 次级表面 | `--ui-surface-2` | `#efede7` | `#252420` |
| 主文字 | `--ui-ink` | `#1f1e1a` | `#f2f0ea` |
| 次级文字 | `--ui-secondary` | `#55524b` | `#b9b5ac` |
| 辅助文字 | `--ui-muted` | `#85817a` | `#8f8a81` |
| 强调色 | `--ui-accent` | `#4f58c8` | `#98a0ff` |
| 强调文字 | `--ui-accent-ink` | `#3c45b3` | `#b9bfff` |
| 强调淡底 | `--ui-accent-soft` | `rgba(79,88,200,.10)` | `rgba(152,160,255,.14)` |
| 分隔线 | `--ui-line` | `rgba(43,39,28,.10)` | `rgba(235,225,205,.12)` |
| 强分隔线 | `--ui-line-strong` | `rgba(43,39,28,.18)` | `rgba(235,225,205,.22)` |
| 语义色 | `--ui-green/red/orange` | `#2f7a56 / #c0494e / #ab6a28` | 提亮适配暗色 |
| 底部导航底 | `--lg-nav-bg` | `rgba(255,254,251,.92)` | `rgba(27,26,24,.92)` |
| 圆角 | `--ui-radius-sm/md/lg` | `12 / 17 / 22px` | 同左 |
| 阴影 | `--ui-shadow` | 低对比两层阴影 | 更深、更淡 |

- 所有 legacy 别名（`--bg/--card/--text/--muted/--border/--pri/--pri-g/--pri-light/--green/--red/--orange/--shadow*` 等）在 `body, body.dark, :root[data-theme="dark"]` 下重新绑定到 `--ui-*`，因此显式暗色、系统暗色和 `data-bg` 背景主题都能正确取到新 token。
- 页面沿用原字号：页面标题约 21px、卡片标题 15–17px、正文 14–16px、辅助标签 10.5–12px。表单输入保持至少 44px 高度，触控目标不依赖悬停状态。

## 图标系统

- 使用 `index.html` 内的 SVG sprite（`<symbol id="i-...">`），JS 统一通过 `uiIcon(name, cls)`（`js/utils.js`）输出 `<svg class="ui-ico"><use href="#i-..."/></svg>`。
- 业务 JS 与页面模板不再使用 emoji 作为功能图标、徽标图标或按钮图标（统计、项目、待办、记账等已清理）。
- 线条风格：`stroke-width: 1.7–1.8`，无填充；header 图标 19px、tab 16px、FAB 22px、行内 meta 13px，尺寸由组件上下文统一指定。

## 组件规范

- **Header**：毛玻璃 `color-mix(--ui-bg 86%)` + 14px blur；图标按钮 36px 透明圆形；顶部安全区 `calc(max(env(safe-area-inset-top), 14px) + 8px)`；`.header-version` 弱化为辅助文字。
- **Tabs**：透明底、选中项 2px accent 下划线；移动端首屏选中态同步覆盖暗色高特异性规则。
- **搜索与 chips**：搜索框 12px 圆角；选中 chip 用 `--ui-accent-soft` 底 + accent 细描边 + `--ui-accent-ink` 文字，不用实心色块。
- **采购卡**：去左侧彩条，`::before` 7px 状态圆点；总价不截断、用 ink 色；右侧操作竖排 34px 图标按钮，默认 muted，仅 hover 删除变红。
- **徽章**：统一 10.5px / `padding: 3px 7px`，暖黄（待评估）、accent（待审批/对比中）、紫（已审批/已定点）、棕橙（已下单）、绿（已到/推荐/已完成）、红（已退）、中性（已归档/已取消）；分类徽章用 `--ui-surface-2`。
- **记账**：可用池/周卡用表面层级与细进度条；周卡用 `week-bar[data-state]` 语义色；金额 `tabular-nums`，正负号用语义色。
- **存下**：hero 三格桌面三列带竖线；账本、月表、收入列表统一于卡片与 hairline；月表当前月高亮用 accent-soft。
- **待办**：hero 轻量化；chip/到期标签弱化为辅助文字；移动端内容区 `padding: 0 14px 8px` 保持边距。
- **项目**：单状态点；当前项目用强描边+轻阴影，不呼吸；状态徽章与标签低饱和；交付物图标用 `uiIcon('link'|'inbox'|'book'|'receipt')`。
- **统计**：顶部改为分段控件；预算瀑布流大数字 34px/600，进度条 6px，明细卡用 `--ui-surface-2`。
- **设置与弹窗**：设置面板图标 30px `--ui-surface-2` 底，危险项用红；弹窗 17–22px 圆角 + 轻阴影；主按钮 accent 实色；toast 用 ink 底。
- **登录**：安静纸面卡片，输入框轻微底色，主按钮 accent。
- **底部导航**：半透明表面 + 18px blur + 轻阴影，24px 圆角；`.nav-item` 44px，图标 21px，文字 10.5px；选中项用纯色 pill，不用高亮环。
- **FAB**：52px accent 圆形主按钮（`+` SVG）；极速采购 42px 表面色圆角按钮（闪电 SVG）。

## 动效

- Token：`--ui-fast: 120ms`、`--ui-mid: 230ms`、`--ui-ease: cubic-bezier(.2,.75,.25,1)`。
- 只对 opacity、transform、背景色和边框色做轻量变化；不动画化模糊滤镜。
- 卡片入场：`animFade` = opacity + `translateY(6px)`，230ms；弹层用 `uiSheetIn`；勾选用 `uiCheck`。
- 去掉重复动画：项目 live 点/标签、导航高亮环、采购卡进度动画等呼吸/脉冲效果均关闭。
- 列表排序/数据刷新不触发整屏重播；长列表不加逐项延迟入场。
- `prefers-reduced-motion: reduce` 下关闭位移、重复动画和滚动平滑；`prefers-reduced-transparency: reduce` 下取消 header/nav 的 backdrop blur；`prefers-contrast: more` 下加深分隔线与辅助文字、强化 chip 描边。

## 主题、屏幕与端

- **暗色**：显式 `.dark`、`[data-theme=dark]` 与系统 `prefers-color-scheme: dark` 都使用暗色 `--ui-*`，并覆盖 `body.dark .chip.active` / `.tab.active` / `.badge-*` 等高特异性旧规则。
- **背景主题**：`body[data-bg]` 的非暗色暖色主题仍可生效，同时保持文字与分隔线对比度。
- 页面顶部安全区使用与当前表面一致的背景，底部导航与 sheet 使用 `env(safe-area-inset-*)`。
- 390px / 380px 窄屏单列布局（存下 hero 改为纵向、采购卡 padding 收窄、待办不留贴边）；桌面（≥768/≥1024）限制内容宽度 900px 并避免卡片无限拉宽。
- PWA 与 Capacitor `www/` 使用同一份根目录 HTML/CSS/JS/Service Worker；由 `node scripts/sync-ui.js` 同步（白名单已含 `aesthetic.css`）。`_headers` 对 `/aesthetic.css` 设 immutable 长缓存；`sw.js` CACHE 版本号随发版升级（v3.5.0 为 `v236`）。
- Capacitor 原生触觉仍由现有功能能力检测决定，本次没有强制启用设备震动。

## 模块交互结构

- 采购过滤器使用带 `aria-pressed` 的按钮并委托处理状态/分类选择；采购卡的主要详情操作与批量选择、编辑、删除分离，避免可点击容器里嵌套多个操作按钮。
- 待办列表行使用 article 容器，标题/摘要由独立主按钮打开详情，完成按钮单独切换状态。
- 项目卡使用可聚焦的 article，支持鼠标、Enter 与 Space 打开详情。
- 记账明细与统计报告卡使用语义化 section/article，并在可操作卡片上提供键盘激活。
- 采购、记账、待办、项目与报告继续使用既有中文字段和 API 映射；视觉层改造不改变服务器数据契约、不改变业务逻辑。

## 验证与回滚

- 截图回归脚本：`/root/uipreview/shot.mjs`（Playwright-core headless_shell；仅 `--no-sandbox --disable-dev-shm-usage`；外层 `timeout -k 5 90 node shot.mjs /root/uipreview/out <prefix> light|dark`，一次只跑一个 Chromium）。输出各 tab、设置面板、登录页与桌面视图；浅色/暗色请使用不同 prefix 避免覆盖。
- 回滚：删除 `aesthetic.css`，还原 `index.html`（去掉 aesthetic.css link 与 FAB/header 图标替换）、`js/utils.js`（APP_VERSION/CHANGELOG/uiIcon）、`sw.js`（CACHE v235 与 3.5.0 资源）、`_headers`、`scripts/sync-ui.js` 及改过的 JS 文件后重新 `node scripts/sync-ui.js`。
