import { DEFAULT_SETTINGS, DEFAULT_SYNC, type Settings, type SyncSettings } from './types';

const KEY = 'marklet_settings';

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

export async function getSettings(): Promise<Settings> {
  const obj = await chrome.storage.local.get(KEY);
  return normalize(obj[KEY] as Partial<Settings> | undefined);
}

export async function setSettings(patch: SettingsPatch): Promise<Settings> {
  const cur = await getSettings();
  const next: Settings = {
    ...cur,
    ...patch,
    sync: { ...cur.sync, ...(patch.sync ?? {}) },
  };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string,
  ) => {
    if (area === 'local' && changes[KEY]) {
      cb({ ...DEFAULT_SETTINGS, ...(changes[KEY].newValue as Partial<Settings>) });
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
