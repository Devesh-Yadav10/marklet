import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import type { Clip, Collection, SyncSettings, SyncStatus } from '../lib/types';
import {
  listActive, listTrash, softDelete, restoreClip, updateClip,
  exportBundle, importBundle, purgeOldTrash, TRASH_RETENTION_DAYS,
  deleteClipForever, emptyTrash as purgeAllTrash,
  listCollections, createCollection, renameCollection, deleteCollection,
} from '../lib/db';
import { SearchIndex } from '../lib/search';
import { setSettings } from '../lib/settings';
import {
  clipsToMarkdown, downloadText, bundleFilename, markdownFilename, parseBundle,
} from '../lib/export';
import { clipsToCitations } from '../lib/cite';
import { seedDemoCards } from '../lib/demo';
import { originPattern, listConflicts, resolveConflict } from '../lib/sync';
import type { SyncConflict, ConflictAction } from '../lib/sync';
import { useSettings, ClipMeta, markHits, dateLabel, useToast, fmt, hitSnippet } from '../ui/common';
import type { ShowToast } from '../ui/common';
import { onDataChanged } from '../lib/bus';
import type { Dict } from '../lib/i18n';

type View = 'workbench' | 'wall' | 'trash' | 'settings';

// ---------- card ----------

function ClipCard({ clip, t, query, trash, collections, onChanged, showToast }: {
  clip: Clip; t: Dict; query: string; trash?: boolean;
  collections: Collection[];
  onChanged: () => void; showToast: ShowToast;
}) {
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [note, setNote] = useState(clip.note);
  const [tags, setTags] = useState(clip.tags.join(', '));
  const bodyHit = useMemo(
    () => (query.trim() && clip.pageContent ? hitSnippet(clip.pageContent, query) : ''),
    [clip.pageContent, query],
  );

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

  const collectionName = clip.collectionId
    ? collections.find((c) => c.id === clip.collectionId)?.name
    : undefined;

  return (
    <div className="card">
      {clip.kind === 'image' && clip.imageUrl && (
        <a href={clip.imageUrl} target="_blank" rel="noopener noreferrer" title={t.openImage}>
          <img className="clip-image" src={clip.imageUrl} alt={clip.quote} loading="lazy"
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
        </a>
      )}
      <div className="clip-quote">
        {clip.kind === 'page' && <span className="kind-badge">{t.pageCard}</span>}
        {clip.kind === 'image' && <span className="kind-badge">{t.imageCard}</span>}
        {markHits(clip.quote, query)}
      </div>
      {clip.kind === 'page' && clip.pageContent && (
        <div className="page-content-wrap">
          {bodyHit && !expanded && (
            <div className="page-snippet">{markHits(bodyHit, query)}</div>
          )}
          <button className="btn btn-sm" onClick={() => setExpanded(!expanded)}>
            {expanded ? t.hideContent : t.showContent}
          </button>
          {expanded && <div className="page-content">{markHits(clip.pageContent, query)}</div>}
        </div>
      )}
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
          {collectionName && (
            <div className="clip-meta"><span className="tag-chip active">{collectionName}</span></div>
          )}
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
                if (confirm(t.confirmDelete)) { await deleteClipForever(clip.id); onChanged(); }
              }}>{t.deleteForever}</button>
            </>
          ) : (
            <>
              <button className="btn btn-sm" onClick={() => { setNote(clip.note); setTags(clip.tags.join(', ')); setEditing(true); }}>{t.edit}</button>
              <button className="btn btn-sm" onClick={copy}>{t.copy}</button>
              <select className="btn btn-sm" value={clip.collectionId ?? ''}
                title={t.moveTo}
                onChange={async (e) => {
                  const v = e.target.value;
                  if (v === '__new__') {
                    const name = prompt(t.collectionName)?.trim();
                    if (!name) return;
                    const created = await createCollection(name);
                    await updateClip(clip.id, { collectionId: created.id });
                  } else {
                    await updateClip(clip.id, { collectionId: v === '__none__' || v === '' ? undefined : v });
                  }
                  onChanged();
                }}>
                <option value="" disabled>{t.moveTo}…</option>
                {clip.collectionId && <option value="__none__">{t.noCollection}</option>}
                {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                <option value="__new__">＋ {t.newCollection}</option>
              </select>
              <button className="btn btn-sm btn-danger" onClick={async () => {
                await softDelete(clip.id);
                showToast(t.undo, {
                  label: t.undoAction,
                  onClick: () => { void restoreClip(clip.id).then(onChanged); },
                });
                onChanged();
              }}>{t.delete}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- settings view ----------

function SettingsView({ t, collections, onChanged }: { t: Dict; collections: Collection[]; onChanged: () => void }) {
  const [settings] = useSettings();
  const [toast, showToast] = useToast();
  const [newName, setNewName] = useState('');
  const [sync, setSync] = useState<SyncSettings>(settings.sync);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({});
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [conflictOpen, setConflictOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setSync(settings.sync); }, [settings.sync]);

  const refreshStatus = useCallback(async () => {
    const r = await chrome.runtime.sendMessage({ type: 'get-sync-status' });
    if (r?.ok) setSyncStatus(r.status as SyncStatus);
    setConflicts(await listConflicts());
  }, []);

  useEffect(() => {
    void refreshStatus();
    const timer = setInterval(() => { void refreshStatus(); }, 3000);
    return () => clearInterval(timer);
  }, [refreshStatus]);

  const saveSync = async (patch: Partial<SyncSettings>) => {
    const next = { ...sync, ...patch };
    setSync(next);
    await setSettings({ sync: patch });
  };

  const ensurePermission = async (url: string): Promise<boolean> => {
    const pattern = originPattern(url);
    try {
      // Already granted (common case after the first time): no prompt needed.
      if (await chrome.permissions.contains({ origins: [pattern] })) return true;
      const ask = chrome.permissions.request({ origins: [pattern] });
      const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 60_000));
      return await Promise.race([ask, timeout]);
    } catch {
      return false;
    }
  };

  const errText = (code?: string) =>
    code === 'auth' ? t.syncErrAuth
      : code === 'permission' ? t.syncErrPermission
        : code === 'network' ? t.syncErrNetwork
          : code === 'format' ? t.syncErrFormat
            : code === 'http' ? t.syncErrHttp
              : code === 'config' ? t.syncErrConfig
                : code === 'busy' ? t.syncErrBusy
                  : (code ?? '');

  const doSyncNow = async () => {
    if (!sync.url.trim() || !sync.username.trim() || !sync.password) {
      showToast(t.syncNeedConfig);
      return;
    }
    if (!(await ensurePermission(sync.url))) { showToast(t.syncPermissionDenied); return; }
    const r = await chrome.runtime.sendMessage({ type: 'sync-now' });
    if (r?.ok) {
      const done = fmt(t.syncDone, { a: r.result.added, b: r.result.updated, c: r.result.total });
      showToast(r.result.conflicts
        ? `${done} · ${fmt(t.conflictCount, { n: r.result.conflicts })}`
        : done);
      onChanged();
    } else {
      showToast(fmt(t.syncFailed, { e: errText(r?.error?.code) }));
    }
    await refreshStatus();
  };

  const toggleSync = async (on: boolean) => {
    if (on) {
      if (!sync.url.trim() || !sync.username.trim() || !sync.password) {
        showToast(t.syncNeedConfig);
        return;
      }
      if (!(await ensurePermission(sync.url))) { showToast(t.syncPermissionDenied); return; }
    }
    await saveSync({ enabled: on });
    if (on) await doSyncNow();
  };

  const resolve = async (clipId: string, action: ConflictAction) => {
    await resolveConflict(clipId, action);
    const left = await listConflicts();
    setConflicts(left);
    if (!left.length) setConflictOpen(false);
    onChanged();
    showToast(t.conflictResolved);
    if (sync.enabled) {
      await chrome.runtime.sendMessage({ type: 'sync-now' });
      await refreshStatus();
    }
  };

  const syncLine = syncStatus.running
    ? t.syncRunning
    : syncStatus.lastError
      ? fmt(t.syncFailed, { e: errText(syncStatus.lastError) })
      : syncStatus.lastSyncAt
        ? `${fmt(t.syncLastAt, { d: new Date(syncStatus.lastSyncAt).toLocaleString() })} · ${fmt(t.syncStats, {
          a: syncStatus.added ?? 0, b: syncStatus.updated ?? 0, c: syncStatus.total ?? 0,
        })}`
        : t.syncNever;

  const doExportJson = async () => {
    const bundle = await exportBundle();
    downloadText(bundleFilename(), JSON.stringify(bundle, null, 2), 'application/json');
  };
  const doExportMd = async () => {
    const clips = await listActive();
    downloadText(markdownFilename(), clipsToMarkdown(clips), 'text/markdown');
  };
  const doExportCite = async (style: 'gbt7714' | 'apa') => {
    const clips = await listActive();
    downloadText(`marklet-citations-${style}.txt`, clipsToCitations(clips, style), 'text/plain');
  };
  const doImport = async (file: File) => {
    const bundle = parseBundle(await file.text());
    if (!bundle) { showToast(t.importInvalid); return; }
    const r = await importBundle(bundle);
    showToast(fmt(t.importDone, { a: r.added, b: r.updated }));
    onChanged();
  };

  const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="settings-row"><label>{label}</label>{children}</div>
  );
  const Toggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
    <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
  );
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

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

      <div className="card">
        <div className="popup-section-title" style={{ margin: '0 0 8px' }}><span>{t.collections}</span></div>
        {collections.map((c) => (
          <div className="settings-row" key={c.id}>
            <label>{c.name}</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-sm" onClick={async () => {
                const name = prompt(t.collectionName, c.name);
                if (name?.trim()) { await renameCollection(c.id, name); onChanged(); }
              }}>{t.rename}</button>
              <button className="btn btn-sm btn-danger" onClick={async () => {
                if (confirm(t.confirmDeleteCollection)) { await deleteCollection(c.id); onChanged(); }
              }}>{t.delete}</button>
            </div>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <input className="input" placeholder={t.collectionName} value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === 'Enter' && newName.trim()) {
                await createCollection(newName); setNewName(''); onChanged();
              }
            }} />
          <button className="btn btn-primary" style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }} onClick={async () => {
            if (newName.trim()) { await createCollection(newName); setNewName(''); onChanged(); }
          }}>{t.newCollection}</button>
        </div>
      </div>

      <div className="card">
        <div className="popup-section-title" style={{ margin: '0 0 8px' }}><span>{t.syncSection}</span></div>
        <Row label={t.syncEnable}>
          <Toggle value={sync.enabled} onChange={(v) => void toggleSync(v)} />
        </Row>
        <div className="settings-row settings-row-wide">
          <label>{t.syncServer}</label>
          <input className="input" placeholder="https://dav.jianguoyun.com/dav/" value={sync.url}
            onChange={(e) => setSync({ ...sync, url: e.target.value })}
            onBlur={(e) => void saveSync({ url: e.target.value.trim() })} />
        </div>
        <div className="settings-row settings-row-wide">
          <label>{t.syncAccount}</label>
          <input className="input" autoComplete="username" value={sync.username}
            onChange={(e) => setSync({ ...sync, username: e.target.value })}
            onBlur={(e) => void saveSync({ username: e.target.value.trim() })} />
        </div>
        <div className="settings-row settings-row-wide">
          <label>{t.syncPassword}</label>
          <input className="input" type="password" autoComplete="current-password" value={sync.password}
            onChange={(e) => setSync({ ...sync, password: e.target.value })}
            onBlur={(e) => void saveSync({ password: e.target.value })} />
        </div>
        <Row label={t.syncFolder}>
          <input className="input" style={{ width: 140 }} value={sync.folder}
            onChange={(e) => setSync({ ...sync, folder: e.target.value })}
            onBlur={(e) => void saveSync({ folder: e.target.value.trim() || 'marklet' })} />
        </Row>
        <Row label={t.syncInterval}>
          <select className="input" style={{ width: 140 }} value={sync.intervalMinutes}
            onChange={(e) => void saveSync({ intervalMinutes: Number(e.target.value) })}>
            <option value={5}>5</option>
            <option value={15}>15</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </Row>
        <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
          <button className="btn btn-primary" onClick={() => void doSyncNow()} disabled={syncStatus.running}>
            {syncStatus.running ? t.syncRunning : t.syncNow}
          </button>
          <span className="settings-note" style={{ margin: 0 }}>{syncLine}</span>
        </div>
        {conflicts.length > 0 && (
          <div className="conflict-banner">
            <span>{fmt(t.conflictCount, { n: conflicts.length })}</span>
            <button className="btn btn-sm" onClick={() => setConflictOpen(true)}>{t.conflictReview}</button>
          </div>
        )}
        <p className="settings-note">{t.syncJianguoHint}</p>
        <p className="settings-note">{t.syncCredentialNote}</p>
      </div>

      <div className="card" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" onClick={doExportJson}>{t.exportJson}</button>
        <button className="btn" onClick={doExportMd}>{t.exportMd}</button>
        <button className="btn" onClick={() => doExportCite('gbt7714')}>{t.exportCiteGbt}</button>
        <button className="btn" onClick={() => doExportCite('apa')}>{t.exportCiteApa}</button>
        <button className="btn" onClick={() => fileRef.current?.click()}>{t.importJson}</button>
        <input ref={fileRef} type="file" accept=".json,application/json" style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void doImport(f); e.target.value = ''; }} />
      </div>
      <p className="settings-note">
        {t.privacyNote} · Marklet v{chrome.runtime.getManifest().version} ·{' '}
        <button className="linklike" onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') })}>
          {t.guide}
        </button>
      </p>

      {conflictOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) setConflictOpen(false); }}>
          <div className="modal">
            <div className="modal-head">
              <strong>{t.conflictTitle}</strong>
              <button className="btn btn-sm" onClick={() => setConflictOpen(false)}>{t.close}</button>
            </div>
            <p className="settings-note" style={{ padding: '0 18px 10px' }}>{t.conflictHint}</p>
            <div className="modal-body">
              {conflicts.length === 0 && <p className="settings-note">{t.empty}</p>}
              {conflicts.map((c) => {
                const localDeleted = c.local.deletedAt !== undefined;
                const remoteDeleted = c.remote.deletedAt !== undefined;
                const anyDeleted = localDeleted || remoteDeleted;
                const title = c.local.source?.title || c.remote.source?.title || c.local.source?.url || '';
                return (
                  <div className="conflict-item" key={c.clipId}>
                    <div className="conflict-meta">{cut(title, 80)}</div>
                    <div className="conflict-quote">{cut(c.local.quote || c.remote.quote, 160)}</div>
                    <div className="conflict-diff">
                      <div className="conflict-side">
                        <div className="conflict-side-head">
                          {t.conflictLocal}{localDeleted ? ` · ${t.conflictDeleted}` : ''}
                        </div>
                        <div>{localDeleted ? t.conflictDeleted : (c.local.note || t.conflictNoNote)}</div>
                      </div>
                      <div className="conflict-side">
                        <div className="conflict-side-head">
                          {t.conflictRemote}{remoteDeleted ? ` · ${t.conflictDeleted}` : ''}
                        </div>
                        <div>{remoteDeleted ? t.conflictDeleted : (c.remote.note || t.conflictNoNote)}</div>
                      </div>
                    </div>
                    <div className="conflict-actions">
                      <button className="btn btn-sm" onClick={() => void resolve(c.clipId, 'local')}>
                        {t.conflictKeepLocal}
                      </button>
                      <button className="btn btn-sm" onClick={() => void resolve(c.clipId, 'remote')}>
                        {t.conflictKeepRemote}
                      </button>
                      {!anyDeleted && (
                        <button className="btn btn-sm" onClick={() => void resolve(c.clipId, 'both')}>
                          {t.conflictKeepBoth}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- library root ----------

function Library() {
  const [, t] = useSettings();
  const [view, setView] = useState<View>('workbench');
  const [clips, setClips] = useState<Clip[]>([]);
  const [trashClips, setTrashClips] = useState<Clip[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get('q') ?? '');
  const [tagFilter, setTagFilter] = useState('');
  const [siteFilter, setSiteFilter] = useState('');
  const [colFilter, setColFilter] = useState('');
  const [toast, showToast] = useToast();

  const reload = useCallback(() => {
    void listActive().then(setClips);
    void listTrash().then(setTrashClips);
    void listCollections().then(setCollections);
  }, []);

  const reloadTimer = useRef<number | undefined>(undefined);
  const scheduleReload = useCallback(() => {
    window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(reload, 150);
  }, [reload]);

  useEffect(() => {
    reload();
    void purgeOldTrash().then((n) => { if (n) reload(); });
    // Data-change broadcasts replace the old 5-second full reload (which rebuilt
    // the search index even when nothing changed). Keep a slow fallback and
    // refresh when the tab becomes visible again.
    const timer = setInterval(reload, 60_000);
    const off = onDataChanged(scheduleReload);
    const onVisible = () => { if (!document.hidden) scheduleReload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      off();
      window.clearTimeout(reloadTimer.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload, scheduleReload]);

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
    if (colFilter === '__none__') base = base.filter((c) => !c.collectionId);
    else if (colFilter) base = base.filter((c) => c.collectionId === colFilter);
    return base;
  }, [clips, query, index, tagFilter, siteFilter, colFilter]);

  const emptyTrash = async () => {
    if (!confirm(t.confirmEmptyTrash)) return;
    await purgeAllTrash();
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

  const cardProps = { t, query, collections, onChanged: reload, showToast };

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
              <select className="input" style={{ width: 'auto' }} value={colFilter} onChange={(e) => setColFilter(e.target.value)}>
                <option value="">{t.allCollections}</option>
                <option value="__none__">{t.noCollection}</option>
                {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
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
            {shown.length === 0 && (
              <div className="empty-state">
                <p>{query || tagFilter || siteFilter || colFilter ? t.noResults : t.empty}</p>
                {!(query || tagFilter || siteFilter || colFilter) && (
                  <div className="empty-actions">
                    <button className="btn btn-primary" onClick={async () => { await seedDemoCards(t); reload(); }}>
                      {t.welcomeLoadDemo}
                    </button>
                    <button className="btn" onClick={() => void chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') })}>
                      {t.guide}
                    </button>
                  </div>
                )}
              </div>
            )}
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
        {view === 'settings' && <SettingsView t={t} collections={collections} onChanged={reload} />}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Library />);
