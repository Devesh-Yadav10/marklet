# Marklet

> Highlight, note & recall. — 摘录会留在页面上，想法能搜得到。

Marklet is a **local-first** web-clipping browser extension for **Chrome & Edge** (Manifest V3).
Select a sentence on any webpage, save it with a thought, and it stays highlighted on the page.
Find everything again with full-text search, tags, and a quiet card wall.

No account. No server. No telemetry. Your data lives in your browser.

## Features (v0.9)

- ✂️ **Clip anywhere** — one click saves immediately; the floating button, context menu, or `Alt+Shift+M` all work
- 🖍 **Persistent highlights** — your clips stay highlighted when you revisit the page (CSS Custom Highlight API)
- 💬 **Save first, annotate after** — a page toast takes the note, tags, undo and open-library actions; an empty note never blocks the save
- 🧭 **Source that holds up** — canonical/OG/JSON-LD metadata, hash-route binding, and Text Fragment links with prefix/suffix
- 🔍 **Real search** — local inverted index with CJK bigram tokenization, relevance ranking, hit highlighting; whole-page clips are indexed by body text
- 🏷 **Tags & source filters**, trash with 30-day auto-purge
- 🗂 **Collections** — group cards into projects, filter by collection, create one straight from a card
- 📄 **Whole-page clips** — readability-style extraction saves the article body as one card (`kind: 'page'`), searchable and exportable
- 🖼 **Image clips** — right-click any picture to keep it with its alt text and source page
- 🧾 **Citation export** — GB/T 7714-2015 or APA 7 bibliography from your library, one entry per source URL
- ☁️ **WebDAV sync** — 坚果云 / Nextcloud / Synology / any WebDAV: one JSON bundle in a folder, last-write-wins merge, tombstones so deleted cards stay deleted, 5–60 min auto-sync, first sync asks for host permission only for your server
- 🔐 **Encrypted app password** — AES-GCM 256 at rest; legacy plaintext passwords migrate on first read; exports never include credentials
- 🔒 **One sync at a time** — Web Locks mutex; a second trigger returns `busy` instead of racing the first
- 🕘 **Sync history & last-run detail** — the last 20 attempts, success or failure, with counts, duration, conflicts and snapshot status
- 🗓 **Daily snapshots** — one local snapshot per day, uploaded to `<folder>/snapshots/YYYY-MM-DD.json`; keep the latest 20
- ↩️ **Restore with preview** — diff before writing, automatic checkpoint, and one undo after a restore
- 🔀 **Conflict review** — when both devices edited the same card or collection, keep this device or the cloud copy; nothing is overwritten silently
- 👋 **First-run guide** — a quiet welcome page on install: three steps, shortcuts, and three sample cards to explore the library with
- 🧱 **Two views** — Workbench (day-grouped timeline with exact times) & Card Wall (masonry)
- 🎛 **Filter presets** — All / No note / Last 7 days / Duplicates, stacked on top of collection, tag and source filters
- ✅ **Selection mode** — select cards, select all current results, export Markdown or JSON, delete in one transaction
- 🫧 **Duplicate merge** — same page + same words are detected; merging keeps the earliest date, every note and tag, and is undoable
- ✏️ **Full-card edit** — quote, note, tags, collection, source title / URL / site, with URL validation and no-op save guard
- 🔁 **Today’s revisit** — one card older than 7 days, deterministic per day, one click to jump back
- ⌨️ **Quiet shortcuts** — `/` or `Ctrl/Cmd+F` focuses search; `Esc` backs out layer by layer
- 🌙 **Daily recall** — 3 old cards in the popup, deterministic per day and spaced by your review history
- ↩️ **Jump back** — Text Fragment links preserve `#/route` hashes and return to the exact sentence; page and image cards open the original directly
- ⌨️ **Address-bar search** — type `mk` + space in the omnibox to search your cards
- 📦 **Export/Import** — JSON backup (v2, includes collections; v1 bundles still import) & Markdown export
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
npm test           # vitest (core / sync logic)
npm run verify     # typecheck + test + build, in one go
```

### Repo layout

```
.
├─ src/                 # extension source (background / content / popup / library / lib)
├─ static/              # manifest, icons, CSS, _locales — copied verbatim into dist/
├─ test/                # vitest suites, pure logic (no browser needed)
├─ scripts/
│  ├─ build.mjs         # esbuild bundle + static copy -> dist/
│  └─ gen-icons.mjs     # regenerate PNG icons
├─ docs/                # product & policy docs
├─ dist/                # build output (gitignored) ← load this folder unpacked
└─ releases/            # historical packaged builds (gitignored)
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
   ├─ db.ts             # Dexie (IndexedDB) storage, soft-delete, collections, backup merge
   ├─ anchor.ts         # text anchoring: exact + prefix/suffix + offset, graceful degradation
   ├─ clipper.ts        # article extraction + canonical/OG/JSON-LD metadata
   ├─ cite.ts           # GB/T 7714 / APA 7 citation export
   ├─ search.ts         # tokenizer + inverted index + IDF scoring
   ├─ sync.ts           # WebDAV client, lock, history, conflicts, tombstones
   ├─ snapshots.ts      # daily snapshots, diff, restore, checkpoint/undo
   ├─ crypto.ts         # AES-GCM helpers for credentials at rest
   ├─ export.ts         # Markdown / JSON bundle
   ├─ settings.ts       # chrome.storage.local preferences + password migration
   └─ url.ts            # canonical/page URL normalization + Text Fragment links
