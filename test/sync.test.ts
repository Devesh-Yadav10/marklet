import { describe, it, expect } from 'vitest';
import {
  mergeBundles, fileUrl, folderUrl, normalizeBase, folderSegments, originPattern,
  detectConflicts, clipFingerprint, pruneExpiredTombstones,
  detectCollectionConflicts, collectionFingerprint,
} from '../src/lib/sync';
import type { Clip, Collection, ExportBundle, SyncSettings } from '../src/lib/types';

function clip(id: string, updatedAt: number, over: Partial<Clip> = {}): Clip {
  return {
    id, kind: 'text', quote: `q-${id}`, note: '', tags: [],
    source: { url: 'https://example.com/a', title: 'A' },
    createdAt: 1000, updatedAt, ...over,
  };
}

function bundle(clips: Clip[], collections: Collection[] = []): ExportBundle {
  return { app: 'marklet', version: 2, exportedAt: 1, clips, collections };
}

const cfg: SyncSettings = {
  enabled: true,
  url: 'https://dav.example.com/dav/',
  username: 'u', password: 'p', folder: 'marklet/notes', intervalMinutes: 15,
};

describe('mergeBundles', () => {
  it('keeps the newer copy of the same card', () => {
    const local = bundle([clip('a', 10, { note: 'old' })]);
    const remote = bundle([clip('a', 20, { note: 'new' })]);
    const m = mergeBundles(local, remote);
    expect(m.clips).toHaveLength(1);
    expect(m.clips[0].note).toBe('new');
  });

  it('ignores an older remote copy', () => {
    const m = mergeBundles(bundle([clip('a', 30, { note: 'mine' })]), bundle([clip('a', 20, { note: 'theirs' })]));
    expect(m.clips[0].note).toBe('mine');
  });

  it('keeps local on equal timestamps (stable, no flapping)', () => {
    const m = mergeBundles(bundle([clip('a', 10, { note: 'local' })]), bundle([clip('a', 10, { note: 'remote' })]));
    expect(m.clips[0].note).toBe('local');
  });

  it('propagates a remote tombstone', () => {
    const m = mergeBundles(bundle([clip('a', 10)]), bundle([clip('a', 20, { deletedAt: 20 })]));
    expect(m.clips[0].deletedAt).toBe(20);
  });

  it('a local restore wins over an older tombstone', () => {
    const restored = clip('a', 30, {});
    const tomb = clip('a', 20, { deletedAt: 20 });
    const m = mergeBundles(bundle([restored]), bundle([tomb]));
    expect(m.clips[0].deletedAt).toBeUndefined();
  });

  it('unions cards from both sides', () => {
    const m = mergeBundles(bundle([clip('a', 10)]), bundle([clip('b', 10)]));
    expect(m.clips.map((c) => c.id).sort()).toEqual(['a', 'b']);
  });

  it('merges collections by rename time, tombstones included', () => {
    const local: Collection[] = [
      { id: 'c1', name: '阅读', createdAt: 1, updatedAt: 5 },
      { id: 'c2', name: '待删', createdAt: 1, updatedAt: 5 },
    ];
    const remote: Collection[] = [
      { id: 'c1', name: '精读', createdAt: 1, updatedAt: 8 },
      { id: 'c2', name: '待删', createdAt: 1, updatedAt: 9, deletedAt: 9 },
      { id: 'c3', name: '其他', createdAt: 2, updatedAt: 2 },
    ];
    const m = mergeBundles(bundle([], local), bundle([], remote));
    const byId = new Map(m.collections!.map((c) => [c.id, c]));
    expect(byId.get('c1')!.name).toBe('精读');
    expect(byId.get('c2')!.deletedAt).toBe(9);
    expect(byId.get('c3')!.name).toBe('其他');
  });

  it('works when the remote file does not exist yet', () => {
    const m = mergeBundles(bundle([clip('a', 10)], [{ id: 'c', name: 'n', createdAt: 1 }]), null);
    expect(m.version).toBe(2);
    expect(m.clips).toHaveLength(1);
    expect(m.collections).toHaveLength(1);
  });
});

describe('tombstone pruning', () => {
  const DAY = 86_400_000;
  const now = 1_800_000_000_000;

  it('drops tombstones older than the trash retention window', () => {
    const old = clip('old', now - 40 * DAY, { deletedAt: now - 40 * DAY });
    const fresh = clip('fresh', now - 2 * DAY, { deletedAt: now - 2 * DAY });
    const active = clip('live', now - 50 * DAY);
    const out = pruneExpiredTombstones(bundle([old, fresh, active]), now);
    expect(out.clips.map((c) => c.id).sort()).toEqual(['fresh', 'live']);
  });

  it('keeps a recent tombstone so deletions still propagate', () => {
    const tomb = clip('a', now - DAY, { deletedAt: now - DAY });
    expect(pruneExpiredTombstones(bundle([tomb]), now).clips).toHaveLength(1);
  });

  it('also prunes expired collection tombstones', () => {
    const old: Collection = { id: 'old', name: 'old', createdAt: 1, deletedAt: now - 40 * DAY };
    const fresh: Collection = { id: 'fresh', name: 'fresh', createdAt: 1, deletedAt: now - DAY };
    const live: Collection = { id: 'live', name: 'live', createdAt: 1 };
    const out = pruneExpiredTombstones(bundle([], [old, fresh, live]), now);
    expect(out.collections!.map((c) => c.id).sort()).toEqual(['fresh', 'live']);
  });
});

