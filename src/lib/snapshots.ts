import { db, exportBundle, restoreBundle } from './db';
import { newId } from './id';
import type { ExportBundle, RestoreRecord, Snapshot, SnapshotMeta } from './types';

export const SNAPSHOT_LIMIT = 20;
const LAST_RESTORE_KEY = 'marklet_last_restore';

function dayKey(ts = Date.now()): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toMeta(s: Snapshot): SnapshotMeta {
  return {
    id: s.id,
    day: s.day,
    createdAt: s.createdAt,
    reason: s.reason,
    clips: s.bundle.clips.filter((c) => c.deletedAt === undefined).length,
    collections: (s.bundle.collections ?? []).filter((c) => c.deletedAt === undefined).length,
  };
}

async function pruneSnapshots(): Promise<void> {
  const old = await db.snapshots.orderBy('createdAt').reverse().offset(SNAPSHOT_LIMIT).primaryKeys();
  if (old.length) await db.snapshots.bulkDelete(old);
}

export async function saveSnapshot(
  bundle: ExportBundle,
  reason: Snapshot['reason'],
  id?: string,
  day = dayKey(),
): Promise<SnapshotMeta> {
  const now = Date.now();
  const snap: Snapshot = {
    id: id ?? (reason === 'daily' ? `daily-${day}` : `${reason}-${now}-${newId().slice(0, 6)}`),
    day,
    createdAt: now,
    reason,
    bundle,
  };
  await db.snapshots.put(snap);
  await pruneSnapshots();
  return toMeta(snap);
}

/** One snapshot per calendar day; later syncs update that day's file. */
export async function createDailySnapshot(bundle: ExportBundle): Promise<SnapshotMeta> {
  return saveSnapshot(bundle, 'daily');
}

export async function listSnapshots(): Promise<SnapshotMeta[]> {
  const rows = await db.snapshots.orderBy('createdAt').reverse().limit(SNAPSHOT_LIMIT).toArray();
  return rows.map(toMeta);
}

export async function getSnapshot(id: string): Promise<Snapshot | null> {
  return (await db.snapshots.get(id)) ?? null;
}

export interface SnapshotDiffItem {
  type: 'added' | 'updated' | 'removed' | 'collection';
  id: string;
  quote: string;
  detail?: string;
}

export interface SnapshotDiff {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  active: number;
  deleted: number;
  collectionsAdded: number;
  collectionsUpdated: number;
  collectionsRemoved: number;
  samples: SnapshotDiffItem[];
}

function clipComparable(c: ExportBundle['clips'][number]): string {
  return JSON.stringify({
    q: c.quote,
    n: c.note ?? '',
    t: [...(c.tags ?? [])].sort(),
    c: c.collectionId ?? '',
    i: c.imageUrl ?? '',
    p: c.pageContent ?? '',
    u: c.source?.url ?? '',
    pu: c.source?.pageUrl ?? '',
    ti: c.source?.title ?? '',
    si: c.source?.siteName ?? '',
  });
}

function collectionComparable(c: NonNullable<ExportBundle['collections']>[number]): string {
  return JSON.stringify({ n: c.name, d: c.deletedAt ?? 0 });
}

/**
 * Describe what changes if `target` replaces `current`. Counts are from the
 * user's point of view: added = cards the snapshot brings back, removed =
 * cards the snapshot would take away.
 */
