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
let toastTimer: number | undefined;

// ---------- shadow UI scaffolding ----------

const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; font-family: "Helvetica Neue", "Segoe UI", "Microsoft YaHei", sans-serif; }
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
.mk-capture {
  position: fixed; z-index: 2147483647; width: 340px; max-width: calc(100vw - 24px);
  background: #fffdf8; color: #26221c; border: 1px solid #e8e0d0;
  border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.2);
  padding: 10px; display: none; font-size: 13px;
}
.mk-capture.dark { background: #262219; color: #ece5d8; border-color: #3d372c; }
.mk-capture-bar { display: flex; align-items: center; gap: 4px; }
.mk-capture-check { color: #5d8f5d; font-weight: 700; margin-right: 2px; }
.mk-capture-label { flex: 1; font-size: 12.5px; font-weight: 600; }
.mk-capture-act {
  border: none; background: transparent; color: inherit; opacity: .62;
  font-size: 12px; padding: 4px 6px; border-radius: 6px; cursor: pointer;
}
.mk-capture-act:hover, .mk-capture-act:focus-visible { background: rgba(245,185,66,.16); opacity: 1; }
.mk-capture-quote {
  margin-top: 7px; padding-left: 8px; border-left: 2px solid #f5b942;
  color: inherit; opacity: .72; font-size: 12px; line-height: 1.55;
  max-height: 38px; overflow: hidden;
}
.mk-capture-note, .mk-capture-tags {
  width: 100%; margin-top: 8px; border: 1px solid #ddd4c2; border-radius: 8px;
  padding: 7px 9px; font-size: 13px; background: transparent; color: inherit;
  outline: none; resize: none;
}
.mk-capture.dark .mk-capture-note, .mk-capture.dark .mk-capture-tags { border-color: #4a4335; }
.mk-capture-note { min-height: 52px; display: none; }
.mk-capture-tags { display: none; }
.mk-capture-note:focus, .mk-capture-tags:focus { border-color: #f5b942; }
.mk-capture-foot { display: flex; justify-content: flex-end; margin-top: 8px; }
.mk-capture-done {
  background: #f5b942; color: #201c17; border: none; border-radius: 8px;
  padding: 5px 13px; font-size: 12.5px; font-weight: 600; cursor: pointer;
}
.mk-toast {
  position: fixed; z-index: 2147483647; left: 50%; bottom: 32px; transform: translateX(-50%);
  background: #26221c; color: #f5efe2; padding: 8px 12px 8px 18px; border-radius: 20px;
  font-size: 13px; box-shadow: 0 4px 16px rgba(0,0,0,.3); display: none;
  align-items: center; gap: 10px;
}
.mk-toast-action {
  border: none; background: transparent; color: #f5b942; font: inherit;
  font-weight: 600; cursor: pointer; padding: 2px 4px;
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
  btn.addEventListener('click', (e) => { e.stopPropagation(); void saveSelectionInstant(); });
  shadow.appendChild(btn);

  const capture = document.createElement('div');
  capture.className = 'mk-capture';
  capture.addEventListener('keydown', (e) => e.stopPropagation());
  capture.addEventListener('mousedown', (e) => e.stopPropagation());
  shadow.appendChild(capture);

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

function toast(text: string, action?: { label: string; run: () => void }): void {
  const el = $<HTMLElement>('.mk-toast');
  if (toastTimer) window.clearTimeout(toastTimer);
  el.innerHTML = '';
  const label = document.createElement('span');
  label.textContent = text;
  el.appendChild(label);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mk-toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      el.style.display = 'none';
      action.run();
    });
    el.appendChild(btn);
  }
  el.style.display = 'flex';
  toastTimer = window.setTimeout(() => { el.style.display = 'none'; }, action ? 3200 : 1800);
}

// ---------- selection floating button ----------

let lastRange: Range | null = null;
let captureSaving = false;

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

// ---------- instant capture ----------

interface CaptureState {
  clip: Clip;
  range: Range | null;
  el: HTMLElement;
  noteEl: HTMLTextAreaElement;
  tagsEl: HTMLInputElement;
  foot: HTMLElement;
  noteOpen: boolean;
  tagsOpen: boolean;
  wrote: boolean;
  timer?: number;
  scroll?: () => void;
}

let capture: CaptureState | null = null;

function parseTags(raw: string): string[] {
  return [...new Set(raw.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 8);
}

async function saveSelectionInstant(): Promise<void> {
  if (captureSaving) return;
  const range = lastRange?.cloneRange() ?? null;
  if (!range || !range.toString().trim()) {
    toast(t.noSelection);
    return;
  }
  hideFloat();

  const quote = range.toString().trim();
  if (mapDirty || !textMap) { textMap = buildTextMap(document.body); mapDirty = false; }
  const anchor = captureAnchor(range, textMap);

  // Same sentence, same place, saved twice: almost always a double trigger
  // rather than a second thought. Let the existing card keep the note.
  if (anchor && clips.some((c) => c.kind === 'text'
    && c.quote === quote
    && c.source.anchor
    && Math.abs(c.source.anchor.textOffset - anchor.textOffset) <= 1)) {
    toast(t.alreadySaved, {
      label: t.openLibrary,
      run: () => { void chrome.runtime.sendMessage({ type: 'open-library' } satisfies Msg); },
    });
    return;
  }

  captureSaving = true;
  try {
    const meta = pageMeta();
    const clip = await persistClip({
      quote,
      note: '',
      tags: [],
      source: {
        url: meta.url,
        pageUrl: location.href,
        canonicalUrl: meta.canonicalUrl,
        title: meta.title,
        siteName: meta.siteName || siteNameOf(meta.url),
        author: meta.author,
        publishedAt: meta.publishedAt,
        anchor,
      },
    }, true);
    if (clip) await showCapture(clip, range);
  } finally {
    captureSaving = false;
  }
}

function placeCapture(state: CaptureState): void {
  const el = state.el;
  if (!el || el.style.display === 'none') return;
  const rect = state.range?.getBoundingClientRect();
  const w = el.offsetWidth || 340;
  const h = el.offsetHeight || 140;
  let x = rect ? rect.left : window.innerWidth / 2 - w / 2;
  let y = rect ? rect.bottom + 10 : window.innerHeight / 2 - h / 2;
  x = Math.min(Math.max(x, 8), Math.max(8, window.innerWidth - w - 8));
  if (y + h > window.innerHeight - 8) y = Math.max(8, (rect?.top ?? y) - h - 10);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

async function commitCaptureNote(state: CaptureState): Promise<void> {
  const value = state.noteEl.value.trim();
  if (value === state.clip.note) return;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'update-clip', id: state.clip.id, patch: { note: value },
    } satisfies Msg);
    if (res?.ok) {
      state.clip.note = value;
      if (value) await resetNoteSkips();
    }
  } catch { /* background asleep; the card keeps its previous note */ }
}

async function commitCaptureTags(state: CaptureState): Promise<void> {
  const tags = parseTags(state.tagsEl.value);
  if (tags.join('\u0000') === state.clip.tags.join('\u0000')) return;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'update-clip', id: state.clip.id, patch: { tags },
    } satisfies Msg);
    if (res?.ok) state.clip.tags = tags;
  } catch { /* keep previous tags */ }
}

