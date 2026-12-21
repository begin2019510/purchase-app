'use strict';
// 项目交付物表：项目级为主，phase_idx 可选关联 P0~P5
const db = require('../src/db');
(async () => {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS project_deliverables (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      user_id INT UNSIGNED NOT NULL,
      project_id BIGINT UNSIGNED NOT NULL,
      phase_idx TINYINT NULL,
      type VARCHAR(10) NOT NULL,
      title VARCHAR(200) NOT NULL,
      url VARCHAR(2000) NOT NULL DEFAULT '',
      image_ref VARCHAR(500) NOT NULL DEFAULT '',
      note TEXT,
      sort_order INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      KEY idx_pd_user_project (user_id, project_id),
      KEY idx_pd_project (project_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  console.log('project_deliverables ready');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
