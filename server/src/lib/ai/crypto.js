'use strict';
// AI 供应商 API Key 对称加密：AES-256-GCM，格式 v1:<iv>:<tag>:<ciphertext>（base64）
const crypto = require('crypto');
const cfg = require('../../config');

const VERSION = 'v1';
const SALT = ':purchase-ai-provider-key';

function deriveKey() {
  const material = String(cfg.AI_ENCRYPTION_KEY || cfg.JWT_SECRET || '');
  if (!material) throw new Error('AI_ENCRYPTION_KEY_MISSING');
  return crypto.createHash('sha256').update(material + SALT).digest();
}

function encryptSecret(plain) {
  const text = String(plain == null ? '' : plain);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(), iv);
  const ct = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

// 解密失败（密钥轮换/数据损坏）返回 null，由调用方提示重新保存 Key
function decryptSecret(enc) {
  try {
    const parts = String(enc || '').split(':');
    if (parts.length !== 4 || parts[0] !== VERSION) return null;
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ct = Buffer.from(parts[3], 'base64');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch (e) {
    return null;
  }
}

function keyHint(plain) {
  const s = String(plain == null ? '' : plain);
  if (!s) return '';
  if (s.length <= 4) return '••••';
  return '••••' + s.slice(-4);
}

module.exports = { encryptSecret, decryptSecret, keyHint };
