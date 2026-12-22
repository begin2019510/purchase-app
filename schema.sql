-- 个人管家 MySQL Schema（迁移方案 §3，2026-10-16）
-- 库：purchase_app（utf8mb4）；列↔前端中文 JSON 键映射见行尾注释
-- API 层（/opt/purchase-server）负责 DB 列 ↔ Bitable 风格中文 JSON 的双向映射

CREATE DATABASE IF NOT EXISTS purchase_app CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE purchase_app;

-- ===== 用户 =====
CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(50) NOT NULL UNIQUE,
  password_hash CHAR(64) NOT NULL,                -- v1=SHA256(salt+pwd) / v2=PBKDF2-SHA256-100k
  salt          CHAR(32) NOT NULL,
  hash_version  TINYINT NOT NULL DEFAULT 1,
  is_admin      TINYINT NOT NULL DEFAULT 0,
  invite_code   VARCHAR(40) NULL,
  invite_type   VARCHAR(10) NULL,                 -- env|dynamic
  feishu_app_id     VARCHAR(64) NULL,             -- 灾备同步凭证（注册用户独立 App）
  feishu_app_secret VARCHAR(128) NULL,
  bitable_json  JSON NULL,                        -- {purchaseApp,purchaseTable,...} 飞书灾备定位
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ===== 刷新令牌（存 sha256(token)，与原 KV raw-key 等效但更安全）=====
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NOT NULL,
  revoked    TINYINT NOT NULL DEFAULT 0,
  KEY idx_user (user_id),
  KEY idx_exp (expires_at)
) ENGINE=InnoDB;

-- ===== Agent 一次性安装票据（MCP 自动安装链接）=====
-- 只存 SHA-256 哈希；10 分钟有效、只能兑换一次；兑换后签发独立的 refresh token。
CREATE TABLE IF NOT EXISTS agent_tickets (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  ticket_hash CHAR(64) NOT NULL UNIQUE,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at  DATETIME NOT NULL,
  used_at     DATETIME NULL,
  ip          VARCHAR(64) NULL,
  KEY idx_user (user_id),
  KEY idx_exp (expires_at)
) ENGINE=InnoDB;

-- ===== 采购记录 =====  ← 商品名称/平台/分类/单价/数量/状态/日期/备注/图片
CREATE TABLE IF NOT EXISTS purchases (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id            INT UNSIGNED NOT NULL,
  name               VARCHAR(200) NOT NULL,       -- 商品名称
  platform           VARCHAR(20) NULL,            -- 平台
  category           VARCHAR(30) NULL,            -- 分类
  price              DECIMAL(10,2) NOT NULL DEFAULT 0,   -- 单价
  qty                INT NOT NULL DEFAULT 1,      -- 数量
  status             VARCHAR(10) NOT NULL DEFAULT '待审批', -- 待审批/已审批/已下单/已到/已退/已归档
  date_ms            BIGINT NULL,                 -- 日期（毫秒时间戳）
  note               TEXT NULL,                   -- 备注
  image_ref          TEXT NULL,                   -- 图片（kv:key 或阶段图 JSON）
  created_at_text    VARCHAR(30) NULL,            -- 创建时间（原样保留文本）
  approved_at        VARCHAR(30) NULL,            -- 审批时间
  ordered_at         VARCHAR(30) NULL,            -- 下单时间
  arrived_at         VARCHAR(30) NULL,            -- 到货时间
  archived_at        VARCHAR(30) NULL,            -- 归档时间
  eval_summary       TEXT NULL,                   -- 评估摘要（AI）
  buy_reason         TEXT NULL,                   -- 购买理由
  budget_range       VARCHAR(50) NULL,            -- 预算区间
  cancel_reason      VARCHAR(200) NULL,           -- 取消原因
  installments       INT NOT NULL DEFAULT 0,      -- 分期期数（0=非分期）
  installment_amount DECIMAL(10,2) NULL,          -- 分期金额
  installment_start  VARCHAR(10) NULL,            -- 分期开始月 'YYYY-MM'
  installment_paid   INT NOT NULL DEFAULT 0,      -- 分期已还
  is_quick           TINYINT NOT NULL DEFAULT 0,  -- 极速==='1' → 极速免审
  is_virtual         TINYINT NOT NULL DEFAULT 0,  -- 虚拟商品（API/服务器/会员等，无需物流）
  project_id         BIGINT UNSIGNED NULL,        -- 关联项目（项目花费聚合）
  phase_idx          TINYINT NULL,                -- 关联项目阶段 P0~P5
  ext_id             VARCHAR(40) NULL,            -- 飞书 record_id（灾备同步；生产库已有此列）
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_user_date (user_id, date_ms),
  KEY idx_user_status (user_id, status)
) ENGINE=InnoDB;
-- ↑ 旧单层采购表：迁移（migrate-purchase-needs.js）后冻结为只读备份，新写入走下方三表

