'use strict';
// AI 支出分析：供应商配置表 + 月度报告缓存表（幂等）
const db = require('../src/db');
(async () => {
  await db.exec(`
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await db.exec(`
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log('ai_providers + ai_expense_reports ready');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
