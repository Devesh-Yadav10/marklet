const TRACKING_PARAMS = /^(utm_|fbclid$|gclid$|msclkid$|spm$|scm$|ref_src$|ref_url$|igshid$|mc_cid$|mc_eid$)/i;

/** Normalize a URL for dedupe & per-page highlight lookup: drop tracking params and hash. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    const keep: [string, string][] = [];
    u.searchParams.forEach((v, k) => {
      if (!TRACKING_PARAMS.test(k)) keep.push([k, v]);
    });
    u.search = '';
    for (const [k, v] of keep) u.searchParams.append(k, v);
    // trailing slash on empty path is irrelevant
    if (u.pathname === '/') u.pathname = '';
    return u.toString().replace(/\/$/, '');
  } catch {
    return raw;
  }
}

/** Build a Text Fragment URL that scrolls to & flashes the quoted text. */
export function textFragmentUrl(url: string, exact: string, prefix?: string): string {
  const base = url.split('#')[0];
  const words = exact.trim().split(/\s+/);
  let fragment: string;
  if (exact.length <= 300) {
    fragment = encodeURIComponent(exact.trim());
  } else {
    // Long quotes: use start,end form (first/last few words)
    const start = words.slice(0, 6).join(' ');
    const end = words.slice(-6).join(' ');
    fragment = encodeURIComponent(start) + ',' + encodeURIComponent(end);
  }
  const prefixPart = prefix ? encodeURIComponent(prefix.slice(-20)) + '-,' : '';
  return `${base}#:~:text=${prefixPart}${fragment}`;
}

export function siteNameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
