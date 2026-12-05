import { createClip, activeClipsByUrl, updateClip, softDelete, purgeOldTrash, listActive } from './lib/db';
import { SearchIndex } from './lib/search';
import { getSettings } from './lib/settings';
import { runSync, syncFromSettings, getSyncStatus, SyncError } from './lib/sync';
import type { Msg } from './lib/types';

const MENU_SAVE = 'marklet-save-selection';
const MENU_IMAGE = 'marklet-save-image';
const MENU_PAGE = 'marklet-clip-page';
const SYNC_ALARM = 'marklet-sync';

/** Context-menu titles follow the browser UI language, falling back to English. */
function msg(key: string, fallback: string): string {
  try {
    return chrome.i18n.getMessage(key) || fallback;
  } catch {
    return fallback;
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  }
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SAVE,
      title: `Marklet · ${msg('menuSave', 'Save selection')}`,
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: MENU_IMAGE,
      title: `Marklet · ${msg('menuImage', 'Save image')}`,
      contexts: ['image'],
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: `Marklet · ${msg('menuPage', 'Clip this page')}`,
      contexts: ['page'],
    });
  });
  void purgeOldTrash();
  void scheduleSync();
});

async function sendToActiveTab(msg: Msg): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id != null) {
    await chrome.tabs.sendMessage(tab.id, msg).catch(() => {
      // restricted page; content script unavailable
    });
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null) return;
  let msg: Msg | null = null;
  if (info.menuItemId === MENU_SAVE) msg = { type: 'save-selection' };
  else if (info.menuItemId === MENU_IMAGE && info.srcUrl) msg = { type: 'save-image', srcUrl: info.srcUrl };
  else if (info.menuItemId === MENU_PAGE) msg = { type: 'clip-page' };
  if (msg) void chrome.tabs.sendMessage(tab.id, msg).catch(() => {});
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command === 'save-selection') {
    await sendToActiveTab({ type: 'save-selection' });
  } else if (command === 'open-library') {
    await chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
  }
});

// ---------- omnibox: type "mk <query>" in the address bar ----------

let omniboxIndex: SearchIndex | null = null;
let omniboxBuiltAt = 0;

async function ensureOmniboxIndex(): Promise<SearchIndex> {
  // rebuild at most every 30s; cheap for typical library sizes
  if (!omniboxIndex || Date.now() - omniboxBuiltAt > 30_000) {
    const clips = await listActive();
    const ix = new SearchIndex();
    ix.build(clips);
    omniboxIndex = ix;
    omniboxBuiltAt = Date.now();
  }
  return omniboxIndex;
}

/** Any write invalidates the cached index so address-bar search never shows stale cards. */
function invalidateOmnibox(): void {
  omniboxIndex = null;
}

chrome.omnibox?.onInputChanged.addListener((text, suggest) => {
  void (async () => {
    const ix = await ensureOmniboxIndex();
    const hits = ix.search(text, 5);
    suggest(hits.map((h) => ({
      content: h.clip.source.url,
      description: `${escapeXml(truncate(h.clip.quote, 80))} — <url>${escapeXml(truncate(h.clip.source.title || h.clip.source.siteName || '', 40))}</url>`,
    })));
  })();
});

chrome.omnibox?.onInputEntered.addListener((text, disposition) => {
  void (async () => {
    const raw = text.trim();
    const url = /^https?:\/\//i.test(raw)
      ? raw
      : chrome.runtime.getURL(`library.html?q=${encodeURIComponent(raw)}`);
    if (disposition === 'currentTab') {
      await chrome.tabs.update({ url });
    } else {
      await chrome.tabs.create({ url, active: disposition === 'newForegroundTab' });
    }
  })();
});

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}
function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------- central data access ----------

chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'save-clip': {
        const clip = await createClip(msg.data);
        invalidateOmnibox();
        sendResponse({ ok: true, clip });
        break;
      }
      case 'get-clips-for-url': {
        const clips = await activeClipsByUrl(msg.url);
        sendResponse({ ok: true, clips });
        break;
      }
      case 'update-clip': {
        await updateClip(msg.id, msg.patch);
        invalidateOmnibox();
        sendResponse({ ok: true });
        break;
      }
      case 'delete-clip': {
        await softDelete(msg.id);
        invalidateOmnibox();
        sendResponse({ ok: true });
        break;
      }
      case 'sync-now': {
        try {
          const { sync } = await getSettings();
          const result = await runSync(sync);
          sendResponse({ ok: true, result });
        } catch (e) {
          const err = e instanceof SyncError ? e : new SyncError('network', String(e));
          sendResponse({ ok: false, error: { code: err.code, message: err.message } });
        }
        break;
      }
      case 'get-sync-status': {
        sendResponse({ ok: true, status: await getSyncStatus() });
        break;
      }
      case 'open-library': {
        await chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
        sendResponse({ ok: true });
        break;
      }
      default:
        sendResponse({ ok: false, error: 'unknown message' });
    }
  })().catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true; // async response
});

// ---------- WebDAV sync ----------

/** Keep one alarm in step with the settings; never stack duplicates. */
async function scheduleSync(): Promise<void> {
  const { sync } = await getSettings();
  if (!sync.enabled) {
    await chrome.alarms.clear(SYNC_ALARM);
    return;
  }
  const minutes = Math.max(1, Math.min(1440, Math.round(sync.intervalMinutes) || 15));
  const existing = await chrome.alarms.get(SYNC_ALARM);
  if (existing?.periodInMinutes === minutes) return;
  await chrome.alarms.create(SYNC_ALARM, { periodInMinutes: minutes, delayInMinutes: 1 });
}

chrome.runtime.onStartup.addListener(() => {
  void scheduleSync();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== SYNC_ALARM) return;
  void syncFromSettings().catch(() => {
    // failure is recorded in sync status; the alarm simply retries next period
  });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.marklet_settings) void scheduleSync();
});

void scheduleSync();
