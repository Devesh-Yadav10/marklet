import type { Clip, ClipSource } from './types';
import { normalizeUrl } from './url';

export interface DuplicateGroup {
  key: string;
  clips: Clip[];
}

/**
 * Two cards are the same when they point at the same page and carry the same
 * words. URL canonicalization handles tracking params and trailing slashes;
 * NFKC + whitespace collapsing handles full-width punctuation and line breaks.
 * `kind` is part of the key: a page clip and a sentence clip are not merged
 * just because the sentence happens to be the page title.
 */
export function duplicateKey(clip: Clip): string {
  const url = normalizeUrl(clip.source.canonicalUrl || clip.source.url);
  const quote = clip.quote
    .normalize('NFKC')
    .replace(/\s+/gu, '')
    .toLocaleLowerCase();
  return `${clip.kind}\u0000${url}\u0000${quote}`;
}

/** Newest duplicate groups first, each group oldest card first. */
export function findDuplicateGroups(clips: Clip[]): DuplicateGroup[] {
  const map = new Map<string, Clip[]>();
  for (const clip of clips) {
    if (clip.deletedAt !== undefined) continue;
    const key = duplicateKey(clip);
    const rows = map.get(key);
    if (rows) rows.push(clip);
    else map.set(key, [clip]);
  }
  const groups: DuplicateGroup[] = [];
  for (const [key, rows] of map) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => a.createdAt - b.createdAt);
    groups.push({ key, clips: rows });
  }
  groups.sort((a, b) => {
    const at = Math.max(...a.clips.map((c) => c.createdAt));
    const bt = Math.max(...b.clips.map((c) => c.createdAt));
    return bt - at;
  });
  return groups;
}

export function duplicateClipIds(groups: DuplicateGroup[]): Set<string> {
  const ids = new Set<string>();
  for (const g of groups) for (const c of g.clips) ids.add(c.id);
  return ids;
}

function pickSource<K extends keyof ClipSource>(rows: Clip[], keeper: Clip, key: K): ClipSource[K] | undefined {
  const own = keeper.source[key];
  if (own !== undefined && own !== '') return own;
  for (const row of rows) {
    const value = row.source[key];
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

/**
 * Lossless merge: the oldest card's identity and quote win, every distinct
 * note survives, tags union, and the most complete source fields are kept.
 * Nothing is deleted here — the caller tombstones the losers.
 */
export function mergeClipRows(rows: Clip[], keeperId?: string): Clip {
  if (!rows.length) throw new Error('mergeClipRows needs at least one clip');
  const sorted = [...rows].sort((a, b) => a.createdAt - b.createdAt);
  const keeper = sorted.find((c) => c.id === keeperId) ?? sorted[0];

  const notes: string[] = [];
  const seenNotes = new Set<string>();
  for (const row of sorted) {
    const note = row.note.trim();
    if (!note || seenNotes.has(note)) continue;
    seenNotes.add(note);
    notes.push(note);
  }

  const tags: string[] = [];
  const seenTags = new Set<string>();
  for (const row of sorted) {
    for (const tag of row.tags) {
      if (seenTags.has(tag)) continue;
      seenTags.add(tag);
      tags.push(tag);
    }
  }

  const collectionId = keeper.collectionId
    ?? sorted.find((c) => c.collectionId)?.collectionId;

  const imageUrl = keeper.imageUrl ?? sorted.find((c) => c.imageUrl)?.imageUrl;
  const pageContent = sorted.reduce<string | undefined>((best, row) => {
    if (!row.pageContent) return best;
    return !best || row.pageContent.length > best.length ? row.pageContent : best;
  }, keeper.pageContent);

  const source: ClipSource = {
    ...keeper.source,
    url: keeper.source.url,
    title: pickSource(sorted, keeper, 'title') ?? keeper.source.title,
    ...(pickSource(sorted, keeper, 'pageUrl') ? { pageUrl: pickSource(sorted, keeper, 'pageUrl') } : {}),
    ...(pickSource(sorted, keeper, 'canonicalUrl') ? { canonicalUrl: pickSource(sorted, keeper, 'canonicalUrl') } : {}),
    ...(pickSource(sorted, keeper, 'siteName') ? { siteName: pickSource(sorted, keeper, 'siteName') } : {}),
    ...(pickSource(sorted, keeper, 'author') ? { author: pickSource(sorted, keeper, 'author') } : {}),
    ...(pickSource(sorted, keeper, 'publishedAt') ? { publishedAt: pickSource(sorted, keeper, 'publishedAt') } : {}),
    ...(pickSource(sorted, keeper, 'anchor') ? { anchor: pickSource(sorted, keeper, 'anchor') } : {}),
  };

  return {
    ...keeper,
    id: keeper.id,
    quote: keeper.quote,
    note: notes.join('\n\n'),
    tags,
    ...(collectionId ? { collectionId } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(pageContent ? { pageContent } : {}),
    source,
    createdAt: Math.min(...sorted.map((c) => c.createdAt)),
    updatedAt: Date.now(),
    deletedAt: undefined,
  };
}

export interface MergePreview {
  keeper: Clip;
  notes: number;
  tags: number;
  collections: number;
  total: number;
}

export function previewMerge(rows: Clip[]): MergePreview {
  const merged = mergeClipRows(rows);
  const collections = new Set(rows.map((c) => c.collectionId).filter(Boolean));
  return {
    keeper: merged,
    notes: merged.note ? merged.note.split(/\n{2,}/).filter(Boolean).length : 0,
    tags: merged.tags.length,
    collections: collections.size,
    total: rows.length,
  };
}