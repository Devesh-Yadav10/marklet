import type { Clip, Msg, Settings, SaveClipData } from '../lib/types';
import { buildTextMap, captureAnchor, resolveAnchor, type TextNodeMap } from '../lib/anchor';
import { normalizeUrl, siteNameOf, textFragmentUrl } from '../lib/url';
import { getSettings, onSettingsChanged, recordNoteSkip, resetNoteSkips, shouldCollapseNote } from '../lib/settings';
import { dict, resolveLang, type Dict } from '../lib/i18n';
import { extractArticle, pageMeta } from '../lib/clipper';
import { onDataChanged } from '../lib/bus';

/**
 * Marklet content script.
 * All UI lives inside a shadow root on a fixed host element; page styles never leak in.
 * Highlighting uses the CSS Custom Highlight API when available, falling back to
 * wrapping <mark> elements only if the API is missing.
 */

const HOST_ID = 'marklet-host';
const HIGHLIGHT_NAME = 'marklet-highlights';
const supportsHighlightAPI = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

let settings: Settings;
let t: Dict;
let shadow: ShadowRoot;
let host: HTMLElement;
let clips: Clip[] = [];
let textMap: TextNodeMap | null = null;
let mapDirty = true;
/** Suppress the data-change broadcast caused by this tab's own save. */
let localSaveAt = 0;

// ---------- shadow UI scaffolding ----------

