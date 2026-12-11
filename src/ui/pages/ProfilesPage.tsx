import { useState } from 'preact/hooks';
import { useApp } from '../state/app.tsx';
import { encodeSummary, summarize } from '../../engine/summary.ts';
import { rateContextFor } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { loadHistory } from '../state/storage.ts';
import { getDesktop } from '../state/desktop.ts';
import { SITE_URL } from '../../legal.ts';
import './friends/friends.css';

export function ProfilesPage() {
  const app = useApp();
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, { url?: string; note: string }>>({});

  async function share(id: string) {
    try {
      const player = id === app.currentProfileId ? app.player : (await loadHistory(id)).at(-1) ?? null;
      if (!app.data || !player) throw new Error('This profile has no saved snapshot yet.');
      const payload = await encodeSummary(summarize(app.data, player, rateContextFor(app.data, player)));
      const base = getDesktop() ? SITE_URL : location.origin + location.pathname;
      const url = base + hrefFor.snapshot(payload);
      let note = 'Copy this link:';
      try {
        await navigator.clipboard.writeText(url);
        note = 'Link copied to the clipboard.';
      } catch { /* clipboard unavailable: the input below is the fallback */ }
      setLinks((l) => ({ ...l, [id]: { url, note } }));
    } catch (e) {
      setLinks((l) => ({ ...l, [id]: { note: e instanceof Error ? e.message : 'Could not create the link.' } }));
    }
  }

  return (
    <section>
      <h1>Profiles</h1>
      <p class="muted">One profile per character; importing a save of a known character adds a snapshot to its history.</p>
      {app.profiles.length === 0 && (
        <p>
          No profiles yet. <a href="#/import">Import a save</a>.
        </p>
      )}
      <ul class="profiles">
        {app.profiles.map((p) => {
          const current = p.id === app.currentProfileId;
          return (
            <li key={p.id} class={current ? 'current' : ''}>
              {editing === p.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void app.actions.renameProfile(p.id, name);
                    setEditing(null);
                  }}
                >
                  <input value={name} autoFocus onInput={(e) => setName((e.target as HTMLInputElement).value)} />
                  <button class="btn primary small">Save</button>
                  <button type="button" class="btn small" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <span class="pname">
                    {p.name}
                    {current && <span class="tag">active</span>}
                  </span>
                  <span class="muted">updated {new Date(p.updatedAt).toLocaleString()}</span>
                  <span class="row-actions">
                    {!current && (
                      <button class="btn small" onClick={() => app.actions.switchProfile(p.id)}>
                        Switch
                      </button>
                    )}
                    {!current && (
                      <a class="btn small" href={hrefFor.compare(p.id)}>
                        Compare
                      </a>
                    )}
                    <button class="btn small" onClick={() => void share(p.id)}>
                      Share snapshot link
                    </button>
                    <button
                      class="btn small"
                      onClick={() => {
                        setName(p.name);
                        setEditing(p.id);
                      }}
                    >
                      Rename
                    </button>
                    {confirm === p.id ? (
                      <>
                        <button class="btn small danger" onClick={() => (setConfirm(null), app.actions.deleteProfile(p.id))}>
                          Really delete
                        </button>
                        <button class="btn small" onClick={() => setConfirm(null)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button class="btn small" onClick={() => setConfirm(p.id)}>
                        Delete
                      </button>
                    )}
                  </span>
                  {links[p.id] && (
                    <div class="friends-link">
                      <span class="muted">{links[p.id]!.note}</span>
                      {links[p.id]!.url && (
                        <input readOnly value={links[p.id]!.url} onFocus={(e) => (e.target as HTMLInputElement).select()} />
                      )}
                    </div>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {app.history.length > 0 && <p class="muted">Current profile history: {app.history.length} snapshot(s) kept (max 30).</p>}
    </section>
  );
}
