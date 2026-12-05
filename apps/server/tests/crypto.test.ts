import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SecretCipher,
  generateOwnerSecret,
  generateToken,
  hashSecret,
  maskSecret,
  verifySecretHash,
} from '../src/security/crypto.js';

describe('SecretCipher & security helpers', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'world-crypto-test-'));
    tempDirs.push(dir);
    return dir;
  }

  it('fails fast when neither keyHex, fallbackKeyPath, nor allowEphemeral is supplied', () => {
    expect(() => new SecretCipher()).toThrow(/SecretCipher initialization failed/);
    expect(() => new SecretCipher({ allowEphemeral: false })).toThrow(
      /SecretCipher initialization failed/,
    );
  });

  it('fails fast on malformed or whitespace keyHex instead of silently falling back', () => {
    const dir = makeTempDir();
    const keyPath = join(dir, 'unused-fallback');

    expect(() => new SecretCipher({ keyHex: 'not-a-hex-key' })).toThrow(/Invalid SecretCipher/);
    expect(() => new SecretCipher({ keyHex: '   ' })).toThrow(/Invalid SecretCipher/);
    expect(() => new SecretCipher({ keyHex: '   ', fallbackKeyPath: keyPath })).toThrow(
      /Invalid SecretCipher/,
    );
    expect(() => new SecretCipher({ keyHex: '', allowEphemeral: true })).toThrow(
      /Invalid SecretCipher/,
    );
    expect(() => new SecretCipher({ keyHex: 'ab'.repeat(31) })).toThrow(/Invalid SecretCipher/);
    expect(() => new SecretCipher({ keyHex: 'ab'.repeat(33) })).toThrow(/Invalid SecretCipher/);
    expect(() => new SecretCipher({ keyHex: 'zz'.repeat(32) })).toThrow(/Invalid SecretCipher/);
  });

  it('creates fallback key file atomically with mode 0o600 and reloads across restarts', () => {
    const dir = makeTempDir();
    const keyPath = join(dir, 'nested', '.world-secret');

    const cipherA = new SecretCipher({ fallbackKeyPath: keyPath });
    const stat = statSync(keyPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const rawHex = readFileSync(keyPath, 'utf8').trim();
    expect(rawHex).toMatch(/^[0-9a-f]{64}$/);

    const encrypted = cipherA.encrypt('sk-live-secret-api-key', 'agt_01TESTAGENT0000000000000001');
    expect(encrypted.startsWith('enc:v2:')).toBe(true);

    // Reloading from the same key file must decrypt identically without overwriting.
    const cipherB = new SecretCipher({ fallbackKeyPath: keyPath });
    expect(cipherB.decrypt(encrypted, 'agt_01TESTAGENT0000000000000001')).toBe(
      'sk-live-secret-api-key',
    );
    expect(readFileSync(keyPath, 'utf8').trim()).toBe(rawHex);
  });

  it('rejects corrupted fallback key file instead of silently overwriting it', () => {
    const dir = makeTempDir();
    const keyPath = join(dir, '.world-secret');
    writeFileSync(keyPath, 'corrupted-key-content\n', { mode: 0o600 });

    expect(() => new SecretCipher({ fallbackKeyPath: keyPath })).toThrow(/Invalid SecretCipher/);
    // Original corrupted file content must remain intact (not silently overwritten).
    expect(readFileSync(keyPath, 'utf8')).toBe('corrupted-key-content\n');
  });

  it('enforces AES-256-GCM AAD binding and rejects cross-agent ciphertext substitution', () => {
    const cipher = new SecretCipher({ allowEphemeral: true });
    const ct = cipher.encrypt('sk-super-secret', 'agt_alpha');
    const emptyCt = cipher.encrypt('', 'agt_alpha');

    expect(ct.startsWith('enc:v2:')).toBe(true);
    expect(cipher.decrypt(ct, 'agt_alpha')).toBe('sk-super-secret');
    expect(cipher.decrypt(emptyCt, 'agt_alpha')).toBe('');
    expect(() => cipher.decrypt(ct, 'agt_beta')).toThrow();
    expect(() => cipher.decrypt(ct, ' agt_alpha ')).toThrow();
    expect(() => cipher.encrypt('hello', '')).toThrow(/non-empty AAD/);
    expect(() => cipher.decrypt(ct, '   ')).toThrow(/non-empty AAD/);
  });

  it('rejects unencrypted plaintext and tampered enc:v2 payloads (no silent downgrade)', () => {
    const cipher = new SecretCipher({ allowEphemeral: true });

    expect(() => cipher.decrypt('sk-raw-plaintext-key', 'agt_alpha')).toThrow(/enc:v2:/);
    expect(() => cipher.decrypt('enc:v1:abc:def:ghi', 'agt_alpha')).toThrow(/enc:v2:/);
    expect(() => cipher.decrypt('enc:v2:only-two-parts:abc', 'agt_alpha')).toThrow(/malformed/);
    expect(() =>
      cipher.decrypt(
        `enc:v2:${Buffer.alloc(4).toString('base64')}:${Buffer.alloc(16).toString('base64')}:AA==`,
        'agt_alpha',
      ),
    ).toThrow(/invalid IV or auth tag/);
    expect(() =>
      cipher.decrypt(
        `enc:v2:${Buffer.alloc(12).toString('base64')}:${Buffer.alloc(8).toString('base64')}:AA==`,
        'agt_alpha',
      ),
    ).toThrow(/invalid IV or auth tag/);

    const valid = cipher.encrypt('secret-payload', 'agt_alpha');
    const parts = valid.split(':');
    const dataBuf = Buffer.from(parts[4] ?? '', 'base64');
    dataBuf[0] = (dataBuf[0] ?? 0) ^ 0xff;
    const tampered = `enc:v2:${parts[2]}:${parts[3]}:${dataBuf.toString('base64')}`;
    expect(() => cipher.decrypt(tampered, 'agt_alpha')).toThrow();
  });

  it('generates 32-byte random tokens, hashes with SHA-256, verifies timing-safely, and masks', () => {
    const tokenA = generateToken();
    const tokenB = generateToken();
    expect(tokenA).toMatch(/^wld_live_[0-9a-f]{64}$/);
    expect(tokenB).toMatch(/^wld_live_[0-9a-f]{64}$/);
    expect(tokenA).not.toBe(tokenB);

    const ownerSecret = generateOwnerSecret();
    expect(ownerSecret).toMatch(/^own_[0-9a-f]{64}$/);

    const digest = hashSecret(ownerSecret);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySecretHash(ownerSecret, digest)).toBe(true);
    expect(verifySecretHash(ownerSecret, digest.toUpperCase())).toBe(true);
    expect(verifySecretHash(`${ownerSecret}x`, digest)).toBe(false);
    expect(verifySecretHash('', digest)).toBe(false);
    expect(verifySecretHash(ownerSecret, 'short')).toBe(false);

    expect(maskSecret('short')).toBe('****');
    expect(maskSecret('wld_live_1234567890abcdef')).toBe('wld_…cdef');
  });
});
