/**
 * Lightweight readability-style article extraction.
 * Scores block candidates by text density, link density and semantic hints,
 * then returns the best block's plain text (no HTML is stored).
 */

const NOISE = /^(nav|header|footer|aside|sidebar|comment|menu|breadcrumb|share|related|recommend|advert|banner|popup|modal|toolbar)/i;
const POSITIVE = /article|content|post|entry|main|body|text|story/i;
const NEGATIVE = /comment|combx|contact|foot|header|menu|nav|sidebar|sponsor|ad-|widget|share|related|promo/i;

export interface ExtractedPage {
  title: string;
  text: string;
  author?: string;
  publishedAt?: number;
}

function linkDensity(el: Element): number {
  const total = (el.textContent ?? '').length || 1;
  let linked = 0;
  el.querySelectorAll('a').forEach((a) => { linked += (a.textContent ?? '').length; });
  return linked / total;
}

function metaContent(selectors: string[]): string | undefined {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    const v = el?.getAttribute('content')?.trim()
      || el?.getAttribute('datetime')?.trim()
      || el?.textContent?.trim();
    if (v) return v;
  }
  return undefined;
}

function blockText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('script,style,noscript,nav,header,footer,aside,form,button,figure figcaption,iframe').forEach((n) => n.remove());
  // Marklet's own highlight wrappers (legacy <mark data-marklet>) must keep
  // their text; removing them silently cut every highlighted sentence out of a
  // whole-page clip. Our shadow host is a data-marklet element too, so unwrap
  // marks and drop the remaining non-mark nodes.
  clone.querySelectorAll('[data-marklet]').forEach((n) => {
    if (n.tagName === 'MARK') n.replaceWith(...Array.from(n.childNodes));
    else n.remove();
  });
  // paragraph-ish separation
  clone.querySelectorAll('p,div,section,li,h1,h2,h3,h4,blockquote,pre,br').forEach((n) => {
    n.insertBefore(document.createTextNode('\n'), n.firstChild);
  });
  return (clone.textContent ?? '')
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

export interface PageMeta {
  /** Canonical URL when the page declares one, otherwise the current URL. */
  url: string;
  canonicalUrl?: string;
  title: string;
  siteName?: string;
  author?: string;
  publishedAt?: number;
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flattenJsonLd(value: unknown, out: JsonRecord[]): void {
  if (Array.isArray(value)) {
    value.forEach((v) => flattenJsonLd(v, out));
  } else if (isRecord(value)) {
    out.push(value);
    if (value['@graph']) flattenJsonLd(value['@graph'], out);
  }
}

function jsonLdRecords(): JsonRecord[] {
  const out: JsonRecord[] = [];
  document.querySelectorAll('script[type="application/ld+json"]').forEach((node) => {
    try {
      flattenJsonLd(JSON.parse(node.textContent ?? ''), out);
    } catch {
      // One broken block must not discard the rest of the page's metadata.
    }
  });
  return out;
}

function jsonLdTypeScore(record: JsonRecord): number {
  const raw = record['@type'];
  const types = (Array.isArray(raw) ? raw : [raw]).filter((t): t is string => typeof t === 'string');
  if (types.some((t) => /^(Article|NewsArticle|BlogPosting|Report|ScholarlyArticle|TechArticle)$/i.test(t))) return 3;
  if (types.some((t) => /^(WebPage|ItemPage|AboutPage)$/i.test(t))) return 2;
  if (types.some((t) => /^(WebSite|Organization|Person)$/i.test(t))) return 1;
  return 0;
}

function bestJsonLd(): JsonRecord | undefined {
  return jsonLdRecords().sort((a, b) => jsonLdTypeScore(b) - jsonLdTypeScore(a))[0];
}

function jsonLdText(record: JsonRecord | undefined, keys: string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const v = record[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (isRecord(v) && typeof v.name === 'string' && v.name.trim()) return v.name.trim();
  }
  return undefined;
}

function resolveHttpUrl(raw: string | null | undefined, base: string): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function cleanTitle(title: string, siteName?: string): string {
  let out = title.replace(/\s+/g, ' ').trim();
  if (!siteName) return out;
  const site = siteName.replace(/\s+/g, ' ').trim();
  if (!site || site.length < 2) return out;
  const escaped = site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  out = out.replace(new RegExp(`\\s*[|·—–\\-]\\s*${escaped}\\s*$`, 'i'), '').trim();
  out = out.replace(new RegExp(`^\\s*${escaped}\\s*[|·—–\\-]\\s*`, 'i'), '').trim();
  return out || title.trim();
}

function hostName(url: string): string | undefined {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || undefined;
  } catch {
    return undefined;
  }
}

