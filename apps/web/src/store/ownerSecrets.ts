const STORAGE_KEY = 'world.ownerSecrets.v1';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return null;
    }
    const candidate = globalThis.localStorage;
    if (!candidate) {
      return null;
    }
    return candidate;
  } catch (err: unknown) {
    console.warn('[ownerSecrets] Unable to access localStorage:', err);
    return null;
  }
}

function isPlainStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'string' && v.length > 0,
  );
}

export function loadOwnerSecrets(
  storage: StorageLike | null = resolveDefaultStorage(),
): Record<string, string> {
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainStringRecord(parsed)) {
      return {};
    }
    return { ...parsed };
  } catch (err: unknown) {
    console.warn('[ownerSecrets] Failed to parse stored owner secrets; returning empty map:', err);
    return {};
  }
}

function persistOwnerSecrets(
  secrets: Record<string, string>,
  storage: StorageLike | null = resolveDefaultStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(secrets));
    return true;
  } catch (err: unknown) {
    console.warn('[ownerSecrets] Failed to persist owner secrets:', err);
    return false;
  }
}

export function getOwnerSecret(
  agentId: string,
  storage: StorageLike | null = resolveDefaultStorage(),
): string | null {
  const map = loadOwnerSecrets(storage);
  return map[agentId] ?? null;
}

export function saveOwnerSecret(
  agentId: string,
  ownerSecret: string,
  storage: StorageLike | null = resolveDefaultStorage(),
): Record<string, string> {
  const trimmedId = agentId.trim();
  const trimmedSecret = ownerSecret.trim();
  const current = loadOwnerSecrets(storage);
  if (trimmedId.length === 0 || trimmedSecret.length === 0) {
    return current;
  }
  const next: Record<string, string> = { ...current, [trimmedId]: trimmedSecret };
  persistOwnerSecrets(next, storage);
  return next;
}

export function removeOwnerSecret(
  agentId: string,
  storage: StorageLike | null = resolveDefaultStorage(),
): Record<string, string> {
  const current = loadOwnerSecrets(storage);
  if (!(agentId in current)) {
    return current;
  }
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(current)) {
    if (k !== agentId) {
      next[k] = v;
    }
  }
  persistOwnerSecrets(next, storage);
  return next;
}

export function listOwnedAgentIds(storage: StorageLike | null = resolveDefaultStorage()): string[] {
  return Object.keys(loadOwnerSecrets(storage));
}
