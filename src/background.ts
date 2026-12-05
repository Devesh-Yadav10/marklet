import { createClip, activeClipsByUrl, updateClip, softDelete, purgeOldTrash } from './lib/db';
import { getSettings } from './lib/settings';
import type { Msg } from './lib/types';

const MENU_SAVE = 'marklet-save-selection';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SAVE,
      title: 'Marklet · Save selection',
      contexts: ['selection'],
    });
  });
  void purgeOldTrash();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_SAVE && tab?.id != null) {
    void chrome.tabs.sendMessage(tab.id, { type: 'save-selection' } satisfies Msg).catch(() => {
      // content script unavailable on restricted pages; nothing to do
    });
  }
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command === 'save-selection') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) {
      await chrome.tabs.sendMessage(tab.id, { type: 'save-selection' } satisfies Msg).catch(() => {});
    }
  } else if (command === 'open-library') {
    await chrome.tabs.create({ url: chrome.runtime.getURL('library.html') });
  }
});

/** Central data access: content scripts never touch IndexedDB directly. */
chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'save-clip': {
        const clip = await createClip(msg.data);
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
        sendResponse({ ok: true });
        break;
      }
      case 'delete-clip': {
        await softDelete(msg.id);
        sendResponse({ ok: true });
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

// keep settings referenced for future alarm-based jobs (sync in P1)
void getSettings;
