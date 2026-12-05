import type { Clip, ExportBundle } from './types';

function dateStr(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function clipsToMarkdown(clips: Clip[]): string {
  const lines: string[] = ['# Marklet Export', '', `> ${clips.length} clips · ${dateStr(Date.now())}`, ''];
  // group by date
  const byDate = new Map<string, Clip[]>();
  for (const c of [...clips].sort((a, b) => b.createdAt - a.createdAt)) {
    const d = dateStr(c.createdAt);
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d)!.push(c);
  }
  for (const [date, group] of byDate) {
    lines.push(`## ${date}`, '');
    for (const c of group) {
      const quote = c.quote.split('\n').map((l) => `> ${l}`).join('\n');
      lines.push(quote, '');
      if (c.kind === 'image' && c.imageUrl) lines.push(`![](${c.imageUrl})`, '');
      if (c.note) lines.push(c.note, '');
      if (c.kind === 'page' && c.pageContent) {
        // Whole-page clips keep their body; cap so a giant article cannot bloat the file.
        lines.push(c.pageContent.slice(0, 20000), '');
      }
      const meta: string[] = [`[${c.source.title || c.source.url}](${c.source.url})`];
      if (c.tags.length) meta.push(c.tags.map((t) => `\`${t}\``).join(' '));
      lines.push(`— ${meta.join(' · ')}`, '', '---', '');
    }
  }
  return lines.join('\n');
}

export function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function bundleFilename(): string {
  return `marklet-backup-${dateStr(Date.now())}.json`;
}

export function markdownFilename(): string {
  return `marklet-${dateStr(Date.now())}.md`;
}

export function parseBundle(text: string): ExportBundle | null {
  try {
    const v = JSON.parse(text);
    if (v?.app === 'marklet' && (v?.version === 1 || v?.version === 2) && Array.isArray(v.clips)) return v;
    return null;
  } catch {
    return null;
  }
}
