import type { Clip } from './types';

export type CiteStyle = 'gbt7714' | 'apa';

function dateParts(ts: number) {
  const d = new Date(ts);
  return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

function pad(n: number): string { return String(n).padStart(2, '0'); }

/**
 * Web page citations.
 * GB/T 7714-2015: 作者. 题名[EB/OL]. (发布日期)[引用日期]. URL.
 * APA 7: Author. (Year, Month Day). Title. Site Name. URL
 * Missing author falls back to site name; missing publish date is omitted (never invented).
 * `accessedAt` is the citation (access) date — today by default; tests pass a fixed value.
 */
export function citeClip(clip: Clip, style: CiteStyle, accessedAt = Date.now()): string {
  const title = clip.source.title?.trim() || clip.quote.slice(0, 40);
  const site = clip.source.siteName?.trim() || '';
  const author = clip.source.author?.trim();
  const accessed = dateParts(accessedAt);
  const pub = clip.source.publishedAt ? dateParts(clip.source.publishedAt) : null;
  const url = clip.source.url;

  if (style === 'gbt7714') {
    const who = author || site || '佚名';
    const pubPart = pub ? `(${pub.y}-${pad(pub.m)}-${pad(pub.d)})` : '';
    const accPart = `[${accessed.y}-${pad(accessed.m)}-${pad(accessed.d)}]`;
    return `${who}. ${title}[EB/OL]. ${pubPart}${accPart}. ${url}.`;
  }

  // APA 7 — group author (site) is acceptable when no personal author is known.
  const parts: string[] = [];
  if (author) parts.push(`${author}.`);
  else if (site) parts.push(`${site}.`);
  parts.push(pub ? `(${pub.y}, ${MONTHS_EN[pub.m - 1]} ${pub.d}).` : '(n.d.).');
  parts.push(`${title}.`);
  if (author && site) parts.push(`${site}.`);
  parts.push(url);
  return parts.join(' ');
}

/** One citation per source document, even if several clips came from the same page. */
export function clipsToCitations(clips: Clip[], style: CiteStyle, accessedAt = Date.now()): string {
  const header = style === 'gbt7714' ? '# Marklet 引用导出 · GB/T 7714-2015' : '# Marklet Citations · APA 7';
  const seen = new Set<string>();
  const unique: Clip[] = [];
  for (const c of clips) {
    const key = c.source.url;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }
  const lines = unique.map((c, i) => `[${i + 1}] ${citeClip(c, style, accessedAt)}`);
  return [header, '', ...lines, ''].join('\n');
}