describe('WebDAV addresses', () => {
  it('adds https:// when the scheme is missing', () => {
    expect(normalizeBase('dav.jianguoyun.com/dav/')).toBe('https://dav.jianguoyun.com/dav');
  });
  it('keeps an explicit http scheme (self-hosted NAS)', () => {
    expect(normalizeBase('http://192.168.1.9:5005/')).toBe('http://192.168.1.9:5005');
  });
  it('builds an encoded file URL under the folder', () => {
    expect(fileUrl(cfg)).toBe('https://dav.example.com/dav/marklet/notes/marklet-backup.json');
    expect(fileUrl({ ...cfg, folder: '我的 笔记' }))
      .toBe('https://dav.example.com/dav/%E6%88%91%E7%9A%84%20%E7%AC%94%E8%AE%B0/marklet-backup.json');
  });
  it('builds each folder level for MKCOL', () => {
    expect(folderUrl(cfg, 1)).toBe('https://dav.example.com/dav/marklet');
    expect(folderUrl(cfg, 2)).toBe('https://dav.example.com/dav/marklet/notes');
  });
  it('rejects path traversal', () => {
    expect(() => folderSegments('../etc')).toThrow();
  });
  it('derives the permission origin pattern', () => {
    expect(originPattern('dav.example.com/dav/')).toBe('https://dav.example.com/*');
    expect(originPattern('http://192.168.1.9:5005/dav')).toBe('http://192.168.1.9:5005/*');
  });
});

describe('sync conflicts', () => {
  const LAST = 1000;

  it('flags a record both sides edited after the last sync', () => {
    const local = bundle([clip('a', 1200, { note: 'mine' })]);
    const remote = bundle([clip('a', 1300, { note: 'theirs' })]);
    const found = detectConflicts(local, remote, LAST);
    expect(found).toHaveLength(1);
    expect(found[0].local.note).toBe('mine');
    expect(found[0].remote.note).toBe('theirs');
  });

  it('ignores a record only one side touched', () => {
    expect(detectConflicts(bundle([clip('a', 1200)]), bundle([clip('a', 900)]), LAST)).toHaveLength(0);
    expect(detectConflicts(bundle([clip('a', 900)]), bundle([clip('a', 1200)]), LAST)).toHaveLength(0);
  });

  it('does not flag identical content, even when both timestamps moved', () => {
    const local = bundle([clip('a', 1200, { note: 'same' })]);
    const remote = bundle([clip('a', 1300, { note: 'same' })]);
    expect(detectConflicts(local, remote, LAST)).toHaveLength(0);
  });

  it('treats delete-vs-edit as a conflict', () => {
    const local = bundle([clip('a', 1200, { deletedAt: 1200 })]);
    const remote = bundle([clip('a', 1300, { note: 'still here' })]);
    const found = detectConflicts(local, remote, LAST);
    expect(found).toHaveLength(1);
    expect(found[0].local.deletedAt).toBe(1200);
  });

  it('stays quiet on the very first sync (no baseline)', () => {
    expect(detectConflicts(bundle([clip('a', 1200)]), bundle([clip('a', 1300)]), undefined)).toHaveLength(0);
    expect(detectConflicts(bundle([clip('a', 1200)]), null, LAST)).toHaveLength(0);
  });

  it('fingerprint ignores updatedAt and tag order', () => {
    const a = clip('a', 1, { tags: ['x', 'y'] });
    const b = clip('a', 2, { tags: ['y', 'x'] });
    expect(clipFingerprint(a)).toBe(clipFingerprint(b));
    expect(clipFingerprint(a)).not.toBe(clipFingerprint(clip('a', 1, { note: 'diff' })));
  });
});

describe('collection conflicts', () => {
  const LAST = 1000;
  const col = (id: string, name: string, updatedAt: number, deletedAt?: number): Collection => ({
    id, name, createdAt: 1, updatedAt, ...(deletedAt ? { deletedAt } : {}),
  });

  it('flags two simultaneous renames', () => {
    const found = detectCollectionConflicts(
      bundle([], [col('c1', '本地名', 1200)]),
      bundle([], [col('c1', '云端名', 1300)]),
      LAST,
    );
    expect(found).toHaveLength(1);
    expect(found[0].local.name).toBe('本地名');
    expect(found[0].remote.name).toBe('云端名');
  });

  it('ignores a rename on only one side', () => {
    expect(detectCollectionConflicts(
      bundle([], [col('c1', '本地名', 1200)]),
      bundle([], [col('c1', '本地名', 900)]),
      LAST,
    )).toHaveLength(0);
  });

  it('ignores identical names even when both timestamps moved', () => {
    expect(detectCollectionConflicts(
      bundle([], [col('c1', '同名', 1200)]),
      bundle([], [col('c1', '同名', 1300)]),
      LAST,
    )).toHaveLength(0);
  });

  it('treats delete-vs-rename as a conflict', () => {
    const found = detectCollectionConflicts(
      bundle([], [col('c1', '待删', 1200, 1200)]),
      bundle([], [col('c1', '改过名', 1300)]),
      LAST,
    );
    expect(found).toHaveLength(1);
    expect(found[0].local.deletedAt).toBe(1200);
  });

  it('fingerprint ignores timestamps but catches name/delete changes', () => {
    expect(collectionFingerprint(col('c', 'A', 1))).toBe(collectionFingerprint(col('c', 'A', 9)));
    expect(collectionFingerprint(col('c', 'A', 1))).not.toBe(collectionFingerprint(col('c', 'B', 1)));
  });
});