-- ===== 采购需求（父 · 决策容器）PURCHASE-REDESIGN §2.1 =====
CREATE TABLE IF NOT EXISTS purchase_needs (
  id                    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id               INT UNSIGNED NOT NULL,
  name                  VARCHAR(200) NOT NULL,           -- 想买什么
  category              VARCHAR(30) NULL,                -- 分类
  budget_min            DECIMAL(10,2) NULL,              -- 预算区间下限
  budget_max            DECIMAL(10,2) NULL,              -- 预算区间上限
  status                VARCHAR(10) NOT NULL DEFAULT '对比中', -- 对比中|已定点|已完成|已取消
  dimensions            JSON NULL,                       -- [{key,label,weight}] 默认五维
  selected_supplier_id  BIGINT UNSIGNED NULL,            -- 定点的供应商
  project_id            BIGINT UNSIGNED NULL,            -- 项目关联（上移到需求级）
  phase_idx             TINYINT NULL,                    -- P0~P5
  is_virtual            TINYINT NOT NULL DEFAULT 0,      -- 虚拟商品
  is_quick              TINYINT NOT NULL DEFAULT 0,      -- 快速采购生成
  buy_reason            TEXT NULL,                       -- 迁移留存（不进新流程）
  eval_summary          TEXT NULL,                       -- 综合推荐（对比结论，agent/用户可写）
  recommend_supplier_id BIGINT UNSIGNED NULL,            -- 综合推荐的供应商（推荐 ≠ 定点）
  cancel_reason         VARCHAR(200) NULL,
  decided_at            DATETIME NULL,                   -- 定点时间
  ext_id                VARCHAR(40) NULL,                -- 飞书 record_id（迁移时继承旧 purchases.ext_id）
  legacy_purchase_id    BIGINT UNSIGNED NULL,            -- 迁移来源旧 id（幂等/反向脚本用）
  created_at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_legacy (legacy_purchase_id),
  KEY idx_user_status (user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===== 供应商（对比层 · 永不入账）PURCHASE-REDESIGN §2.2 =====
CREATE TABLE IF NOT EXISTS purchase_suppliers (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  need_id     BIGINT UNSIGNED NOT NULL,
  name        VARCHAR(120) NOT NULL,             -- 谁：品牌/店家
  platform    VARCHAR(20) NULL,                  -- 拼多多|淘宝|京东|抖音|其他
  price       DECIMAL(10,2) NULL,                -- 报价（对比显示；与实付分离）
  image_ref   TEXT NULL,                         -- 供应商图片
  pros        TEXT NULL,                         -- 优点
  cons        TEXT NULL,                         -- 缺点
  note        TEXT NULL,                         -- 备注
  scores      JSON NULL,                         -- {dimKey: 1..5}
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_need (need_id),
  CONSTRAINT fk_supplier_need FOREIGN KEY (need_id) REFERENCES purchase_needs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===== 子采购单（执行层 · 唯一记账单元）PURCHASE-REDESIGN §2.3 =====
CREATE TABLE IF NOT EXISTS purchase_orders (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id            INT UNSIGNED NOT NULL,
  need_id            BIGINT UNSIGNED NOT NULL,
  supplier_id        BIGINT UNSIGNED NULL,        -- 关联供应商（转正/试用回溯）
  role               VARCHAR(8) NOT NULL DEFAULT 'formal', -- trial|formal
  qty                INT NOT NULL DEFAULT 1,
  price_paid         DECIMAL(10,2) NOT NULL DEFAULT 0,     -- 实付（默认继承报价）
  status             VARCHAR(10) NOT NULL DEFAULT '待下单',
       -- 待下单|已下单|已到|已退|已归档|已取消（无待评估/待审批/已审批）
  installments       INT NOT NULL DEFAULT 0,
  installment_amount DECIMAL(10,2) NULL,
  installment_start  VARCHAR(10) NULL,            -- YYYY-MM
  installment_paid   INT NOT NULL DEFAULT 0,
  date_ms            BIGINT NULL,                 -- 购买日期（毫秒）
  image_ref          TEXT NULL,                   -- 阶段图 JSON {状态:kv:key}
  note               TEXT NULL,
  is_quick           TINYINT NOT NULL DEFAULT 0,
  -- v3.2.0 特殊预算：普通单默认 general，关联审批后转 special
  budget_type        VARCHAR(10) NOT NULL DEFAULT 'general',
  special_approval_id BIGINT UNSIGNED NULL,
  paid_at            DATETIME NULL,                -- 特殊预算付款时间
  refunded_at        DATETIME NULL,                -- 特殊预算退款时间
  refund_amount      DECIMAL(12,2) NOT NULL DEFAULT 0.00, -- 特殊预算累计退款
  created_at_text    VARCHAR(30) NULL,            -- 创建时间（沿用文本）
  approved_at        VARCHAR(30) NULL,            -- 兼容层审批时间（旧前端 stepper 用）
  ordered_at         VARCHAR(30) NULL,
  arrived_at         VARCHAR(30) NULL,
  archived_at        VARCHAR(30) NULL,
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_need (need_id),
  KEY idx_user_status (user_id, status),
  KEY idx_user_budget (user_id, budget_type),
  CONSTRAINT fk_order_need FOREIGN KEY (need_id) REFERENCES purchase_needs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ===== 记账记录 =====  ← 类型/金额/分类/日期/备注/图片/分摊周数/分摊开始周
CREATE TABLE IF NOT EXISTS expenses (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id          INT UNSIGNED NOT NULL,
  type             VARCHAR(4) NOT NULL DEFAULT '支出',   -- 支出|收入
  amount           DECIMAL(10,2) NOT NULL DEFAULT 0,    -- 金额
  category         VARCHAR(30) NULL,                    -- 分类
  date_ms          BIGINT NULL,                         -- 日期（毫秒，精确时间）
  note             TEXT NULL,                           -- 备注
  image_ref        MEDIUMTEXT NULL,                 -- 图片（kv:key 或小图内联）
  split_weeks      INT NULL,                            -- 分摊周数（跨周分摊）
  split_start_week VARCHAR(10) NULL,                    -- 分摊开始周 'YYYY-MM'
  project_id       BIGINT UNSIGNED NULL,                -- 关联项目（项目花费聚合）
  phase_idx        TINYINT NULL,                        -- 关联项目阶段 P0~P5
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_user_date (user_id, date_ms)
) ENGINE=InnoDB;

-- ===== 待办 =====  ← 标题/描述/截止日期/优先级/分类/状态/重复/子任务/图片/关联类型/关联ID/完成时间/项目ID
CREATE TABLE IF NOT EXISTS todos (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      INT UNSIGNED NOT NULL,
  title        VARCHAR(300) NOT NULL,
  description  TEXT NULL,
  due_ms       BIGINT NULL,
  priority     VARCHAR(4) NULL DEFAULT '中',    -- 高|中|低
  category     VARCHAR(10) NULL DEFAULT '其他',
  status       VARCHAR(6) NOT NULL DEFAULT '待办', -- 待办|进行中|已完成|已取消
  `repeat`     VARCHAR(4) NOT NULL DEFAULT '无',   -- 无|每天|每周|每月
  subtasks     MEDIUMTEXT NULL,                   -- JSON 字符串原样存
  image_ref    MEDIUMTEXT NULL,
  link_type    VARCHAR(4) NULL DEFAULT '无',      -- 无|采购|记账
  link_id      VARCHAR(40) NULL,                  -- 关联记录 id（字符串）
  completed_ms BIGINT NULL,
  project_id   VARCHAR(40) NULL,                  -- 关联项目 id（字符串 rec_<id>）
  phase_idx    TINYINT NULL,                      -- 关联项目阶段 P0~P5
  tags         TEXT NULL,                         -- 标签（JSON 串）
  sort_no      INT NOT NULL DEFAULT 0,            -- 排序
  reminders    TEXT NULL,                         -- 提醒（JSON 串，截止前分钟档）
  daily_times  VARCHAR(200) NULL,                 -- 每日固定提醒时刻 JSON ["09:00","18:00"]
  cancel_reason VARCHAR(500) NULL,                -- 取消原因（选填，仅 status=已取消 时有意义）
  due_iso      VARCHAR(60) NULL,                  -- 截止日期ISO
  notified_due_ms BIGINT NULL,                    -- 到期提醒已发送对应的 due_ms（去重）
  notified_rems VARCHAR(200) NULL,                -- 多档提前提醒已发档位 JSON
  notified_daily VARCHAR(200) NULL,               -- 每日固定提醒已发 YYYY-MM-DD|HH:MM,HH:MM
  notify_morning_date DATE NULL,                  -- 早间摘要已发送日期
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_user_status (user_id, status),
  KEY idx_user_due (user_id, due_ms)
) ENGINE=InnoDB;

-- ===== 项目 =====  ← 名称/描述/截止日期/状态/颜色/进度
CREATE TABLE IF NOT EXISTS projects (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  description TEXT NULL,
  due_ms      BIGINT NULL,
  status      VARCHAR(6) NOT NULL DEFAULT '进行中',  -- 进行中|已完成|已归档
  color       VARCHAR(20) NULL,
  budget      DECIMAL(10,2) NULL,               -- 目标预算
  progress    INT NOT NULL DEFAULT 0,
  parent_id   VARCHAR(40) NULL,                  -- 父项目ID（旧数据只读）
  due_iso     VARCHAR(60) NULL,                  -- 截止日期ISO
  current_phase TINYINT NOT NULL DEFAULT 0,      -- 阶段指针 0~5
  legacy_flag   TINYINT NOT NULL DEFAULT 0,      -- 旧层级项目只读标记
  project_type  VARCHAR(10) NOT NULL DEFAULT 'plan', -- plan=阶段计划 | track=长期跟踪
  track_fields  MEDIUMTEXT NULL,                 -- 跟踪项目字段定义 JSON
  track_config  MEDIUMTEXT NULL,                 -- 跟踪项目统计/看板配置 JSON
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_user (user_id, status)
) ENGINE=InnoDB;

-- ===== 单行 JSON 文档类 =====
CREATE TABLE IF NOT EXISTS budgets (         -- KV budget:{user}
  user_id    INT UNSIGNED PRIMARY KEY,
  data       JSON NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS recurring (       -- KV recurring:{user}
  user_id    INT UNSIGNED PRIMARY KEY,
  data       JSON NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS cats (            -- KV cats:{user} 自定义分类 {list:[{n,e}],icons:{...}}
  user_id    INT UNSIGNED PRIMARY KEY,
  data       JSON NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS push_subs (       -- KV webpush:{user} APNs 订阅
  user_id    INT UNSIGNED PRIMARY KEY,
  endpoint   VARCHAR(512) NOT NULL,
  data       JSON NOT NULL,                  -- {subscription:...}
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS reports (         -- KV report:latest:{user}
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      INT UNSIGNED NOT NULL,
  period       VARCHAR(20) NOT NULL,          -- '2026-W3'|'2026-09'
  rtype        VARCHAR(6) NOT NULL,           -- week|month
  data         JSON NOT NULL,
  generated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id, generated_at)
) ENGINE=InnoDB;

-- ===== 图片元数据（文件在 /var/lib/purchase-app/images/{user_id}/{file_key}）=====
CREATE TABLE IF NOT EXISTS images (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  file_key   VARCHAR(80) NOT NULL UNIQUE,     -- {uuid}.{ext}
  filename   VARCHAR(200) NULL,
  mime       VARCHAR(60) NULL,
  size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id)
) ENGINE=InnoDB;

-- ===== 邀请码（替代 KV dynamic_invites 大数组）=====
CREATE TABLE IF NOT EXISTS invites (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code       VARCHAR(40) NOT NULL UNIQUE,
  created_by VARCHAR(50) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used       TINYINT NOT NULL DEFAULT 0,
  used_at    DATETIME NULL,
  used_by    VARCHAR(50) NULL
) ENGINE=InnoDB;

-- ===== 操作日志（替代 KV log:{date}:{ts}）=====
CREATE TABLE IF NOT EXISTS op_logs (
  id         BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  log_date   DATE NOT NULL,
  username   VARCHAR(50) NULL,
  action     VARCHAR(30) NOT NULL,
  detail     TEXT NULL,
  ip         VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_date_user (log_date, username)
) ENGINE=InnoDB;

-- ===== 登录限流（替代 KV login_fail:{ip}）=====
CREATE TABLE IF NOT EXISTS login_fails (
  ip         VARCHAR(45) PRIMARY KEY,
  times      JSON NOT NULL,                   -- [ts...] 15 分钟窗口
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- ===== P0~P5 阶段（PROJECT-PHASE-DESIGN）=====
CREATE TABLE IF NOT EXISTS project_phases (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  phase_idx TINYINT NOT NULL,
  display_name VARCHAR(50) NULL,
  status VARCHAR(8) NOT NULL DEFAULT 'todo',     -- todo|doing|done|skipped
  note TEXT NULL,
  budget DECIMAL(10,2) NULL,                    -- 本步预算（可空，与项目总预算独立）
  planned_start_ms BIGINT NULL,                -- 规划开始
  planned_end_ms BIGINT NULL,                  -- 规划完成（里程碑日期）
  started_at_ms BIGINT NULL,                   -- 实际开始
  finished_at_ms BIGINT NULL,                  -- 实际完成
  UNIQUE KEY uq_project_phase (project_id, phase_idx),
  KEY idx_project (project_id)
) ENGINE=InnoDB;

-- 长期跟踪项目的表格行；record_date 存 CHAR(10) 的 YYYY-MM-DD，避免 DATE 驱动的时区换算
CREATE TABLE IF NOT EXISTS project_records (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  project_id  BIGINT UNSIGNED NOT NULL,
  record_date CHAR(10) NULL,
  data        MEDIUMTEXT NULL,                 -- JSON：{字段key: 值}
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_user_project_date (user_id, project_id, record_date),
  KEY idx_project (project_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS phase_items (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT UNSIGNED NOT NULL,
  phase_idx TINYINT NOT NULL,
  title VARCHAR(300) NOT NULL,
  done TINYINT NOT NULL DEFAULT 0,
  image_ref VARCHAR(500) NULL,
  note TEXT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  completed_ms BIGINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_project_phase (project_id, phase_idx)
) ENGINE=InnoDB;

-- 项目交付物（链接/图片/视频/文本；phase_idx 可空=项目级）
CREATE TABLE IF NOT EXISTS project_deliverables (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  project_id BIGINT UNSIGNED NOT NULL,
  phase_idx TINYINT NULL,
  type VARCHAR(10) NOT NULL,
  title VARCHAR(200) NOT NULL,
  url VARCHAR(2000) NOT NULL DEFAULT '',
  image_ref VARCHAR(500) NOT NULL DEFAULT '',
  note TEXT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_pd_user_project (user_id, project_id),
  KEY idx_pd_project (project_id)
) ENGINE=InnoDB;

-- ===== 特殊预算 v3.2.0/v3.2.1（与 server/scripts/migrate-special-budget*.js 保持一致）=====
-- 年度规则配置（按年度+版本，修改不覆盖历史）
CREATE TABLE IF NOT EXISTS special_budget_rules (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  year SMALLINT NOT NULL,
  annual_cap DECIMAL(12,2) NOT NULL,
  monthly_regular_cap DECIMAL(12,2) NOT NULL DEFAULT 800.00,
  saturday_rate DECIMAL(5,4) NOT NULL DEFAULT 0.1000,
  large_threshold DECIMAL(12,2) NOT NULL DEFAULT 800.00,
  cross_year_allowed TINYINT NOT NULL DEFAULT 0,
  effective_from DATETIME NOT NULL,
  effective_to DATETIME NULL,
  rule_version VARCHAR(20) NOT NULL,
  changed_by VARCHAR(64) NOT NULL,
  change_reason VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_year_version (year, rule_version),
  KEY idx_year_effective (year, effective_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 审批单（v3.2.1 增加分期字段与 type/status 索引）
CREATE TABLE IF NOT EXISTS special_budget_approvals (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  approval_no VARCHAR(32) NOT NULL,
  username VARCHAR(64) NOT NULL,
  type VARCHAR(10) NOT NULL,
  purpose VARCHAR(500) NOT NULL,
  requested_amount DECIMAL(12,2) NOT NULL,
  approved_amount DECIMAL(12,2) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending',
  rule_version VARCHAR(20) NOT NULL,
  applied_at DATETIME NOT NULL,
  approved_at DATETIME NULL,
  expires_at DATETIME NULL,
  second_confirmed_by VARCHAR(64) NULL,
  second_confirmed_at DATETIME NULL,
  parent_id BIGINT UNSIGNED NULL,
  note TEXT NULL,
  installments INT NOT NULL DEFAULT 1,
  first_year SMALLINT NULL,
  first_month TINYINT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_approval_no (approval_no),
  KEY idx_user_status (username, status),
  KEY idx_applied (applied_at),
  KEY idx_parent (parent_id),
  KEY idx_type_status (type, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 分期计划（含已付/已退/已释放状态）
CREATE TABLE IF NOT EXISTS special_budget_schedules (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  approval_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NULL,
  seq INT NOT NULL,
  due_date DATE NOT NULL,
  year SMALLINT NOT NULL,
  month TINYINT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'planned',
  paid_at DATETIME NULL,
  refunded_at DATETIME NULL,
  refund_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_approval_seq (approval_id, seq),
  KEY idx_year_month (year, month),
  KEY idx_order (order_id),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 审批单与采购单关联（退款后释放，余额可复用）
CREATE TABLE IF NOT EXISTS special_budget_links (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  approval_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  link_type VARCHAR(16) NOT NULL,
  linked_amount DECIMAL(12,2) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'active',
  linked_at DATETIME NOT NULL,
  released_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_approval_order (approval_id, order_id),
  KEY idx_order (order_id),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 全量审计事件（提交/审批/关联/付款/退款/释放/配置/快照）
CREATE TABLE IF NOT EXISTS special_budget_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  approval_id BIGINT UNSIGNED NULL,
  order_id BIGINT UNSIGNED NULL,
  schedule_id BIGINT UNSIGNED NULL,
  event_type VARCHAR(20) NOT NULL,
  amount DECIMAL(12,2) NULL,
  actor VARCHAR(64) NOT NULL,
  at DATETIME(3) NOT NULL,
  ip VARCHAR(45) NULL,
  reason VARCHAR(500) NULL,
  before_json JSON NULL,
  after_json JSON NULL,
  rule_version VARCHAR(20) NULL,
  KEY idx_approval (approval_id),
  KEY idx_order (order_id),
  KEY idx_at (at),
  KEY idx_type (event_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 月度快照（D0 基线与日对账）
CREATE TABLE IF NOT EXISTS special_budget_snapshots (
  year SMALLINT NOT NULL,
  month TINYINT NOT NULL,
  annual_cap DECIMAL(12,2) NOT NULL,
  annual_committed DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  annual_paid DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  annual_refunded DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  annual_released DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  annual_remaining DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  monthly_regular_cap DECIMAL(12,2) NOT NULL DEFAULT 800.00,
  monthly_regular_approved DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  monthly_installment_due DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  monthly_cash DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  future_commitments_json JSON NULL,
  generated_at DATETIME NOT NULL,
  PRIMARY KEY (year, month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 写操作幂等键（v3.2.1）
CREATE TABLE IF NOT EXISTS special_budget_idempotency (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL,
  scope VARCHAR(40) NOT NULL,
  idem_key VARCHAR(64) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status_code SMALLINT NOT NULL DEFAULT 0,
  response_json MEDIUMTEXT NOT NULL,
  resource_id BIGINT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_scope_key (username, scope, idem_key),
  KEY idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- AI 支出分析：用户级模型供应商配置（API Key 仅存加密密文与末四位提示）
CREATE TABLE IF NOT EXISTS ai_providers (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  preset VARCHAR(20) NOT NULL DEFAULT 'custom',
  base_url VARCHAR(300) NOT NULL,
  model VARCHAR(100) NOT NULL,
  api_key_enc TEXT NOT NULL,
  api_key_hint VARCHAR(20) NOT NULL DEFAULT '',
  supports_tools TINYINT NOT NULL DEFAULT 1,
  is_default TINYINT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_provider_user_name (user_id, name),
  KEY idx_ai_provider_user (user_id, is_default)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- AI 月度支出报告缓存（指纹与数据/模型/提示版本绑定，数据变化后可提示过期）
CREATE TABLE IF NOT EXISTS ai_expense_reports (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  month CHAR(7) NOT NULL,
  fingerprint CHAR(64) NOT NULL,
  provider_id BIGINT UNSIGNED NULL,
  provider_name VARCHAR(40) NOT NULL DEFAULT '',
  model VARCHAR(100) NOT NULL DEFAULT '',
  report_json MEDIUMTEXT NOT NULL,
  generated_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ai_report_user_month (user_id, month),
  KEY idx_ai_report_user (user_id, month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
