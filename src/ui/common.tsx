import { useEffect, useState, type ReactNode } from 'react';
import type { Clip, Settings } from '../lib/types';
import { DEFAULT_SETTINGS } from '../lib/types';
import { getSettings, onSettingsChanged } from '../lib/settings';
import { dict, resolveLang, fmt, type Dict } from '../lib/i18n';
import { textFragmentUrl } from '../lib/url';

export function useSettings(): [Settings, Dict] {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  useEffect(() => {
    void getSettings().then(setSettings);
    return onSettingsChanged(setSettings);
  }, []);
  useEffect(() => {
    const dark =
      settings.theme === 'dark' ||
      (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }, [settings.theme]);
  return [settings, dict(resolveLang(settings.lang))];
}

/** Highlight query hits inside text. */
export function markHits(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let i = 0, key = 0;
  while (i < text.length) {
    const idx = lower.indexOf(needle, i);
    if (idx === -1) { parts.push(text.slice(i)); break; }
    if (idx > i) parts.push(text.slice(i, idx));
    parts.push(<mark className="hit" key={key++}>{text.slice(idx, idx + q.length)}</mark>);
    i = idx + q.length;
  }
  return parts;
}

export function dateLabel(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function ClipMeta({ clip, t }: { clip: Clip; t: Dict }) {
  // Page clips jump to the article itself; image clips open the picture;
  // only text clips can use a Text Fragment to re-find the exact sentence.
  const href =
    clip.kind === 'image' && clip.imageUrl
      ? clip.imageUrl
      : clip.kind === 'page'
        ? clip.source.url
        : textFragmentUrl(clip.source.url, clip.quote, clip.source.anchor?.prefix);
  return (
    <div className="clip-meta">
      <a href={href} target="_blank" rel="noopener noreferrer" title={clip.source.title}>
        {clip.source.siteName || clip.source.title || clip.source.url}
      </a>
      <span>{dateLabel(clip.createdAt)}</span>
      {clip.tags.map((tag) => <span className="tag-chip" key={tag}>{tag}</span>)}
    </div>
  );
}

export function useToast(): [ReactNode, (msg: string) => void] {
  const [msg, setMsg] = useState('');
  const show = (m: string) => {
    setMsg(m);
    window.setTimeout(() => setMsg(''), 2200);
  };
  return [msg ? <div className="toast-bar">{msg}</div> : null, show];
}

export { fmt };