const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
.mk-btn {
  position: fixed; z-index: 2147483647; width: 30px; height: 30px;
  border: none; border-radius: 9px; cursor: pointer;
  background: #f5b942; color: #201c17; font-size: 17px; font-weight: 700;
  box-shadow: 0 2px 10px rgba(0,0,0,.25); display: none;
  align-items: center; justify-content: center; line-height: 1;
  transition: transform .12s ease;
}
.mk-btn:hover { transform: scale(1.1); }
.mk-panel {
  position: fixed; z-index: 2147483647; width: 320px; max-width: calc(100vw - 24px);
  background: #fffdf8; color: #26221c; border: 1px solid #e8e0d0;
  border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.18);
  padding: 12px; display: none; font-size: 13px;
}
.mk-panel.dark { background: #262219; color: #ece5d8; border-color: #3d372c; }
.mk-quote {
  border-left: 3px solid #f5b942; padding: 2px 0 2px 8px; margin-bottom: 8px;
  max-height: 84px; overflow: hidden; font-size: 12.5px; line-height: 1.5; opacity: .85;
}
.mk-note, .mk-tags {
  width: 100%; border: 1px solid #ddd4c2; border-radius: 8px; padding: 7px 9px;
  font-size: 13px; background: transparent; color: inherit; outline: none; resize: none;
}
.mk-panel.dark .mk-note, .mk-panel.dark .mk-tags { border-color: #4a4335; }
.mk-note { min-height: 56px; margin-bottom: 8px; }
.mk-tags { margin-bottom: 8px; }
.mk-note:focus, .mk-tags:focus { border-color: #f5b942; }
.mk-row { display: flex; gap: 8px; justify-content: flex-end; align-items: center; }
.mk-save {
  background: #f5b942; color: #201c17; border: none; border-radius: 8px;
  padding: 6px 16px; font-size: 13px; font-weight: 600; cursor: pointer;
}
.mk-skip { background: none; border: none; color: inherit; opacity: .6; cursor: pointer; font-size: 12.5px; }
.mk-toast {
  position: fixed; z-index: 2147483647; left: 50%; bottom: 32px; transform: translateX(-50%);
  background: #26221c; color: #f5efe2; padding: 8px 18px; border-radius: 20px;
  font-size: 13px; box-shadow: 0 4px 16px rgba(0,0,0,.3); display: none;
}
.mk-tip {
  position: fixed; z-index: 2147483647; background: #fffdf8; color: #26221c;
  border: 1px solid #e8e0d0; border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,.16);
  padding: 10px 12px; max-width: 300px; font-size: 12.5px; display: none; line-height: 1.5;
}
.mk-tip.dark { background: #262219; color: #ece5d8; border-color: #3d372c; }
.mk-tip-note { margin-top: 6px; padding-top: 6px; border-top: 1px dashed #c9bfa9; white-space: pre-wrap; }
.mk-tip-src { display: inline-block; margin-top: 6px; color: #b58514; text-decoration: none; font-size: 12px; }
`;

function ensureHost(): void {
  if (host) return;
  host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-marklet', '');
  host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
  document.documentElement.appendChild(host);
  shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = STYLE;
  shadow.appendChild(style);

  const btn = document.createElement('button');
  btn.className = 'mk-btn';
  btn.textContent = '\u275E'; // heavy double comma quote ornament
  btn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  btn.addEventListener('click', (e) => { e.stopPropagation(); openPanelFromSelection(); });
  shadow.appendChild(btn);

  const panel = document.createElement('div');
  panel.className = 'mk-panel';
  panel.addEventListener('keydown', (e) => e.stopPropagation());
  panel.addEventListener('mousedown', (e) => e.stopPropagation());
  shadow.appendChild(panel);

  const toast = document.createElement('div');
  toast.className = 'mk-toast';
  shadow.appendChild(toast);

  const tip = document.createElement('div');
  tip.className = 'mk-tip';
  shadow.appendChild(tip);
}

const $ = <T extends Element>(sel: string) => shadow.querySelector(sel) as T;

function isDark(): boolean {
  if (settings.theme === 'dark') return true;
  if (settings.theme === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function toast(text: string): void {
  const el = $<HTMLElement>('.mk-toast');
  el.textContent = text;
  el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 1800);
}

// ---------- selection floating button ----------

let lastRange: Range | null = null;

function onMouseUp(e: MouseEvent): void {
  if (!settings.floatButton) return;
  if ((e.target as Node) === host || host.contains(e.target as Node)) return;
  setTimeout(() => {
    const sel = window.getSelection();
    const btn = $<HTMLElement>('.mk-btn');
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      btn.style.display = 'none';
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) { btn.style.display = 'none'; return; }
    lastRange = range.cloneRange();
    btn.style.display = 'flex';
    const x = Math.min(Math.max(rect.right + 6, 8), window.innerWidth - 38);
    const y = Math.min(Math.max(rect.top - 34, 8), window.innerHeight - 38);
    btn.style.left = `${x}px`;
    btn.style.top = `${y}px`;
  }, 10);
}

function hideFloat(): void {
  const btn = shadow?.querySelector('.mk-btn') as HTMLElement | null;
  if (btn) btn.style.display = 'none';
}

// ---------- save panel ----------

let pendingRange: Range | null = null;

async function openPanelFromSelection(): Promise<void> {
  const range = lastRange;
  if (!range || !range.toString().trim()) return;
  pendingRange = range;
  hideFloat();
  await openPanel(range.toString(), range);
}

async function openPanel(quote: string, range: Range | null): Promise<void> {
  ensureHost();
  const panel = $<HTMLElement>('.mk-panel');
  panel.classList.toggle('dark', isDark());
  const collapseNote = settings.adaptiveNote && (await shouldCollapseNote());
  panel.innerHTML = '';

  const quoteEl = document.createElement('div');
  quoteEl.className = 'mk-quote';
  quoteEl.textContent = quote.length > 200 ? quote.slice(0, 200) + '…' : quote;
  panel.appendChild(quoteEl);

  const note = document.createElement('textarea');
  note.className = 'mk-note';
  note.placeholder = t.notePlaceholder;
  if (collapseNote) note.style.display = 'none';
  panel.appendChild(note);

  const tags = document.createElement('input');
  tags.className = 'mk-tags';
  tags.placeholder = t.tagsPlaceholder;
  if (collapseNote) tags.style.display = 'none';
  panel.appendChild(tags);

  const row = document.createElement('div');
  row.className = 'mk-row';
  const skip = document.createElement('button');
  skip.className = 'mk-skip';
  skip.textContent = collapseNote ? t.addNote : t.cancel;
  const save = document.createElement('button');
  save.className = 'mk-save';
  save.textContent = t.save;
  row.appendChild(skip);
  row.appendChild(save);
  panel.appendChild(row);

  skip.addEventListener('click', () => {
    if (collapseNote && note.style.display === 'none') {
      note.style.display = '';
      tags.style.display = '';
      skip.textContent = t.cancel;
      note.focus();
    } else {
      closePanel();
    }
  });

  save.addEventListener('click', async () => {
    save.disabled = true;
    await saveSelection(quote, range, note.value.trim(), parseTags(tags.value));
    closePanel();
  });

  // Overwrite (not add) so repeated openings never stack handlers on the shared panel.
  panel.onkeydown = (e) => {
    if (e.key === 'Escape') closePanel();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save.click();
  };

  // position near range
  const rect = range?.getBoundingClientRect();
  panel.style.display = 'block';
  const pw = 320, ph = panel.offsetHeight || 180;
  let x = rect ? rect.left : window.innerWidth / 2 - pw / 2;
  let y = rect ? rect.bottom + 8 : window.innerHeight / 2 - ph / 2;
  x = Math.min(Math.max(x, 8), window.innerWidth - pw - 8);
  if (y + ph > window.innerHeight - 8) y = Math.max(8, (rect?.top ?? y) - ph - 8);
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
  if (!collapseNote) note.focus();
}

function closePanel(): void {
  const panel = shadow?.querySelector('.mk-panel') as HTMLElement | null;
  if (panel) panel.style.display = 'none';
  pendingRange = null;
}

function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 8);
}

async function saveSelection(quote: string, range: Range | null, note: string, tags: string[]): Promise<void> {
  if (note) await resetNoteSkips();
  else if (settings.adaptiveNote) await recordNoteSkip();

  if (mapDirty || !textMap) { textMap = buildTextMap(document.body); mapDirty = false; }
  const anchor = range ? captureAnchor(range, textMap) : undefined;

  // Same sentence, same place, saved twice: almost always a double trigger
  // rather than a second thought. Let the existing card keep the note.
  if (anchor && clips.some((c) => c.kind === 'text'
    && c.quote === quote
    && c.source.anchor
    && Math.abs(c.source.anchor.textOffset - anchor.textOffset) <= 1)) {
    toast(t.alreadySaved);
    return;
  }

  const meta = pageMeta();
  await persistClip({
    quote,
    note,
    tags,
    source: {
      url: location.href,
      title: meta.title,
      siteName: siteNameOf(location.href),
      author: meta.author,
      publishedAt: meta.publishedAt,
      anchor,
    },
  });
}

async function persistClip(data: SaveClipData): Promise<void> {
  // Mark before the write: the storage-change echo can arrive before sendMessage
  // resolves, and this page will repaint itself on success anyway.
  localSaveAt = Date.now();
  try {
    const res = await chrome.runtime.sendMessage({ type: 'save-clip', data } satisfies Msg);
    if (res?.ok) {
      toast(t.saved);
      clips.push(res.clip);
      localSaveAt = Date.now();
      if (data.kind === undefined || data.kind === 'text') renderHighlights();
    } else {
      toast(t.saveFailed);
    }
  } catch {
    toast(t.saveFailed);
  }
}

/** Generic note/tags panel for image & page clips (no text anchor). */
function openSavePanel(previewText: string, build: (note: string, tags: string[]) => SaveClipData): void {
  ensureHost();
  const panel = $<HTMLElement>('.mk-panel');
  panel.classList.toggle('dark', isDark());
  panel.innerHTML = '';

  const quoteEl = document.createElement('div');
  quoteEl.className = 'mk-quote';
  quoteEl.textContent = previewText.length > 200 ? previewText.slice(0, 200) + '…' : previewText;
  panel.appendChild(quoteEl);

  const note = document.createElement('textarea');
  note.className = 'mk-note';
  note.placeholder = t.notePlaceholder;
  panel.appendChild(note);

  const tags = document.createElement('input');
  tags.className = 'mk-tags';
  tags.placeholder = t.tagsPlaceholder;
  panel.appendChild(tags);

  const row = document.createElement('div');
  row.className = 'mk-row';
  const cancel = document.createElement('button');
  cancel.className = 'mk-skip';
  cancel.textContent = t.cancel;
  const save = document.createElement('button');
  save.className = 'mk-save';
  save.textContent = t.save;
  row.appendChild(cancel);
  row.appendChild(save);
  panel.appendChild(row);

  cancel.addEventListener('click', closePanel);
  save.addEventListener('click', async () => {
    save.disabled = true;
    await persistClip(build(note.value.trim(), parseTags(tags.value)));
    closePanel();
  });
  panel.onkeydown = (e) => {
    if (e.key === 'Escape') closePanel();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save.click();
  };

  panel.style.display = 'block';
  const pw = 320, ph = panel.offsetHeight || 180;
  panel.style.left = `${Math.max(8, window.innerWidth / 2 - pw / 2)}px`;
  panel.style.top = `${Math.max(8, window.innerHeight / 2 - ph / 2)}px`;
  note.focus();
}

function saveImage(srcUrl: string): void {
  // The context menu reports the raw src; match on resolved URL too (relative paths, srcset).
  const img = Array.from(document.images).find(
    (el) => el.currentSrc === srcUrl || el.src === srcUrl,
  );
  const alt = img?.alt?.trim();
  const fallback = srcUrl.split('/').pop()?.split('?')[0] || 'Image';
  const meta = pageMeta();
  openSavePanel(alt || fallback, (note, tags) => ({
    kind: 'image',
    quote: alt || fallback,
    note,
    tags,
    imageUrl: srcUrl,
    source: {
      url: location.href, title: meta.title, siteName: siteNameOf(location.href),
      author: meta.author, publishedAt: meta.publishedAt,
    },
  }));
}

function clipPage(): void {
  if (clips.some((c) => c.kind === 'page')) { toast(t.pageAlreadyClipped); return; }
  const article = extractArticle();
  if (!article) { toast(t.clipPageFailed); return; }
  // The extractor usually starts with the <h1>, which is already the card title.
  const rawBody = article.text.replace(/^\s+/, '');
  const body = rawBody.startsWith(article.title)
    ? rawBody.slice(article.title.length).replace(/^\s+/, '')
    : rawBody;
  const preview = `${article.title}\n\n${body.slice(0, 160)}`;
  openSavePanel(preview, (note, tags) => ({
    kind: 'page',
    quote: article.title,
    note,
    tags,
    pageContent: body,
    source: {
      url: location.href,
      title: article.title,
      siteName: siteNameOf(location.href),
      author: article.author,
      publishedAt: article.publishedAt,
    },
  }));
}

// ---------- persistent highlights ----------

function renderHighlights(): void {
  // Always clear first: deleting the last card used to leave its highlight
  // painted on the page until reload.
  if (!supportsHighlightAPI) return;
  const registry = (CSS as any).highlights;
  if (!clips.length) {
    try { registry.delete(HIGHLIGHT_NAME); } catch { /* nothing painted yet */ }
    return;
  }
  if (mapDirty || !textMap) { textMap = buildTextMap(document.body); mapDirty = false; }
  const ranges: Range[] = [];
  for (const clip of clips) {
    const anchor = clip.source.anchor;
    if (!anchor) continue;
    const resolved = resolveAnchor(anchor, textMap);
    if (!resolved) continue;
    for (const part of resolved.parts) {
      try {
        const r = document.createRange();
        r.setStart(part.node, part.startOffset);
        r.setEnd(part.node, part.endOffset);
        ranges.push(r);
      } catch { /* node changed mid-render; skip */ }
    }
  }
  try {
    registry.set(HIGHLIGHT_NAME, new (Highlight as any)(...ranges));
  } catch {
    // A stale node from a fast-moving page: drop highlights and retry on the
    // next mutation instead of corrupting the DOM with wrapper marks.
    try { registry.delete(HIGHLIGHT_NAME); } catch { /* ignore */ }
  }
}

function injectHighlightStyle(): void {
  if (!supportsHighlightAPI) return;
  const style = document.createElement('style');
  style.setAttribute('data-marklet', '');
  style.textContent = `::highlight(${HIGHLIGHT_NAME}) { background-color: rgba(245,185,66,.45); color: inherit; }`;
  document.documentElement.appendChild(style);
}

// ---------- highlight click -> tip ----------

function findClipAtPoint(x: number, y: number): Clip | null {
  if (!textMap) return null;
  let node: Text | null = null;
  let offset = 0;
  if ((document as any).caretRangeFromPoint) {
    const r = (document as any).caretRangeFromPoint(x, y) as Range | null;
    if (r && r.startContainer.nodeType === Node.TEXT_NODE) {
      node = r.startContainer as Text;
      offset = r.startOffset;
    }
  }
  if (!node) return null;
  const entry = textMap.nodes.find((e) => e.node === node);
  if (!entry) return null;
  const docOffset = entry.start + offset;
  for (const clip of clips) {
    const a = clip.source.anchor;
    if (!a) continue;
    const resolved = resolveAnchor(a, textMap);
    if (resolved && docOffset >= resolved.offset && docOffset <= resolved.offset + a.exact.length) {
      return clip;
    }
  }
  return null;
}

function onClick(e: MouseEvent): void {
  const tip = shadow?.querySelector('.mk-tip') as HTMLElement | null;
  if (!tip) return;
  if (host.contains(e.target as Node)) return;
  if (tip.style.display === 'block') { tip.style.display = 'none'; return; }
  if (!supportsHighlightAPI) return; // fallback marks: keep simple, no tip
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  const clip = findClipAtPoint(e.clientX, e.clientY);
  if (!clip) return;
  tip.classList.toggle('dark', isDark());
  tip.innerHTML = '';
  const q = document.createElement('div');
  q.textContent = clip.quote.length > 120 ? clip.quote.slice(0, 120) + '…' : clip.quote;
  tip.appendChild(q);
  if (clip.note) {
    const n = document.createElement('div');
    n.className = 'mk-tip-note';
    n.textContent = clip.note;
    tip.appendChild(n);
  }
  const link = document.createElement('a');
  link.className = 'mk-tip-src';
  link.href = textFragmentUrl(clip.source.url, clip.quote, clip.source.anchor?.prefix);
  link.textContent = t.openSource;
  link.target = '_blank';
  link.rel = 'noopener';
  tip.appendChild(link);
  tip.style.display = 'block';
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  tip.style.left = `${Math.min(Math.max(e.clientX - tw / 2, 8), window.innerWidth - tw - 8)}px`;
  tip.style.top = `${e.clientY + 14 + th > window.innerHeight ? e.clientY - th - 10 : e.clientY + 14}px`;
}

// ---------- lifecycle ----------

async function loadAndRender(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'get-clips-for-url', url: location.href,
    } satisfies Msg);
    if (res?.ok) {
      clips = res.clips;
      mapDirty = true;
      renderHighlights();
    }
  } catch { /* background asleep; retry on next event */ }
}

function watchMutations(): void {
  let timer: number | undefined;
  const observer = new MutationObserver((muts) => {
    // Ignore our own host and anything inside editable controls. The previous
    // check compared a page node's root against the shadow root (always false),
    // so typing in a contenteditable or a live feed rebuilt the whole text map
    // and re-resolved every highlight every 800 ms.
    const relevant = muts.some((m) => {
      if (host && (m.target === host || host.contains(m.target))) return false;
      const el = m.target.nodeType === Node.ELEMENT_NODE
        ? (m.target as Element)
        : m.target.parentElement;
      if (!el) return false;
      return !el.closest('[contenteditable=""],[contenteditable="true"],input,textarea,select,[data-marklet]');
    });
    if (!relevant) return;
    mapDirty = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!document.hidden) renderHighlights();
    }, 1200);
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  // A tab that was hidden while the page changed still needs one repaint.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && mapDirty) renderHighlights();
  });
}

async function init(): Promise<void> {
  if (window.top !== window.self) return;
  if (!document.body) return;
  if (document.getElementById(HOST_ID)) return;
  settings = await getSettings();
  t = dict(resolveLang(settings.lang));
  ensureHost();
  injectHighlightStyle();
  onSettingsChanged((s) => { settings = s; t = dict(resolveLang(s.lang)); });

  document.addEventListener('mouseup', onMouseUp, true);
  document.addEventListener('mousedown', (e) => {
    if (!host.contains(e.target as Node)) { hideFloat(); closePanel(); }
  }, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('scroll', hideFloat, { capture: true, passive: true });

  chrome.runtime.onMessage.addListener((msg: Msg, _s, sendResponse) => {
    if (msg.type === 'save-selection') {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) {
        lastRange = sel.getRangeAt(0).cloneRange();
        void openPanelFromSelection();
        sendResponse({ ok: true });
      } else {
        toast(t.noSelection);
        sendResponse({ ok: false });
      }
    } else if (msg.type === 'save-image') {
      saveImage(msg.srcUrl);
      sendResponse({ ok: true });
    } else if (msg.type === 'clip-page') {
      clipPage();
      sendResponse({ ok: true });
    }
    return false;
  });

  await loadAndRender();
  watchMutations();
  // Editing/deleting a card in the library should repaint this page at once.
  let refreshTimer: number | undefined;
  onDataChanged(() => {
    // The save path already refreshed this page synchronously.
    if (Date.now() - localSaveAt < 700) return;
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => { void loadAndRender(); }, 300);
  });
  // SPA navigations. Keep the hash in the key: hash-routed apps swap their whole
  // view without a document load, and the old code ignored those changes.
  const pageKey = () => `${normalizeUrl(location.href)}${location.hash || ''}`;
  let lastUrl = pageKey();
  setInterval(() => {
    const now = pageKey();
    if (now !== lastUrl) {
      lastUrl = now;
      clips = [];
      if (supportsHighlightAPI) { try { (CSS as any).highlights.delete(HIGHLIGHT_NAME); } catch {} }
      void loadAndRender();
    }
  }, 1500);
}

void init();
