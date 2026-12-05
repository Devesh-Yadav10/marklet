import type { Clip, Collection, ExportBundle, SyncSettings, SyncStatus } from './types';
import { db, exportBundle, importBundle, isExportBundle } from './db';
import { newId } from './id';
import { getSettings } from './settings';

export const SYNC_FILE = 'marklet-backup.json';
const STATUS_KEY = 'marklet_sync_status';

export type SyncErrorCode =
  | 'config'      // missing url / credentials
  | 'permission'  // host permission not granted
  | 'auth'        // 401 / 403 from the server
  | 'network'     // fetch failed / DNS / TLS
  | 'http'        // other unexpected status
  | 'format'      // remote file is not a Marklet bundle
  | 'busy';       // a sync is already running

export class SyncError extends Error {
  constructor(public code: SyncErrorCode, message = '') {
    super(message || code);
    this.name = 'SyncError';
  }
}

// ---------- merge ----------

function newer<T extends { id: string }>(a: T, b: T, ts: (x: T) => number): T {
  return ts(b) > ts(a) ? b : a;
}

/**
 * Last-write-wins merge of two bundles. Both sides may contain tombstones
 * (deletedAt); the newer record always wins, so a deletion propagates and an
 * explicit restore (which bumps updatedAt) resurrects the card.
 */
export function mergeBundles(local: ExportBundle, remote: ExportBundle | null): ExportBundle {
  const clips = new Map<string, Clip>();
  const collections = new Map<string, Collection>();

  const clipTs = (c: Clip) => c.updatedAt ?? c.createdAt ?? 0;
  const colTs = (c: Collection) => c.updatedAt ?? c.createdAt ?? 0;

  for (const c of local.clips) clips.set(c.id, c);
  for (const c of remote?.clips ?? []) {
    if (!c?.id) continue;
    const prev = clips.get(c.id);
    clips.set(c.id, prev ? newer(prev, c, clipTs) : c);
  }

  for (const c of local.collections ?? []) collections.set(c.id, c);
  for (const c of remote?.collections ?? []) {
    if (!c?.id) continue;
    const prev = collections.get(c.id);
    collections.set(c.id, prev ? newer(prev, c, colTs) : c);
  }

  return {
    app: 'marklet',
    version: 2,
    exportedAt: Date.now(),
    clips: [...clips.values()],
    collections: [...collections.values()],
  };
}

/** Cheap equality used to skip a PUT when nothing changed. */
function sameContent(a: ExportBundle, b: ExportBundle): boolean {
  const key = (x: ExportBundle) =>
    JSON.stringify({ c: x.clips, k: x.collections ?? [] });
  return key(a) === key(b);
}

/**
 * Drop tombstones that are older than the 30-day trash window.
 *
 * Local trash is hard-deleted after 30 days, but the remote bundle keeps every
 * tombstone forever. Without this prune, the next pull would re-import a
 * purged card as a tombstone, purge would delete it again, and the cycle would
 * repeat on every sync. Pruning before import and upload lets both sides forget
 * the row for good.
 */
export function pruneExpiredTombstones(bundle: ExportBundle, now = Date.now()): ExportBundle {
  const cutoff = now - 30 * 86_400_000;
  return {
    ...bundle,
    clips: bundle.clips.filter((c) => c.deletedAt === undefined || c.deletedAt >= cutoff),
  };
}

// ---------- conflicts ----------

export interface SyncConflict {
  clipId: string;
  local: Clip;
  remote: Clip;
  detectedAt: number;
}

const CONFLICTS_KEY = 'marklet_sync_conflicts';
const CONFLICT_LIMIT = 50;

/** Content-only fingerprint: ignores updatedAt and tag order. */
export function clipFingerprint(c: Clip): string {
  return JSON.stringify({
    k: c.kind,
    q: c.quote,
    n: c.note ?? '',
    t: [...(c.tags ?? [])].sort(),
    c: c.collectionId ?? '',
    i: c.imageUrl ?? '',
    p: c.pageContent ?? '',
    u: c.source?.url ?? '',
    ti: c.source?.title ?? '',
    d: c.deletedAt ?? 0,
  });
}

/**
 * A conflict is a record both sides changed after the last successful sync,
 * with different content. A deletion counts as a change (local delete vs
 * remote edit), so the user decides instead of a silent last-write-wins.
 */
