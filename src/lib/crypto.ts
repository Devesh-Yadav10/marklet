/**
 * Small AES-GCM helper for credentials kept in chrome.storage.local.
 *
 * Security model: this keeps secrets out of plain-text DevTools/storage dumps.
 * The key is derived from this extension's runtime id and a random salt stored
 * beside the ciphertext, so any code running inside the extension can decrypt
 * them again. It is not a vault against a compromised browser profile.
 */

const SALT_KEY = 'marklet_secret_salt';
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const PBKDF2_ITERATIONS = 100_000;

interface EncryptedBlob {
  iv: string;
  data: string;
}

let cachedKey: CryptoKey | null = null;

function bufToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBuf(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('invalid hex');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    out[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return out;
}

async function ensureSalt(): Promise<Uint8Array> {
  const obj = await chrome.storage.local.get(SALT_KEY);
  const stored = obj[SALT_KEY] as string | undefined;
  if (stored) return hexToBuf(stored);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH));
  await chrome.storage.local.set({ [SALT_KEY]: bufToHex(salt.buffer) });
  return salt;
}

async function deriveKey(): Promise<CryptoKey> {
  if (cachedKey) return cachedKey;
  const salt = await ensureSalt();
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(chrome.runtime.id || 'marklet'),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  cachedKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt.buffer as ArrayBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return cachedKey;
}

export async function setSecret(key: string, value: unknown): Promise<void> {
  const aes = await deriveKey();
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aes,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  const blob: EncryptedBlob = {
    iv: bufToHex(iv.buffer),
    data: bufToHex(cipher),
  };
  await chrome.storage.local.set({ [key]: blob });
}

export async function getSecret<T>(key: string): Promise<T | null> {
  try {
    const obj = await chrome.storage.local.get(key);
    const blob = obj[key] as EncryptedBlob | undefined;
    if (!blob?.iv || !blob?.data) return null;
    const aes = await deriveKey();
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: hexToBuf(blob.iv).buffer as ArrayBuffer },
      aes,
      hexToBuf(blob.data).buffer as ArrayBuffer,
    );
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    // A corrupt blob or an old salt should look like "no password", not crash
    // the settings page or the background alarm.
    return null;
  }
}

export async function removeSecret(key: string): Promise<void> {
  await chrome.storage.local.remove(key);
}