```

**Design decisions**

- Content scripts never touch IndexedDB directly — all data flows through the background worker (single writer).
- Highlights use the CSS Custom Highlight API (Chrome/Edge 116+): zero DOM mutation and no `<mark>` wrappers to pollute anchors.
- Anchors store `exact + prefix + suffix + offset`; on page changes we re-locate by context score and silently degrade (the card is never lost).
- Permissions: `storage`, `contextMenus`, `alarms`. No host permission up front — the optional one is requested per-server, only when you switch WebDAV sync on. No network calls otherwise.

## Sync setup (坚果云 example)

1. 坚果云 → 账户信息 → 安全选项 → **添加应用密码**
2. Marklet → 设置 → 同步（WebDAV）: server `https://dav.jianguoyun.com/dav/`, your account, that app password
3. Toggle **自动同步** — the first time Chrome asks for access to that server only (`dav.jianguoyun.com`), not every site
4. The bundle lives at `<server>/<folder>/marklet-backup.json`; daily snapshots go to `<folder>/snapshots/YYYY-MM-DD.json`; `folder` defaults to `marklet`
5. The app password is encrypted before it touches `chrome.storage.local`, and it is never part of a JSON export

Other servers: Nextcloud (`https://host/remote.php/dav/files/<user>/`), Synology, Alist, or a self-hosted WebDAV over plain `http://`.

## Roadmap

- v0.9 (current): encrypted credentials, cross-context sync lock, history, daily snapshots + restore/undo, collection conflicts, collection tombstone pruning
- v0.8: library timeline, filter presets, selection + bulk export/delete, duplicate merge, full-card edit, stats & revisit
- v0.7: instant capture, toast notes/tags/undo, canonical metadata, hash-route binding, robust Text Fragment
- v0.6: reliability pass — per-page highlight lookup, live cross-page refresh, undoable delete
- v0.5: first-run guide and sample cards
- Next: optional BYO-key AI, then semantic search / backlinks
- P2: semantic search, backlinks, PDF & OCR, more sync targets

## Privacy

No account, no Marklet servers, no telemetry. Clips and notes stay in IndexedDB; WebDAV sync only talks to the server you configure. The WebDAV password is encrypted at rest, but the key is derived from the extension runtime id + a local salt: this keeps plaintext out of storage dumps, not out of a compromised browser profile. Details: [docs/privacy.md](docs/privacy.md).

## License

[MIT](LICENSE) © 2026 tianjinhan
