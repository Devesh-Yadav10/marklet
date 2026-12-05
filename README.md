# Marklet

> Highlight, note & recall. — 摘录会留在页面上，想法能搜得到。

Marklet is a **local-first** web-clipping browser extension for **Chrome & Edge** (Manifest V3).
Select a sentence on any webpage, save it with a thought, and it stays highlighted on the page.
Find everything again with full-text search, tags, and a quiet card wall.

No account. No server. No telemetry. Your data lives in your browser.

## Features (v0.1)

- ✂️ **Clip anywhere** — floating button on selection, context menu, or `Alt+Shift+M`
- 🖍 **Persistent highlights** — your clips stay highlighted when you revisit the page (CSS Custom Highlight API, `<mark>` fallback)
- 💬 **Instant notes** — write a thought right after saving; the note box auto-collapses if you keep skipping it
- 🔍 **Real search** — local inverted index with CJK bigram tokenization, relevance ranking, hit highlighting
- 🏷 **Tags & source filters**, trash with 30-day auto-purge
- 🧱 **Two views** — Workbench (timeline) & Card Wall (masonry)
- 🌙 **Daily recall** — 3 random old cards in the popup, deterministic per day
- ↩️ **Jump back** — Text Fragment links return you to the exact sentence
- 📦 **Export/Import** — JSON backup (merge by `updatedAt`) & Markdown export
- 🌗 Warm-paper light / warm-ink dark theme · 中文 & English

## Install (developer mode)

1. `npm install && npm run build`
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**
3. **Load unpacked** → select the `dist/` folder

## Development

```bash
npm install
npm run icons      # regenerate PNG icons (pure Node, no deps)
npm run build      # esbuild -> dist/
npm run typecheck  # tsc --noEmit
npm test           # vitest (search / url / export / review logic)
```

### Architecture

```
src/
├─ background.ts        # MV3 service worker: context menu, commands, central data access
├─ content/index.ts     # selection UI + persistent highlights (closed Shadow DOM)
├─ popup/               # recent clips, quick search, daily recall
├─ library/             # full-page app: workbench / wall / trash / settings
├─ ui/common.tsx        # shared components, theme & i18n hooks
└─ lib/
   ├─ db.ts             # Dexie (IndexedDB) storage, soft-delete, backup merge
   ├─ anchor.ts         # text anchoring: exact + prefix/suffix + offset, graceful degradation
   ├─ search.ts         # tokenizer + inverted index + IDF scoring
   ├─ export.ts         # Markdown / JSON bundle
   ├─ settings.ts       # chrome.storage.local preferences
   └─ url.ts            # normalization + Text Fragment links
```

**Design decisions**

- Content scripts never touch IndexedDB directly — all data flows through the background worker (single writer).
- Highlights use the CSS Custom Highlight API where available: zero DOM mutation, SPA-safe; `<mark>` wrapping is the fallback.
- Anchors store `exact + prefix + suffix + offset`; on page changes we re-locate by context score and silently degrade (the card is never lost).
- Permissions: only `storage` + `contextMenus`. No host permissions, no network calls.

## Roadmap

- P1: collections, full-page clipping, citation export (GB/T 7714 / APA), WebDAV sync, omnibox search, image clips, optional BYO-key AI
- P2: semantic search, backlinks, PDF & OCR, more sync targets

## License

[MIT](LICENSE) © 2026 tianjinhan
