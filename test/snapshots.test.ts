import { describe, it, expect } from 'vitest';
import { diffBundles } from '../src/lib/snapshots';
import type { Clip, Collection, ExportBundle } from '../src/lib/types';

function clip(id: string, over: Partial<Clip> = {}): Clip {
  return {
    id, kind: 'text', quote: `q-${id}`, note: '', tags: [],
    source: { url: `https://example.com/${id}`, title: id },
    createdAt: 1000, updatedAt: 1000, ...over,
  };
}

function col(id: string, name: string, over: Partial<Collection> = {}): Collection {
  return { id, name, createdAt: 1, updatedAt: 1, ...over };
}

function bundle(clips: Clip[], collections: Collection[] = []): ExportBundle {
  return { app: 'marklet', version: 2, exportedAt: 1, clips, collections };
}

describe('snapshot diff', () => {
  it('counts cards the restore adds, updates and removes', () => {
    const current = bundle([clip('same'), clip('changed', { note: 'old' }), clip('removed')]);
    const target = bundle([clip('same'), clip('changed', { note: 'new' }), clip('added')]);
    const diff = diffBundles(current, target);
    expect(diff).toMatchObject({
      added: 1, updated: 1, removed: 1, unchanged: 1, active: 3, deleted: 0,
    });
    expect(diff.samples.map((s) => s.type).sort()).toEqual(['added', 'removed', 'updated']);
  });

  it('treats a snapshot tombstone as a removal', () => {
    const diff = diffBundles(
      bundle([clip('a')]),
      bundle([clip('a', { deletedAt: 2000 })]),
    );
    expect(diff.removed).toBe(1);
    expect(diff.active).toBe(0);
    expect(diff.deleted).toBe(1);
  });

  it('brings back a card deleted locally', () => {
    const diff = diffBundles(
      bundle([clip('a', { deletedAt: 2000 })]),
      bundle([clip('a')]),
    );
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(0);
  });

  it('compares collection add/rename/remove separately', () => {
    const diff = diffBundles(
      bundle([], [col('same', 'A'), col('changed', 'old'), col('removed', 'R')]),
      bundle([], [col('same', 'A'), col('changed', 'new'), col('added', 'N')]),
    );
    expect(diff.collectionsAdded).toBe(1);
    expect(diff.collectionsUpdated).toBe(1);
    expect(diff.collectionsRemoved).toBe(1);
  });

  it('reports no changes for identical bundles', () => {
    const b = bundle([clip('a')], [col('c', 'A')]);
    expect(diffBundles(b, b)).toMatchObject({
      added: 0, updated: 0, removed: 0,
      collectionsAdded: 0, collectionsUpdated: 0, collectionsRemoved: 0,
    });
  });
});