function pauseCapture(state: CaptureState): void {
  if (state.timer) window.clearTimeout(state.timer);
  state.timer = undefined;
}

function scheduleCapture(state: CaptureState): void {
  if (capture !== state) return;
  pauseCapture(state);
  const delay = state.noteOpen || state.tagsOpen ? 8000 : 4200;
  state.timer = window.setTimeout(() => {
    if (capture === state) void finalizeCapture('auto');
  }, delay);
}

async function finalizeCapture(reason: 'neutral' | 'explicit' | 'auto'): Promise<void> {
  const state = capture;
  if (!state) return;
  capture = null;
  pauseCapture(state);
  if (state.scroll) {
    window.removeEventListener('scroll', state.scroll, true);
    window.removeEventListener('resize', state.scroll);
  }

  const empty = !state.noteEl.value.trim();
  if (state.noteOpen) await commitCaptureNote(state);
  if (state.tagsOpen) await commitCaptureTags(state);

  // Only an explicit empty teardown counts toward the adaptive collapse. A new
  // save replacing the toast is neutral; scrolling is not counted either.
  if (reason !== 'neutral' && state.noteOpen && empty && settings.adaptiveNote) {
    await recordNoteSkip();
  }

  state.el.style.display = 'none';
  state.el.innerHTML = '';
}

