/**
 * Cross-page data-change signal.
 *
 * The library used to re-read every table on a 5-second timer, which rebuilt the
 * whole search index again and again on large libraries. Writes now publish a
 * monotonic stamp through two transports:
 *  - BroadcastChannel: fast for extension pages on the same origin;
 *  - chrome.storage.local: the only one that reaches content scripts, whose
 *    BroadcastChannel origin is the host page, not chrome-extension://.
 * Listeners de-duplicate the stamp so one write causes one refresh.
 */
const CHANNEL = 'marklet-data-changed';
const REV_KEY = 'marklet_data_rev';

let stamp = 0;
function nextStamp(): number {
  // Milliseconds × 1000 leaves room for many writes inside one millisecond and
  // still orders correctly after a service-worker restart.
  stamp = Math.max(stamp + 1, Date.now() * 1000);
  return stamp;
}

export interface DataChangeMessage {
  at: number;
}

export function notifyDataChanged(): void {
  const at = nextStamp();
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(CHANNEL);
      ch.postMessage({ at } satisfies DataChangeMessage);
      ch.close();
    }
  } catch {
    // Private mode or a browser without BroadcastChannel: storage still works.
  }
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      void chrome.storage.local.set({ [REV_KEY]: at }).catch(() => {});
    }
  } catch {
    // Extension APIs unavailable (unit tests): listeners simply never fire.
  }
}

export function onDataChanged(cb: () => void): () => void {
  let last = 0;
  const fire = (at: number) => {
    const value = Number.isFinite(at) ? at : Date.now();
    if (value <= last) return;
    last = value;
    cb();
  };

  let ch: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(CHANNEL);
      ch.onmessage = (e: MessageEvent<DataChangeMessage>) => fire(e.data?.at ?? 0);
    }
  } catch {
    ch = null;
  }

  let listener: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void) | null = null;
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    listener = (changes, area) => {
      if (area === 'local' && changes[REV_KEY]) fire(Number(changes[REV_KEY].newValue) || 0);
    };
    chrome.storage.onChanged.addListener(listener);
  }

  return () => {
    ch?.close();
    if (listener) chrome.storage.onChanged.removeListener(listener);
  };
}