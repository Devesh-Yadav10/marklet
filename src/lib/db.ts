import Dexie, { type Table } from 'dexie';
import type { Clip, ExportBundle, ReviewEntry } from './types';
import { newId } from './id';
import { normalizeUrl } from './url';

export const TRASH_RETENTION_DAYS = 30;

export class MarkletDB extends Dexie {
  clips!: Table<Clip, string>;
  reviews!: Table<ReviewEntry, string>;

  constructor() {
    super('marklet');
    this.version(1).stores({
      clips: 'id, createdAt, updatedAt, deletedAt, [source.url+deletedAt]',
      reviews: 'id, clipId, reviewedAt',
    });
  }
}

export const db = new MarkletDB();

const DAY = 86_400_000;

export async function purgeOldTrash(now = Date.now()): Promise<number> {
  const cutoff = now - TRASH_RETENTION_DAYS * DAY;
  const old = await db.clips.where('deletedAt').below(cutoff).toArray();
  const ids = old.filter((c) => c.deletedAt !== undefined).map((c) => c.id);
  if (ids.length) await db.clips.bulkDelete(ids);
  return ids.length;
}

export async function createClip(input: {
  quote: string;
  note?: string;
  tags?: string[];
  source: Clip['source'];
}): Promise<Clip> {
  const now = Date.now();
  const clip: Clip = {
    id: newId(),
    kind: 'text',
    quote: input.quote,
    note: input.note ?? '',
    tags: input.tags ?? [],
    source: { ...input.source, url: normalizeUrl(input.source.url) },
    createdAt: now,
    updatedAt: now,
  };
  await db.clips.add(clip);
  return clip;
}

export async function updateClip(
  id: string,
  patch: Partial<Pick<Clip, 'note' | 'tags' | 'quote'>>,
): Promise<void> {
  await db.clips.update(id, { ...patch, updatedAt: Date.now() });
}

export async function softDelete(id: string): Promise<void> {
  await db.clips.update(id, { deletedAt: Date.now(), updatedAt: Date.now() });
}

export async function restoreClip(id: string): Promise<void> {
  // Dexie cannot index undefined; use update + manual removal of the key
  const clip = await db.clips.get(id);
  if (!clip) return;
  delete clip.deletedAt;
  clip.updatedAt = Date.now();
  await db.clips.put(clip);
}

export async function activeClipsByUrl(url: string): Promise<Clip[]> {
  const norm = normalizeUrl(url);
  const all = await db.clips.where('source.url').equals(norm).toArray();
  return all.filter((c) => c.deletedAt === undefined);
}

export async function listActive(): Promise<Clip[]> {
  const all = await db.clips.toArray();
  return all
    .filter((c) => c.deletedAt === undefined)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function listTrash(): Promise<Clip[]> {
  const all = await db.clips.toArray();
  return all
    .filter((c) => c.deletedAt !== undefined)
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
}

/** Deterministic daily pick: same day -> same cards, shuffle button reseeds. */
export function dailyPick(clips: Clip[], count: number, seed: number): Clip[] {
  if (clips.length <= count) return [...clips];
  // xorshift-based deterministic shuffle
  let s = seed || 1;
  const rand = () => {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    return ((s >>> 0) % 10000) / 10000;
  };
  const arr = [...clips];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, count);
}

export function daySeed(offset = 0): number {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate() + offset * 7919;
}

export async function exportBundle(): Promise<ExportBundle> {
  const clips = await db.clips.toArray();
  return { app: 'marklet', version: 1, exportedAt: Date.now(), clips };
}

export interface ImportResult { added: number; updated: number }

/** Merge by id with last-write-wins on updatedAt. Tombstones respected. */
export async function importBundle(bundle: ExportBundle): Promise<ImportResult> {
  let added = 0, updated = 0;
  await db.transaction('rw', db.clips, async () => {
    for (const incoming of bundle.clips) {
      if (!incoming?.id || typeof incoming.quote !== 'string' || !incoming.source?.url) continue;
      const existing = await db.clips.get(incoming.id);
      if (!existing) {
        await db.clips.put(incoming);
        added++;
      } else if ((incoming.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
        await db.clips.put(incoming);
        updated++;
      }
    }
  });
  return { added, updated };
}

export function isExportBundle(v: unknown): v is ExportBundle {
  const b = v as ExportBundle;
  return !!b && b.app === 'marklet' && b.version === 1 && Array.isArray(b.clips);
}

export async function logReview(clipId: string): Promise<void> {
  const d = new Date();
  const day = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  await db.reviews.put({ id: `${clipId}:${day}`, clipId, reviewedAt: Date.now() });
}
