import { DEFAULT_SETTINGS, DEFAULT_SYNC, type Settings, type SyncSettings } from './types';
import { getSecret, removeSecret, setSecret } from './crypto';

const KEY = 'marklet_settings';
const SECRET_KEY = 'marklet_sync_password';

/** `sync` accepts a partial patch so callers never have to resend every field. */
export type SettingsPatch = Partial<Omit<Settings, 'sync'>> & { sync?: Partial<SyncSettings> };

/** Deep-merge the nested sync object so a new field lands on existing installs. */
function normalize(raw?: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    sync: { ...DEFAULT_SYNC, ...(raw?.sync ?? {}) },
  };
}

async function readRaw(): Promise<Settings> {
  const obj = await chrome.storage.local.get(KEY);
  return normalize(obj[KEY] as Partial<Settings> | undefined);
}

/** Never persist the plaintext password field, even if a caller sends it. */
function withoutPassword(s: Settings): Settings {
  const sync = { ...s.sync };
  delete sync.password;
  return { ...s, sync };
}

async function migratePlaintext(raw: Settings): Promise<Settings> {
  if (!('password' in raw.sync)) return raw;
  const plain = raw.sync.password;
  // Existing installs (<=0.8) stored the password in plain text. Move it into
  // the encrypted secret slot once, then remove it from marklet_settings.
  if (plain && (await getSecret<string>(SECRET_KEY)) === null) {
    await setSecret(SECRET_KEY, plain);
  }
  const safe = withoutPassword(raw);
  await chrome.storage.local.set({ [KEY]: safe });
  return safe;
}

export async function getSettings(): Promise<Settings> {
  const raw = await migratePlaintext(await readRaw());
  const password = (await getSecret<string>(SECRET_KEY)) ?? '';
  return { ...raw, sync: { ...raw.sync, password } };
}

export async function setSettings(patch: SettingsPatch): Promise<Settings> {
  const current = await getSettings();
  const next: Settings = {
    ...current,
    ...patch,
    sync: { ...current.sync, ...(patch.sync ?? {}) },
  };

  if (patch.sync && 'password' in patch.sync) {
    if (next.sync.password) await setSecret(SECRET_KEY, next.sync.password);
    else await removeSecret(SECRET_KEY);
  }

  await chrome.storage.local.set({ [KEY]: withoutPassword(next) });
  return next;
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string,
  ) => {
    if (area === 'local' && changes[KEY]) {
      // Decrypt asynchronously; the raw value intentionally has no password.
      void getSettings().then(cb);
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Count consecutive note skips for adaptive collapse. */
const SKIP_KEY = 'marklet_note_skips';
const SKIP_THRESHOLD = 3;

export async function recordNoteSkip(): Promise<number> {
  const obj = await chrome.storage.local.get(SKIP_KEY);
  const n = ((obj[SKIP_KEY] as number) ?? 0) + 1;
  await chrome.storage.local.set({ [SKIP_KEY]: n });
  return n;
}

export async function resetNoteSkips(): Promise<void> {
  await chrome.storage.local.set({ [SKIP_KEY]: 0 });
}

export async function shouldCollapseNote(): Promise<boolean> {
  const obj = await chrome.storage.local.get(SKIP_KEY);
  return ((obj[SKIP_KEY] as number) ?? 0) >= SKIP_THRESHOLD;
}