export function detectConflicts(
  local: ExportBundle,
  remote: ExportBundle | null,
  lastSyncAt?: number,
): SyncConflict[] {
  if (!remote || !lastSyncAt) return [];
  const remoteById = new Map((remote.clips ?? []).map((c) => [c.id, c]));
  const now = Date.now();
  const out: SyncConflict[] = [];
  for (const l of local.clips ?? []) {
    const r = remoteById.get(l.id);
    if (!r) continue;
    const lt = l.updatedAt ?? l.createdAt ?? 0;
    const rt = r.updatedAt ?? r.createdAt ?? 0;
    if (lt <= lastSyncAt || rt <= lastSyncAt) continue;
    if (clipFingerprint(l) === clipFingerprint(r)) continue;
    out.push({ clipId: l.id, local: l, remote: r, detectedAt: now });
  }
  return out;
}

export async function listConflicts(): Promise<SyncConflict[]> {
  const obj = await chrome.storage.local.get(CONFLICTS_KEY);
  const list = (obj[CONFLICTS_KEY] as SyncConflict[] | undefined) ?? [];
  return [...list].sort((a, b) => b.detectedAt - a.detectedAt);
}

async function saveConflicts(list: SyncConflict[]): Promise<void> {
  const capped = [...list]
    .sort((a, b) => b.detectedAt - a.detectedAt)
    .slice(0, CONFLICT_LIMIT);
  await chrome.storage.local.set({ [CONFLICTS_KEY]: capped });
}

async function enqueueConflicts(found: SyncConflict[]): Promise<void> {
  if (!found.length) return;
  const cur = await listConflicts();
  const byId = new Map(cur.map((c) => [c.clipId, c]));
  for (const c of found) byId.set(c.clipId, c); // newest snapshot wins
  await saveConflicts([...byId.values()]);
}

export type ConflictAction = 'local' | 'remote' | 'both';

/**
 * Apply the user's choice and bump updatedAt so the decision wins the next
 * merge. `both` keeps whatever is already in the DB and re-adds the other
 * side as a new card.
 */
export async function resolveConflict(clipId: string, action: ConflictAction): Promise<void> {
  const list = await listConflicts();
  const item = list.find((c) => c.clipId === clipId);
  if (!item) return;
  const now = Date.now();

  if (action === 'local' || action === 'remote') {
    const chosen = action === 'local' ? item.local : item.remote;
    await db.clips.put({ ...chosen, updatedAt: now });
  } else {
    const current = await db.clips.get(clipId);
    const other = current && clipFingerprint(current) === clipFingerprint(item.remote)
      ? item.local
      : item.remote;
    await db.clips.put({ ...other, id: newId(), createdAt: now, updatedAt: now });
    if (!current) await db.clips.put({ ...item.local, updatedAt: now });
  }

  await saveConflicts(list.filter((c) => c.clipId !== clipId));
}

export async function clearConflicts(): Promise<void> {
  await chrome.storage.local.remove(CONFLICTS_KEY);
}

// ---------- WebDAV plumbing ----------

export function normalizeBase(url: string): string {
  let u = (url ?? '').trim();
  if (!u) throw new SyncError('config', 'empty-url');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `https://${u}`;
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    throw new SyncError('config', 'bad-url');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new SyncError('config', 'bad-scheme');
  return u.replace(/\/+$/, '');
}

export function folderSegments(folder: string): string[] {
  return (folder || 'marklet')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      if (s === '.' || s === '..') throw new SyncError('config', 'bad-folder');
      return s;
    });
}

export function fileUrl(cfg: SyncSettings): string {
  const segs = folderSegments(cfg.folder);
  return `${normalizeBase(cfg.url)}/${segs.map(encodeURIComponent).join('/')}/${SYNC_FILE}`;
}

export function folderUrl(cfg: SyncSettings, upTo = folderSegments(cfg.folder).length): string {
  const segs = folderSegments(cfg.folder).slice(0, upTo);
  const base = normalizeBase(cfg.url);
  return segs.length ? `${base}/${segs.map(encodeURIComponent).join('/')}` : base;
}

function basicAuth(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

interface DavOptions {
  body?: string;
  headers?: Record<string, string>;
  method: string;
  url: string;
  cfg: SyncSettings;
}

async function dav(opts: DavOptions): Promise<Response> {
  const { cfg } = opts;
  let res: Response;
  try {
    res = await fetch(opts.url, {
      method: opts.method,
      headers: {
        Authorization: basicAuth(cfg.username, cfg.password),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: opts.body } : {}),
    });
  } catch (e) {
    throw new SyncError('network', e instanceof Error ? e.message : String(e));
  }
  if (res.status === 401 || res.status === 403) throw new SyncError('auth', `HTTP ${res.status}`);
  return res;
}

