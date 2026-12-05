import { describe, it, expect } from 'vitest';
import { tokenize, SearchIndex } from '../src/lib/search';
import { normalizeUrl, textFragmentUrl, siteNameOf } from '../src/lib/url';
import { clipsToMarkdown, parseBundle } from '../src/lib/export';
import { dailyPick } from '../src/lib/db';
import type { Clip } from '../src/lib/types';

function clip(id: string, quote: string, note = '', tags: string[] = []): Clip {
  return {
    id, kind: 'text', quote, note, tags,
    source: { url: 'https://example.com/a', title: 'Example' },
    createdAt: 1000 + Number(id.replace(/\D/g, '') || 0), updatedAt: 1000,
  };
}

describe('tokenize', () => {
  it('splits latin words lowercase', () => {
    expect(tokenize('Hello World')).toEqual(['hello', 'world']);
  });
  it('makes CJK bigrams', () => {
    expect(tokenize('阅读理解')).toEqual(['阅读', '读理', '理解']);
  });
  it('single CJK char kept', () => {
    expect(tokenize('读')).toEqual(['读']);
  });
  it('mixed text', () => {
    const t = tokenize('AI 时代');
    expect(t).toContain('ai');
    expect(t).toContain('时代');
  });
});

describe('SearchIndex', () => {
  const clips = [
    clip('1', '完美不是再没有什么可以加，而是再没有什么可以去掉。', '适用于代码与文章'),
    clip('2', 'Make something people want.', '留存才是被爱的证据', ['startup']),
    clip('3', '慢下来不是为了少做事', ''),
  ];
  it('finds CJK quote by bigram query', () => {
    const ix = new SearchIndex();
    ix.build(clips);
    const hits = ix.search('完美');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].clip.id).toBe('1');
  });
  it('finds note text', () => {
    const ix = new SearchIndex();
    ix.build(clips);
    const hits = ix.search('留存');
    expect(hits[0].clip.id).toBe('2');
  });
  it('finds by tag', () => {
    const ix = new SearchIndex();
    ix.build(clips);
    expect(ix.search('startup')[0].clip.id).toBe('2');
  });
  it('empty query returns nothing', () => {
    const ix = new SearchIndex();
    ix.build(clips);
    expect(ix.search('  ')).toEqual([]);
  });
  it('no match returns empty', () => {
    const ix = new SearchIndex();
    ix.build(clips);
    expect(ix.search('zzzz不存在')).toEqual([]);
  });
});

describe('normalizeUrl', () => {
  it('drops utm params and hash', () => {
    expect(normalizeUrl('https://a.com/p?utm_source=x&id=3#sec'))
      .toBe('https://a.com/p?id=3');
  });
  it('keeps meaningful params', () => {
    expect(normalizeUrl('https://a.com/s?q=test')).toBe('https://a.com/s?q=test');
  });
  it('root slash normalization', () => {
    expect(normalizeUrl('https://a.com/')).toBe('https://a.com');
  });
});

describe('textFragmentUrl', () => {
  it('short quote encoded whole', () => {
    const u = textFragmentUrl('https://a.com/p#x', 'hello world');
    expect(u).toBe('https://a.com/p#:~:text=hello%20world');
  });
  it('long quote uses start,end', () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const u = textFragmentUrl('https://a.com', long);
    expect(u).toContain(',');
    expect(u).toContain('word0');
    expect(u).toContain('word59');
  });
});

describe('siteNameOf', () => {
  it('strips www', () => {
    expect(siteNameOf('https://www.example.com/x')).toBe('example.com');
  });
});

describe('markdown export', () => {
  it('contains quote, note and source', () => {
    const md = clipsToMarkdown([clip('1', '一句好话', '我的想法', ['标签'])]);
    expect(md).toContain('> 一句好话');
    expect(md).toContain('我的想法');
    expect(md).toContain('https://example.com/a');
    expect(md).toContain('`标签`');
  });
});

describe('bundle parsing', () => {
  it('accepts valid bundle', () => {
    const b = { app: 'marklet', version: 1, exportedAt: 1, clips: [] };
    expect(parseBundle(JSON.stringify(b))).not.toBeNull();
  });
  it('rejects garbage', () => {
    expect(parseBundle('not json')).toBeNull();
    expect(parseBundle('{"app":"other"}')).toBeNull();
  });
});

describe('dailyPick', () => {
  const clips = Array.from({ length: 10 }, (_, i) => clip(String(i), `q${i}`));
  it('same seed same result', () => {
    expect(dailyPick(clips, 3, 42).map((c) => c.id))
      .toEqual(dailyPick(clips, 3, 42).map((c) => c.id));
  });
  it('different seed usually differs', () => {
    const a = dailyPick(clips, 3, 42).map((c) => c.id).join();
    const b = dailyPick(clips, 3, 43).map((c) => c.id).join();
    expect(a).not.toBe(b);
  });
  it('small pool returns all', () => {
    expect(dailyPick(clips.slice(0, 2), 3, 1)).toHaveLength(2);
  });
});
