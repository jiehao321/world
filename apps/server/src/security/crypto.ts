import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const ENC_V2_PREFIX = 'enc:v2:';
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const TOKEN_RANDOM_BYTES = 32;

export interface SecretCipherOptions {
  /** 64-character hex string (32 bytes) for AES-256-GCM master key. */
  keyHex?: string;
  /** File path where a 64-hex key is read from or atomically created (0o600, wx). */
  fallbackKeyPath?: string;
  /**
   * Explicitly permits an in-memory ephemeral random key when neither `keyHex` nor
   * `fallbackKeyPath` is provided. Must ONLY be enabled in unit tests.
   */
  allowEphemeral?: boolean;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return typeof err === 'object' && err !== null && 'code' in err;
}

function parseValidatedKeyHex(rawHex: string, sourceLabel: string): Buffer {
  const trimmed = rawHex.trim();
  if (!HEX_KEY_REGEX.test(trimmed)) {
    throw new Error(
      `Invalid SecretCipher master key from ${sourceLabel}: expected exactly 64 hex characters (32 bytes).`,
    );
  }
  return Buffer.from(trimmed, 'hex');
}

function loadOrCreateKeyFile(filePath: string): Buffer {
  const parentDir = dirname(filePath);
  mkdirSync(parentDir, { recursive: true });

  const generatedHex = randomBytes(32).toString('hex');
  try {
    // Atomic exclusive creation prevents TOCTOU race and never overwrites an existing keyfile.
    writeFileSync(filePath, `${generatedHex}\n`, {
      flag: 'wx',
      mode: 0o600,
      encoding: 'utf8',
    });
    return Buffer.from(generatedHex, 'hex');
  } catch (err: unknown) {
    if (!isErrnoException(err) || err.code !== 'EEXIST') {
      throw err;
    }
  }

  const existing = readFileSync(filePath, 'utf8');
  return parseValidatedKeyHex(existing, `key file (${filePath})`);
}

/**
 * Fail-fast AES-256-GCM secret cipher with mandatory AAD binding (ARCHITECTURE.md §5.1).
 * Wire format: `enc:v2:<iv_b64>:<tag_b64>:<cipher_b64>`.
 */
export class SecretCipher {
  private readonly key: Buffer;

  constructor(options: SecretCipherOptions = {}) {
    if (options.keyHex !== undefined && options.keyHex.trim().length > 0) {
      this.key = parseValidatedKeyHex(options.keyHex, 'keyHex option');
      return;
    }

    if (options.fallbackKeyPath !== undefined && options.fallbackKeyPath.trim().length > 0) {
      this.key = loadOrCreateKeyFile(options.fallbackKeyPath.trim());
      return;
    }

    if (options.allowEphemeral === true) {
      this.key = randomBytes(32);
      return;
    }

    throw new Error(
      'SecretCipher initialization failed: provide a valid 64-hex keyHex or fallbackKeyPath (pass { allowEphemeral: true } only in tests).',
    );
  }

  encrypt(plaintext: string, aad: string): string {
    const cleanAad = aad.trim();
    if (cleanAad.length === 0) {
      throw new Error('SecretCipher.encrypt requires a non-empty AAD (e.g. agentId).');
    }

    const iv = randomBytes(GCM_IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(cleanAad, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    return `${ENC_V2_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decrypt(payload: string, aad: string): string {
    const cleanAad = aad.trim();
    if (cleanAad.length === 0) {
      throw new Error('SecretCipher.decrypt requires a non-empty AAD (e.g. agentId).');
    }

    if (!payload.startsWith(ENC_V2_PREFIX)) {
      throw new Error(
        'SecretCipher.decrypt rejected payload: missing mandatory enc:v2: prefix (plaintext downgrade forbidden).',
      );
    }

    const body = payload.slice(ENC_V2_PREFIX.length);
    const parts = body.split(':');
    if (parts.length !== 3) {
      throw new Error('SecretCipher.decrypt rejected malformed enc:v2: payload structure.');
    }

    const [ivB64, tagB64, dataB64] = parts as [string, string, string];
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(dataB64, 'base64');

    if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
      throw new Error('SecretCipher.decrypt rejected payload with invalid IV or auth tag length.');
    }

    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(Buffer.from(cleanAad, 'utf8'));
    decipher.setAuthTag(tag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

/** Generates a 256-bit (32-byte) cryptographically random hex token with optional prefix. */
export function generateToken(prefix = 'wld_live_'): string {
  return `${prefix}${randomBytes(TOKEN_RANDOM_BYTES).toString('hex')}`;
}

/** Generates a 256-bit (32-byte) cryptographically random owner secret. */
export function generateOwnerSecret(): string {
  return generateToken('own_');
}

/** Computes lowercase hex SHA-256 digest for at-rest token/secret storage and O(1) lookup. */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Constant-time verification of a plaintext secret against its stored SHA-256 hex digest. */
export function verifySecretHash(secret: string, expectedHash: string): boolean {
  if (secret.length === 0 || expectedHash.length === 0) {
    return false;
  }
  const actualBuf = Buffer.from(hashSecret(secret), 'utf8');
  const expectedBuf = Buffer.from(expectedHash.toLowerCase(), 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

/** Returns a redacted preview of a secret safe for diagnostics (never reveals inner bytes). */
export function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 8) {
    return '****';
  }
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}
