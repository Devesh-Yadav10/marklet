# Privacy

Marklet is a local-first extension: there is no account system and no Marklet server. Out of the box it makes **no network requests at all**.

## What is stored, and where

- Clipped text, whole-page bodies, image links, notes, tags and collections live in the browser's local IndexedDB (via Dexie).
- Settings, sync state and the last-sync timestamp live in `chrome.storage.local`.
- None of it leaves the device unless you export a backup or turn on WebDAV sync.

## WebDAV sync (optional, off by default)

- The extension contacts **only the server you type in** (Nutstore, Nextcloud, Synology, Alist, or your own), and only after you enable sync.
- What gets uploaded is a single JSON file, `marklet-backup.json`, containing your cards, notes, collections and delete tombstones; daily snapshots go to `snapshots/YYYY-MM-DD.json`. Treat them as sensitive files and pick storage you trust.
- The account name and app password are never written into the sync file and never sent anywhere else. The app password is stored in `chrome.storage.local` encrypted with AES-GCM 256; plaintext exists only in memory. A legacy plaintext password is migrated on first settings read and then deleted.
- The encryption key is derived from the extension runtime id plus a random local salt. It protects against a password appearing in plaintext inside storage exports, DevTools or backups. It is **not** a vault against a compromised browser profile: code running in the extension context can still decrypt it. Resisting local attackers would need a user passphrase or the OS keychain, which is future work.
- Sync history, last-run detail and the snapshot index stay on-device in `chrome.storage.local` / IndexedDB and are never uploaded.
- Turning sync off does not delete files already on your server. Clean those up in your own storage.

## Permissions

| Permission | Why it exists |
| --- | --- |
| `storage` | Settings and sync state |
| `contextMenus` | Right-click: clip selection / page / image |
| `alarms` | Scheduled sync |
| Optional host permission | Requested only when you enable sync, and only for the server origin you entered |

The extension does not read page content unrelated to clipping, injects no ads, performs no behavioural analytics, and bundles no analytics SDK.

## Contact

Questions or concerns about privacy: open an issue in the repository. Security problems: follow [SECURITY.md](../SECURITY.md) instead.

---

Short version, for a store listing or a review form:

Marklet stores clips, notes, tags and collections locally (IndexedDB) and settings in `chrome.storage.local`. It sends nothing anywhere unless you enable optional WebDAV sync, in which case a JSON bundle plus daily snapshots go directly to the server you configure. Credentials stay on-device and are encrypted at rest with AES-GCM; the key derives from the extension runtime id plus a local salt, so this protects against plaintext storage dumps, not against a compromised browser profile. No analytics, no accounts, no Marklet servers.
