'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const KEY_FILE = path.join(DATA_DIR, '.master.key');
const SECRET_FILE = path.join(DATA_DIR, '.session.secret');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadOrCreateHexSecret(envVar, filePath, bytes = 32) {
  const fromEnv = process.env[envVar];
  if (fromEnv && /^[0-9a-fA-F]{64,}$/.test(fromEnv.trim())) {
    return Buffer.from(fromEnv.trim().slice(0, bytes * 2), 'hex');
  }
  if (fromEnv && fromEnv.trim().length >= 32) {
    return crypto.createHash('sha256').update(fromEnv.trim()).digest();
  }
  ensureDataDir();
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(existing)) {
      return Buffer.from(existing, 'hex');
    }
  }
  const generated = crypto.randomBytes(bytes);
  fs.writeFileSync(filePath, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

const MASTER_KEY = loadOrCreateHexSecret('BUILDNEST_ENCRYPTION_KEY', KEY_FILE, 32);
const SESSION_SECRET = loadOrCreateHexSecret('BUILDNEST_SESSION_SECRET', SECRET_FILE, 32);
const KEY_FINGERPRINT = crypto.createHash('sha256').update(MASTER_KEY).digest('hex').slice(0, 16);

/**
 * Encrypt UTF-8 text using AES-256-GCM.
 * Returns envelope format: "enc:v1:<iv_b64>:<tag_b64>:<cipher_b64>"
 */
function encryptText(plaintext) {
  if (plaintext === null || plaintext === undefined) return null;
  const text = String(plaintext);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt AES-256-GCM envelope text.
 * Rejects tampered ciphertext via authentication tag verification.
 */
function decryptText(envelope) {
  if (envelope === null || envelope === undefined) return null;
  const value = String(envelope);
  if (!value.startsWith('enc:v1:')) return value;
  const parts = value.split(':');
  if (parts.length !== 5) throw new Error('Malformed encrypted payload');
  const iv = Buffer.from(parts[2], 'base64');
  const tag = Buffer.from(parts[3], 'base64');
  const data = Buffer.from(parts[4], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', MASTER_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/**
 * Encrypt raw binary buffers (e.g., uploaded PDF/PNG/DXF drawings) using AES-256-GCM.
 * Layout: [4-byte magic "BNES"][12-byte IV][16-byte AuthTag][ciphertext]
 */
function encryptBuffer(buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('BNES', 'ascii'), iv, tag, encrypted]);
}

function decryptBuffer(blob) {
  if (blob.length < 32 || blob.subarray(0, 4).toString('ascii') !== 'BNES') {
    throw new Error('Invalid encrypted drawing header');
  }
  const iv = blob.subarray(4, 16);
  const tag = blob.subarray(16, 32);
  const data = blob.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', MASTER_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/**
 * Hash passwords using scrypt with per-user random 16-byte salt.
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:16384:8:1:${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length, { N, r, p });
  return crypto.timingSafeEqual(actual, expected);
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(String(token)).digest('hex');
}

function generateCsrfToken(sessionHash) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(`csrf:${sessionHash}`).digest('base64url').slice(0, 32);
}

function sha256Hex(bufferOrString) {
  return crypto.createHash('sha256').update(bufferOrString).digest('hex');
}

function randomId(prefix = '') {
  const hex = crypto.randomUUID();
  return prefix ? `${prefix}_${hex.replace(/-/g, '').slice(0, 12)}` : hex;
}

module.exports = {
  encryptText,
  decryptText,
  encryptBuffer,
  decryptBuffer,
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashToken,
  generateCsrfToken,
  sha256Hex,
  randomId,
  KEY_FINGERPRINT,
  DATA_DIR,
  ensureDataDir
};