async function ensureFolder(cfg: SyncSettings): Promise<void> {
  const segs = folderSegments(cfg.folder);
  for (let i = 1; i <= segs.length; i++) {
    const url = folderUrl(cfg, i);
    const probe = await dav({ cfg, method: 'PROPFIND', url, headers: { Depth: '0' } });
    if (probe.status === 404) {
      const made = await dav({ cfg, method: 'MKCOL', url });
      // 405 = already exists (race with another device)
      if (![201, 200, 204, 405].includes(made.status)) {
        throw new SyncError('http', `MKCOL ${made.status}`);
      }
    } else if (![200, 207].includes(probe.status)) {
      throw new SyncError('http', `PROPFIND ${probe.status}`);
    }
  }
}

async function pull(cfg: SyncSettings): Promise<ExportBundle | null> {
  const res = await dav({ cfg, method: 'GET', url: fileUrl(cfg) });
  if (res.status === 404) return null;
  if (!res.ok) throw new SyncError('http', `GET ${res.status}`);
  const text = await res.text();
  if (!text.trim()) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SyncError('format', 'invalid-json');
  }
  if (!isExportBundle(json)) throw new SyncError('format', 'not-a-bundle');
  return json;
}

async function push(cfg: SyncSettings, bundle: ExportBundle): Promise<void> {
  const res = await dav({
    cfg,
    method: 'PUT',
    url: fileUrl(cfg),
    body: JSON.stringify(bundle),
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
  if (![200, 201, 204].includes(res.status)) throw new SyncError('http', `PUT ${res.status}`);
}

export function originPattern(url: string): string {
  const base = normalizeBase(url);
  const u = new URL(base);
  return `${u.origin}/*`;
}

async function assertPermission(cfg: SyncSettings): Promise<void> {
  const pattern = originPattern(cfg.url);
  if (!chrome.permissions?.contains) return;
  const has = await chrome.permissions.contains({ origins: [pattern] });
  if (!has) throw new SyncError('permission', pattern);
}

// ---------- status ----------

export async function getSyncStatus(): Promise<SyncStatus> {
  const obj = await chrome.storage.local.get(STATUS_KEY);
  return (obj[STATUS_KEY] as SyncStatus | undefined) ?? {};
}

export async function setSyncStatus(patch: Partial<SyncStatus>): Promise<SyncStatus> {
  const next = { ...(await getSyncStatus()), ...patch };
  await chrome.storage.local.set({ [STATUS_KEY]: next });
  return next;
}

// ---------- run ----------

let running = false;

export interface SyncResult {
  added: number;
  updated: number;
  total: number;
  pushed: boolean;
  /** Newly detected conflicts this run (queued for review). */
  conflicts: number;
}

export function isSyncing(): boolean {
  return running;
}

/**
 * Pull → merge → write back. Safe to call repeatedly: identical content skips
 * the upload, and conflicts resolve per record by updatedAt.
 */
export async function runSync(cfg: SyncSettings): Promise<SyncResult> {
  if (running) throw new SyncError('busy');
  if (!cfg.url || !cfg.username || !cfg.password) throw new SyncError('config', 'incomplete');
  running = true;
  await setSyncStatus({ running: true });
  try {
    await assertPermission(cfg);
    await ensureFolder(cfg);
    const remote = await pull(cfg);
    const local = await exportBundle();
    const { lastSyncAt } = await getSyncStatus();
    const found = detectConflicts(local, remote, lastSyncAt);
    await enqueueConflicts(found);
    const merged = pruneExpiredTombstones(mergeBundles(local, remote));
    const { added, updated } = await importBundle(merged);

    let pushed = false;
    if (!remote || !sameContent(remote, merged)) {
      await push(cfg, merged);
      pushed = true;
    }

    const total = merged.clips.filter((c) => c.deletedAt === undefined).length;
    await setSyncStatus({
      running: false,
      lastSyncAt: Date.now(),
      lastError: undefined,
      lastErrorDetail: undefined,
      added,
      updated,
      total,
    });
    return { added, updated, total, pushed, conflicts: found.length };
  } catch (e) {
    const err = e instanceof SyncError ? e : new SyncError('network', e instanceof Error ? e.message : String(e));
    await setSyncStatus({ running: false, lastError: err.code, lastErrorDetail: err.message });
    throw err;
  } finally {
    running = false;
  }
}

/** Sync using the stored settings; no-op when sync is off or incomplete. */
export async function syncFromSettings(): Promise<SyncResult | null> {
  const { sync } = await getSettings();
  if (!sync.enabled) return null;
  return runSync(sync);
}