import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import type { Clip } from '../lib/types';
import {
  listActive, listTrash, softDelete, restoreClip, updateClip, db,
  exportBundle, importBundle, purgeOldTrash, TRASH_RETENTION_DAYS,
} from '../lib/db';
import { SearchIndex } from '../lib/search';
import { setSettings } from '../lib/settings';
import {
  clipsToMarkdown, downloadText, bundleFilename, markdownFilename, parseBundle,
} from '../lib/export';
import { useSettings, ClipMeta, markHits, dateLabel, useToast, fmt } from '../ui/common';
import type { Dict } from '../lib/i18n';

type View = 'workbench' | 'wall' | 'trash' | 'settings';

// ---------- card ----------

function ClipCard({ clip, t, query, trash, onChanged, showToast }: {
  clip: Clip; t: Dict; query: string; trash?: boolean;
  onChanged: () => void; showToast: (m: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(clip.note);
  const [tags, setTags] = useState(clip.tags.join(', '));

  const saveEdit = async () => {
    const tagList = [...new Set(tags.split(/[,，;；\s]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 8);
    await updateClip(clip.id, { note: note.trim(), tags: tagList });
    setEditing(false);
    onChanged();
  };

  const copy = async () => {
    const text = clip.note ? `> ${clip.quote}\n\n${clip.note}\n\n— ${clip.source.url}` : `> ${clip.quote}\n\n— ${clip.source.url}`;
    await navigator.clipboard.writeText(text);
    showToast(t.copied);
  };

  return (
    <div className="card">
      <div className="clip-quote">{markHits(clip.quote, query)}</div>
      {editing ? (
        <div className="edit-area">
          <textarea className="input" value={note} placeholder={t.notePlaceholder}
            onChange={(e) => setNote(e.target.value)} autoFocus />
          <input className="input" style={{ marginTop: 6 }} value={tags} placeholder={t.tagsPlaceholder}
            onChange={(e) => setTags(e.target.value)} />
          <div style={{ display: 'flex', gap: 6, marginTop: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-sm" onClick={() => setEditing(false)}>{t.cancel}</button>
            <button className="btn btn-sm btn-primary" onClick={saveEdit}>{t.save}</button>
          </div>
        </div>
      ) : (
        <>
          {clip.note && <div className="clip-note">{markHits(clip.note, query)}</div>}
          <ClipMeta clip={clip} t={t} />
          {trash && clip.deletedAt && (
            <div className="clip-meta">
              <span>{fmt(t.deletedDaysLeft, { n: Math.max(0, TRASH_RETENTION_DAYS - Math.floor((Date.now() - clip.deletedAt) / 86400000)) })}</span>
            </div>
          )}
        </>
      )}
      {!editing && (
        <div className="card-actions">
          {trash ? (
            <>
              <button className="btn btn-sm" onClick={async () => { await restoreClip(clip.id); onChanged(); }}>{t.restore}</button>
              <button className="btn btn-sm btn-danger" onClick={async () => {
                if (confirm(t.confirmDelete)) { await db.clips.delete(clip.id); onChanged(); }
              }}>{t.deleteForever}</button>
            </>
          ) : (
            <>
              <button className="btn btn-sm" onClick={() => { setNote(clip.note); setTags(clip.tags.join(', ')); setEditing(true); }}>{t.edit}</button>
              <button className="btn btn-sm" onClick={copy}>{t.copy}</button>
              <button className="btn btn-sm btn-danger" onClick={async () => { await softDelete(clip.id); showToast(t.undo); onChanged(); }}>{t.delete}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- settings view ----------

function SettingsView({ t }: { t: Dict }) {
  const [settings] = useSettings();
  const [toast, showToast] = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const doExportJson = async () => {
    const bundle = await exportBundle();
    downloadText(bundleFilename(), JSON.stringify(bundle, null, 2), 'application/json');
  };
  const doExportMd = async () => {
    const clips = await listActive();
    downloadText(markdownFilename(), clipsToMarkdown(clips), 'text/markdown');
  };
  const doImport = async (file: File) => {
    const bundle = parseBundle(await file.text());
    if (!bundle) { showToast(t.importInvalid); return; }
    const r = await importBundle(bundle);
    showToast(fmt(t.importDone, { a: r.added, b: r.updated }));
  };

  const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="settings-row"><label>{label}</label>{children}</div>
  );
  const Toggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
    <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
  );

  return (
    <div className="settings-panel">
      {toast}
      <div className="card">
        <Row label={t.theme}>
          <select className="input" style={{ width: 140 }} value={settings.theme}
            onChange={(e) => void setSettings({ theme: e.target.value as any })}>
            <option value="system">{t.themeSystem}</option>
            <option value="light">{t.themeLight}</option>
            <option value="dark">{t.themeDark}</option>
          </select>
        </Row>
        <Row label={t.language}>
          <select className="input" style={{ width: 140 }} value={settings.lang}
            onChange={(e) => void setSettings({ lang: e.target.value as any })}>
            <option value="auto">{t.langAuto}</option>
            <option value="zh">中文</option>
            <option value="en">English</option>
          </select>
        </Row>
        <Row label={t.floatButton}>
          <Toggle value={settings.floatButton} onChange={(v) => void setSettings({ floatButton: v })} />
        </Row>
        <Row label={t.dailyReviewSetting}>
          <Toggle value={settings.dailyReview} onChange={(v) => void setSettings({ dailyReview: v })} />
        </Row>
        <Row label={t.adaptiveNote}>
          <Toggle value={settings.adaptiveNote} onChange={(v) => void setSettings({ adaptiveNote: v })} />
        </Row>
      </div>
      <div className="card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" onClick={doExportJson}>{t.exportJson}</button>
        <button className="btn" onClick={doExportMd}>{t.exportMd}</button>
        <button className="btn" onClick={() => fileRef.current?.click()}>{t.importJson}</button>
        <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ''; }} />
      </div>
      <p className="settings-note">{t.privacyNote} · Marklet v{chrome.runtime.getManifest().version}</p>
    </div>
  );
}

// ---------- library root ----------

function Library() {
  const [, t] = useSettings();
  const [view, setView] = useState<View>('workbench');
  const [clips, setClips] = useState<Clip[]>([]);
  const [trashClips, setTrashClips] = useState<Clip[]>([]);
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [siteFilter, setSiteFilter] = useState('');
  const [toast, showToast] = useToast();

  const reload = useCallback(() => {
    void listActive().then(setClips);
    void listTrash().then(setTrashClips);
  }, []);

  useEffect(() => {
    reload();
    void purgeOldTrash().then((n) => { if (n) reload(); });
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [reload]);

  const index = useMemo(() => {
    const ix = new SearchIndex();
    ix.build(clips);
    return ix;
  }, [clips]);

  const allTags = useMemo(() => {
    const count = new Map<string, number>();
    clips.forEach((c) => c.tags.forEach((tag) => count.set(tag, (count.get(tag) ?? 0) + 1)));
    return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  }, [clips]);

  const allSites = useMemo(() => {
    const count = new Map<string, number>();
    clips.forEach((c) => {
      const s = c.source.siteName || c.source.url;
      count.set(s, (count.get(s) ?? 0) + 1);
    });
    return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30);
  }, [clips]);

  const shown = useMemo(() => {
    let base = query.trim() ? index.search(query, 500).map((h) => h.clip) : clips;
    if (tagFilter) base = base.filter((c) => c.tags.includes(tagFilter));
    if (siteFilter) base = base.filter((c) => (c.source.siteName || c.source.url) === siteFilter);
    return base;
  }, [clips, query, index, tagFilter, siteFilter]);

  const emptyTrash = async () => {
    if (!confirm(t.confirmEmptyTrash)) return;
    await db.clips.bulkDelete(trashClips.map((c) => c.id));
    reload();
  };

  // group by date for workbench
  const grouped = useMemo(() => {
    if (query.trim() || view !== 'workbench') return null;
    const map = new Map<string, Clip[]>();
    for (const c of shown) {
      const d = dateLabel(c.createdAt);
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(c);
    }
    return [...map.entries()];
  }, [shown, query, view]);

  const cardProps = { t, query, onChanged: reload, showToast };

  return (
    <div className="lib">
      {toast}
      <div className="lib-top">
        <div className="lib-logo">Mark<em>let</em></div>
        <input className="input lib-search" placeholder={t.quickSearch}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="lib-tabs">
          {(['workbench', 'wall', 'trash', 'settings'] as View[]).map((v) => (
            <button key={v} className={`lib-tab ${view === v ? 'active' : ''}`} onClick={() => setView(v)}>
              {v === 'workbench' ? t.workbench : v === 'wall' ? t.wall : v === 'trash' ? t.trash : t.settings}
            </button>
          ))}
        </div>
      </div>
      <div className="lib-body">
        {(view === 'workbench' || view === 'wall') && (
          <>
            <div className="lib-filters">
              <select className="input" style={{ width: 'auto' }} value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
                <option value="">{t.allTags}</option>
                {allTags.map(([tag, n]) => <option key={tag} value={tag}>{tag} ({n})</option>)}
              </select>
              <select className="input" style={{ width: 'auto' }} value={siteFilter} onChange={(e) => setSiteFilter(e.target.value)}>
                <option value="">{t.allSites}</option>
                {allSites.map(([s, n]) => <option key={s} value={s}>{s} ({n})</option>)}
              </select>
              <span className="lib-count">{fmt(t.cardsCount, { n: shown.length })}</span>
            </div>
            {shown.length === 0 && <div className="empty-state">{query || tagFilter || siteFilter ? t.noResults : t.empty}</div>}
            {view === 'wall' ? (
              <div className="wall">
                {shown.map((c) => <ClipCard key={c.id} clip={c} {...cardProps} />)}
              </div>
            ) : grouped ? (
              <div className="workbench-list">
                {grouped.map(([date, group]) => (
                  <div key={date}>
                    <div className="date-divider">{date}</div>
                    {group.map((c) => <div key={c.id} style={{ marginTop: 10 }}><ClipCard clip={c} {...cardProps} /></div>)}
                  </div>
                ))}
              </div>
            ) : (
              <div className="workbench-list">
                {shown.map((c) => <ClipCard key={c.id} clip={c} {...cardProps} />)}
              </div>
            )}
          </>
        )}
        {view === 'trash' && (
          <div className="workbench-list">
            <div className="lib-filters">
              <span className="lib-count">{fmt(t.cardsCount, { n: trashClips.length })}</span>
              {trashClips.length > 0 && <button className="btn btn-sm btn-danger" onClick={emptyTrash}>{t.emptyTrashBtn}</button>}
            </div>
            {trashClips.length === 0 && <div className="empty-state">{t.emptyTrash}</div>}
            {trashClips.map((c) => <ClipCard key={c.id} clip={c} {...cardProps} trash />)}
          </div>
        )}
        {view === 'settings' && <SettingsView t={t} />}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Library />);
