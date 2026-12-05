import type { Clip } from './types';

const CJK = /[㐀-鿿豈-﫿]/;
const WORD = /[a-zA-Z0-9_]+/g;
/** Whole-page clips can hold 100k chars; indexing all of it multiplies memory. */
const BODY_INDEX_LIMIT = 30_000;

/** Tokenize: CJK -> character bigrams (+ unigrams for single chars), Latin -> lowercase words. */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(WORD)) tokens.push(m[0]);
  // CJK runs
  const runs = lower.split(/[^㐀-鿿豈-﫿]+/).filter(Boolean);
  for (const run of runs) {
    if (run.length === 1) {
      tokens.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

export interface SearchHit {
  clip: Clip;
  score: number;
}

interface DocEntry {
  clip: Clip;
  quoteTokens: Set<string>;
  noteTokens: Set<string>;
  tagTokens: Set<string>;
  titleTokens: Set<string>;
  /** whole-page clips carry their article text here; it must stay searchable */
  bodyTokens: Set<string>;
}

export class SearchIndex {
  private docs = new Map<string, DocEntry>();
  private df = new Map<string, number>();

  build(clips: Clip[]): void {
    this.docs.clear();
    this.df.clear();
    for (const clip of clips) this.addDoc(clip);
  }

  private addDoc(clip: Clip): void {
    const entry: DocEntry = {
      clip,
      quoteTokens: new Set(tokenize(clip.quote)),
      noteTokens: new Set(tokenize(clip.note ?? '')),
      tagTokens: new Set(clip.tags.flatMap((t) => tokenize(t))),
      titleTokens: new Set(tokenize(clip.source.title ?? '')),
      bodyTokens: new Set(tokenize((clip.pageContent ?? '').slice(0, BODY_INDEX_LIMIT))),
    };
    this.docs.set(clip.id, entry);
    const all = new Set([
      ...entry.quoteTokens, ...entry.noteTokens, ...entry.tagTokens,
      ...entry.titleTokens, ...entry.bodyTokens,
    ]);
    for (const t of all) this.df.set(t, (this.df.get(t) ?? 0) + 1);
  }

  search(query: string, limit = 200): SearchHit[] {
    const q = query.trim();
    if (!q) return [];
    const qTokens = tokenize(q);
    const N = Math.max(this.docs.size, 1);
    const hits: SearchHit[] = [];
    const rawLower = q.toLowerCase();
    for (const doc of this.docs.values()) {
      let score = 0;
      let matched = 0;
      for (const t of qTokens) {
        const idf = Math.log(1 + N / (1 + (this.df.get(t) ?? 0)));
        let s = 0;
        if (doc.quoteTokens.has(t)) s += 3 * idf;
        if (doc.noteTokens.has(t)) s += 2.5 * idf;
        if (doc.tagTokens.has(t)) s += 2 * idf;
        if (doc.bodyTokens.has(t)) s += 1.5 * idf;
        if (doc.titleTokens.has(t)) s += 1 * idf;
        if (s > 0) matched++;
        score += s;
      }
      if (matched === 0) continue;
      // require most query tokens to match for multi-token queries
      if (qTokens.length > 2 && matched < Math.ceil(qTokens.length * 0.6)) continue;
      // exact substring bonus
      if (doc.clip.quote.toLowerCase().includes(rawLower)) score += 6;
      if ((doc.clip.note ?? '').toLowerCase().includes(rawLower)) score += 4;
      if ((doc.clip.pageContent ?? '').toLowerCase().includes(rawLower)) score += 2;
      // gentle recency boost
      score += Math.min(1, doc.clip.createdAt / Date.now());
      hits.push({ clip: doc.clip, score });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }
}

export function hasCJK(text: string): boolean {
  return CJK.test(text);
}