/** Author / publish date / title / canonical URL shared by all clip kinds. */
export function pageMeta(): PageMeta {
  const base = location.href;
  const ld = bestJsonLd();

  const canonicalHref = document.querySelector('link[rel~="canonical" i]')?.getAttribute('href');
  const canonical = resolveHttpUrl(canonicalHref, base);
  const ogUrl = resolveHttpUrl(metaContent(['meta[property="og:url"]']), base);
  const twitterUrl = resolveHttpUrl(metaContent(['meta[name="twitter:url"]']), base);
  const url = canonical || ogUrl || twitterUrl || base;

  const siteName =
    metaContent(['meta[property="og:site_name"]', 'meta[name="application-name"]']) ||
    jsonLdText(ld, ['publisher', 'isPartOf']) ||
    metaContent(['meta[name="twitter:site"]'])?.replace(/^@/, '') ||
    hostName(url);

  const rawTitle =
    metaContent([
      'meta[property="og:title"]',
      'meta[name="twitter:title"]',
    ]) ||
    jsonLdText(ld, ['headline', 'name']) ||
    metaContent(['meta[name="title"]', '[itemprop="headline"]']) ||
    document.querySelector('article h1, h1')?.textContent?.trim() ||
    document.title;

  const title = cleanTitle(rawTitle, siteName);

  const author =
    metaContent(['meta[name="author"]', 'meta[property="article:author"]', '[itemprop="author"] [itemprop="name"]']) ||
    jsonLdText(ld, ['author', 'creator']);

  const publishedRaw =
    metaContent([
      'meta[property="article:published_time"]',
      'meta[name="publishdate"]',
      'meta[name="date"]',
      '[itemprop="datePublished"]',
      'time[datetime]',
    ]) ||
    jsonLdText(ld, ['datePublished', 'dateCreated']) ||
    document.querySelector('time[datetime]')?.getAttribute('datetime') ||
    undefined;
  const parsed = publishedRaw ? Date.parse(publishedRaw) : NaN;

  return {
    url,
    ...(canonical && canonical !== base ? { canonicalUrl: canonical } : {}),
    title,
    ...(siteName ? { siteName } : {}),
    ...(author ? { author } : {}),
    ...(Number.isFinite(parsed) ? { publishedAt: parsed } : {}),
  };
}

export function extractArticle(): ExtractedPage | null {
  const meta = pageMeta();
  const title = meta.title;
  const author = meta.author;
  const publishedAt = meta.publishedAt;

  const candidates: { el: Element; score: number }[] = [];
  const root = document.querySelector('article') ?? document.body;
  const blocks = root.querySelectorAll('article, main, section, div, [role="main"]');
  const pool: Element[] = [root as Element, ...Array.from(blocks)];

  for (const el of pool) {
    const text = el.textContent ?? '';
    // Short Chinese articles can be well under 200 chars — do not demand length,
    // the final text floor after noise stripping is what matters.
    if (text.length < 80) continue;
    const ident = `${el.className} ${el.id}`;
    if (NOISE.test(String(el.id)) && !POSITIVE.test(String(el.className))) continue;
    const ld = linkDensity(el);
    if (ld > 0.5) continue;
    const paragraphs = el.querySelectorAll('p').length;
    let score = Math.min(text.length, 8000) / 100 + paragraphs * 8 - ld * 100;
    if (POSITIVE.test(ident)) score += 40;
    if (NEGATIVE.test(ident)) score -= 40;
    if (el.tagName === 'ARTICLE' || el.tagName === 'MAIN') score += 60;
    // prefer deeper (more specific) blocks over whole-body wrappers
    score -= (text.length > 20000 ? 30 : 0);
    candidates.push({ el, score });
  }

  // No candidate passed the filters (tiny page, unusual markup): fall back to the
  // most paragraph-dense block, then to <main>/<article>/<body>.
  if (!candidates.length) {
    const fallback = densestBlock(root) ?? document.querySelector('main, article') ?? document.body;
    const text = fallback ? blockText(fallback) : '';
    if (text.length < 60) return null;
    return {
      title,
      text: text.slice(0, 100_000),
      author,
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0].el;
  const text = blockText(best);
  if (text.length < 60) return null;
  return {
    title,
    text: text.slice(0, 100_000),
    author,
    publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
  };
}

/** The element with the most paragraphs (ties broken by text length). */
function densestBlock(root: Element): Element | null {
  let best: Element | null = null;
  let bestP = 0;
  root.querySelectorAll('main, article, section, div').forEach((el) => {
    const n = el.querySelectorAll('p').length;
    if (n > bestP) { bestP = n; best = el; }
  });
  return best;
}