export function diffBundles(current: ExportBundle, target: ExportBundle): SnapshotDiff {
  const cur = new Map(current.clips.map((c) => [c.id, c]));
  const tgt = new Map(target.clips.map((c) => [c.id, c]));
  const curActive = new Map([...cur].filter(([, c]) => c.deletedAt === undefined));
  const tgtActive = new Map([...tgt].filter(([, c]) => c.deletedAt === undefined));
  const samples: SnapshotDiffItem[] = [];
  let added = 0, updated = 0, removed = 0, unchanged = 0;

  for (const [id, t] of tgtActive) {
    const c = curActive.get(id);
    if (!c) {
      added++;
      if (samples.length < 6) samples.push({ type: 'added', id, quote: t.quote });
    } else if (clipComparable(c) !== clipComparable(t)) {
      updated++;
      if (samples.length < 6) samples.push({ type: 'updated', id, quote: t.quote });
    } else {
      unchanged++;
    }
  }
  for (const [id, c] of curActive) {
    if (!tgtActive.has(id)) {
      removed++;
      if (samples.length < 6) samples.push({ type: 'removed', id, quote: c.quote });
    }
  }

  const curCols = new Map((current.collections ?? []).map((c) => [c.id, c]));
  const tgtCols = new Map((target.collections ?? []).map((c) => [c.id, c]));
  const curColsActive = new Map([...curCols].filter(([, c]) => c.deletedAt === undefined));
  const tgtColsActive = new Map([...tgtCols].filter(([, c]) => c.deletedAt === undefined));
  let collectionsAdded = 0, collectionsUpdated = 0, collectionsRemoved = 0;
  for (const [id, t] of tgtColsActive) {
    const c = curColsActive.get(id);
    if (!c) {
      collectionsAdded++;
      if (samples.length < 6) samples.push({ type: 'collection', id, quote: t.name, detail: 'added' });
    } else if (collectionComparable(c) !== collectionComparable(t)) {
      collectionsUpdated++;
      if (samples.length < 6) samples.push({ type: 'collection', id, quote: t.name, detail: 'updated' });
    }
  }
  for (const [id, c] of curColsActive) {
    if (!tgtColsActive.has(id)) {
      collectionsRemoved++;
      if (samples.length < 6) samples.push({ type: 'collection', id, quote: c.name, detail: 'removed' });
    }
  }

  return {
    added,
    updated,
    removed,
    unchanged,
    active: tgtActive.size,
    deleted: target.clips.filter((c) => c.deletedAt !== undefined).length,
    collectionsAdded,
    collectionsUpdated,
    collectionsRemoved,
    samples,
  };
}

export interface RestorePreview {
  snapshot: SnapshotMeta;
  diff: SnapshotDiff;
}

export async function previewSnapshot(id: string): Promise<RestorePreview | null> {
  const snap = await getSnapshot(id);
  if (!snap) return null;
  return { snapshot: toMeta(snap), diff: diffBundles(await exportBundle(), snap.bundle) };
}

export async function getLastRestore(): Promise<RestoreRecord | null> {
  const obj = await chrome.storage.local.get(LAST_RESTORE_KEY);
  return (obj[LAST_RESTORE_KEY] as RestoreRecord | undefined) ?? null;
}

export interface RestoreResult {
  snapshot: SnapshotMeta;
  checkpointId: string;
  diff: SnapshotDiff;
}

export async function restoreSnapshot(id: string): Promise<RestoreResult | null> {
  const snap = await getSnapshot(id);
  if (!snap) return null;
  const current = await exportBundle();
  const diff = diffBundles(current, snap.bundle);
  // Checkpoint first, so even a failure after this point can be rolled back.
  const checkpoint = await saveSnapshot(current, 'checkpoint');
  await restoreBundle(snap.bundle);
  const record: RestoreRecord = {
    checkpointId: checkpoint.id,
    snapshotId: snap.id,
    at: Date.now(),
  };
  await chrome.storage.local.set({ [LAST_RESTORE_KEY]: record });
  return { snapshot: toMeta(snap), checkpointId: checkpoint.id, diff };
}

export async function undoLastRestore(): Promise<boolean> {
  const record = await getLastRestore();
  if (!record) return false;
  const checkpoint = await getSnapshot(record.checkpointId);
  if (!checkpoint) return false;
  await restoreBundle(checkpoint.bundle);
  await chrome.storage.local.remove(LAST_RESTORE_KEY);
  return true;
}

export { dayKey };