async function showCapture(clip: Clip, range: Range | null): Promise<void> {
  await finalizeCapture('neutral');
  ensureHost();
  const el = $<HTMLElement>('.mk-capture');
  el.classList.toggle('dark', isDark());
  el.innerHTML = '';

  const collapse = settings.adaptiveNote && (await shouldCollapseNote());
  const state: CaptureState = {
    clip, range, el,
    noteEl: document.createElement('textarea'),
    tagsEl: document.createElement('input'),
    foot: document.createElement('div'),
    noteOpen: !collapse,
    tagsOpen: false,
    wrote: false,
  };

  const bar = document.createElement('div');
  bar.className = 'mk-capture-bar';
  const check = document.createElement('span');
  check.className = 'mk-capture-check';
  check.textContent = '✓';
  const label = document.createElement('span');
  label.className = 'mk-capture-label';
  label.textContent = t.saved;
  bar.append(check, label);

  const action = (text: string, fn: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mk-capture-act';
    b.textContent = text;
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    bar.appendChild(b);
    return b;
  };

  action(t.addNote, () => {
    state.noteOpen = !state.noteOpen;
    state.noteEl.style.display = state.noteOpen ? 'block' : 'none';
    state.foot.style.display = state.noteOpen || state.tagsOpen ? 'flex' : 'none';
    if (state.noteOpen) state.noteEl.focus();
    scheduleCapture(state);
  });
  action(t.tagsAction, () => {
    state.tagsOpen = !state.tagsOpen;
    state.tagsEl.style.display = state.tagsOpen ? 'block' : 'none';
    state.foot.style.display = state.noteOpen || state.tagsOpen ? 'flex' : 'none';
    if (state.tagsOpen) state.tagsEl.focus();
    scheduleCapture(state);
  });
  action(t.undoAction, () => {
    void (async () => {
      await finalizeCapture('neutral');
      try {
        await chrome.runtime.sendMessage({ type: 'delete-clip', id: clip.id } satisfies Msg);
        clips = clips.filter((c) => c.id !== clip.id);
        renderHighlights();
        toast(t.trashed);
      } catch { toast(t.saveFailed); }
    })();
  });
  action(t.openLibrary, () => {
    void finalizeCapture('neutral');
    void chrome.runtime.sendMessage({ type: 'open-library' } satisfies Msg);
  });

  const quote = document.createElement('div');
  quote.className = 'mk-capture-quote';
  quote.textContent = clip.quote.length > 140 ? clip.quote.slice(0, 140) + '…' : clip.quote;

  state.noteEl.className = 'mk-capture-note';
  state.noteEl.placeholder = t.notePlaceholder;
  state.noteEl.value = clip.note;
  state.noteEl.style.display = state.noteOpen ? 'block' : 'none';
  state.noteEl.addEventListener('input', () => {
    if (!state.wrote && state.noteEl.value.trim()) {
      state.wrote = true;
      void resetNoteSkips();
    }
    pauseCapture(state);
  });
  state.noteEl.addEventListener('focus', () => pauseCapture(state));
  state.noteEl.addEventListener('blur', () => {
    void commitCaptureNote(state);
    scheduleCapture(state);
  });
  state.noteEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); void finalizeCapture('explicit'); }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void finalizeCapture('explicit'); }
  });

  state.tagsEl.className = 'mk-capture-tags';
  state.tagsEl.placeholder = t.tagsPlaceholder;
  state.tagsEl.value = clip.tags.join(', ');
  state.tagsEl.addEventListener('input', () => pauseCapture(state));
  state.tagsEl.addEventListener('focus', () => pauseCapture(state));
  state.tagsEl.addEventListener('blur', () => {
    void commitCaptureTags(state);
    scheduleCapture(state);
  });
  state.tagsEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); void finalizeCapture('explicit'); }
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void finalizeCapture('explicit'); }
  });

  state.foot.className = 'mk-capture-foot';
  state.foot.style.display = state.noteOpen || state.tagsOpen ? 'flex' : 'none';
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'mk-capture-done';
  done.textContent = t.done;
  done.addEventListener('click', () => { void finalizeCapture('explicit'); });
  state.foot.appendChild(done);

  el.append(bar, quote, state.noteEl, state.tagsEl, state.foot);
  el.style.display = 'block';
  capture = state;

  state.scroll = () => placeCapture(state);
  window.addEventListener('scroll', state.scroll, true);
  window.addEventListener('resize', state.scroll);

  requestAnimationFrame(() => {
    placeCapture(state);
    if (state.noteOpen) state.noteEl.focus();
  });
  el.onmouseenter = () => pauseCapture(state);
  el.onmouseleave = () => scheduleCapture(state);
  scheduleCapture(state);
}

