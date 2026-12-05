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
  title: string;
  author?: string;
  publishedAt?: number;
}

/** Author / publish date / title shared by article clips and text citations. */
export function pageMeta(): PageMeta {
  const title =
    metaContent(['meta[property="og:title"]', 'meta[name="twitter:title"]']) ||
    document.querySelector('h1')?.textContent?.trim() ||
    document.title;

  const author = metaContent([
    'meta[name="author"]', 'meta[property="article:author"]', '[itemprop="author"] [itemprop="name"]',
  ]);
  const publishedRaw = metaContent([
    'meta[property="article:published_time"]', 'meta[name="publishdate"]', 'time[datetime]',
  ]) ?? document.querySelector('time[datetime]')?.getAttribute('datetime') ?? undefined;
  const parsed = publishedRaw ? Date.parse(publishedRaw) : NaN;
  return { title, author, publishedAt: Number.isFinite(parsed) ? parsed : undefined };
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