function closePanel(): void {
  const panel = shadow?.querySelector('.mk-panel') as HTMLElement | null;
  if (panel) panel.style.display = 'none';
}

async function persistClip(data: SaveClipData, silent = false): Promise<Clip | null> {
  // Mark before the write: the storage-change echo can arrive before sendMessage
  // resolves, and this page will repaint itself on success anyway.
  localSaveAt = Date.now();
  try {
    const res = await chrome.runtime.sendMessage({ type: 'save-clip', data } satisfies Msg);
    if (res?.ok && res.clip) {
      if (!silent) toast(t.saved);
      clips.push(res.clip);
      localSaveAt = Date.now();
      if (data.kind === undefined || data.kind === 'text') renderHighlights();
      return res.clip as Clip;
    }
    toast(t.saveFailed);
    return null;
  } catch {
    toast(t.saveFailed);
    return null;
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
      url: meta.url,
      pageUrl: location.href,
      canonicalUrl: meta.canonicalUrl,
      title: meta.title,
      siteName: meta.siteName || siteNameOf(meta.url),
      author: meta.author,
      publishedAt: meta.publishedAt,
    },
  }));
}

function clipPage(): void {
  if (clips.some((c) => c.kind === 'page')) { toast(t.pageAlreadyClipped); return; }
  const article = extractArticle();
  if (!article) { toast(t.clipPageFailed); return; }
  const meta = pageMeta();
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
      url: meta.url,
      pageUrl: location.href,
      canonicalUrl: meta.canonicalUrl,
      title: article.title,
      siteName: meta.siteName || siteNameOf(meta.url),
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
  link.href = textFragmentUrl(
    clip.source.pageUrl || clip.source.url,
    clip.quote,
    clip.source.anchor?.prefix,
    clip.source.anchor?.suffix,
  );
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
      if (capture && !clips.some((c) => c.id === capture?.clip.id)) {
        void finalizeCapture('neutral');
      }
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
    if (!host.contains(e.target as Node)) {
      hideFloat();
      closePanel();
      void finalizeCapture('explicit');
    }
  }, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('scroll', hideFloat, { capture: true, passive: true });

  chrome.runtime.onMessage.addListener((msg: Msg, _s, sendResponse) => {
    if (msg.type === 'save-selection') {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) {
        lastRange = sel.getRangeAt(0).cloneRange();
        void saveSelectionInstant();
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
      void finalizeCapture('neutral');
      if (supportsHighlightAPI) { try { (CSS as any).highlights.delete(HIGHLIGHT_NAME); } catch {} }
      void loadAndRender();
    }
  }, 1500);
}

void init();
