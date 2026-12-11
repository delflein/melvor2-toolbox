import { useState } from 'preact/hooks';
import { useApp, type ImportResult } from '../state/app.tsx';
import type { DesktopState } from '../state/desktop.ts';
import { timeAgo, useNow } from '../state/time.ts';
import { REPO_URL } from '../../legal.ts';

function updateLine(u: DesktopState['update']): string {
  if (!u) return 'Update status unknown.';
  switch (u.state) {
    case 'checking':
      return 'Checking for updates...';
    case 'up-to-date':
      return 'You have the latest version.';
    case 'available':
      return `Version ${u.latest ?? ''} is available.`;
    case 'downloading':
      return `Downloading ${u.latest ?? 'update'}: ${Math.round((u.progress ?? 0) * 100)}%`;
    case 'ready':
      return `Version ${u.latest ?? ''} is downloaded.`;
    case 'error':
      return `Update check failed: ${u.error ?? 'unknown error'}`;
    default:
      return 'Updates are checked on start and every 6 hours.';
  }
}

function DesktopCard(props: { desktop: DesktopState; now: number }) {
  const { desktop: d, now } = props;
  const w = d.watch;
  const u = d.update;
  return (
    <div class="card">
      <h2>Save folder (desktop app)</h2>
      <p>
        Watching <code>{w?.root ?? '...'}</code> for the newest <code>save_*.sav</code>; every new save is imported
        automatically.
      </p>
      {w && w.folders.length > 0 && (
        <ul class="muted">
          {w.folders.map((f) => (
            <li key={f}>
              <code>{f}</code>
            </li>
          ))}
        </ul>
      )}
      {w?.lastFile && w.lastMtime && (
        <p>
          Last save: <code>{w.lastFile}</code>, written {timeAgo(w.lastMtime, now)}
        </p>
      )}
      {w?.error && <p class="notice error">{w.error}</p>}
      <p>
        <button class="btn" onClick={() => void d.chooseFolder()}>
          Choose folder...
        </button>{' '}
        <button class="btn" onClick={() => void d.resetFolder()}>
          Use default
        </button>
      </p>
      <p class="muted">
        Version {d.version || '?'}. {updateLine(u)}
        {u?.state === 'available' && u.url && (
          <>
            {' '}
            <a href={u.url} target="_blank" rel="noopener noreferrer">
              Open the release page
            </a>
          </>
        )}
      </p>
      <p>
        <button class="btn" disabled={u?.state === 'checking' || u?.state === 'downloading'} onClick={() => void d.checkForUpdates()}>
          Check for updates
        </button>{' '}
        {u?.state === 'ready' && (
          <button class="btn primary" onClick={() => void d.installUpdate()}>
            Restart to update
          </button>
        )}
      </p>
    </div>
  );
}

export function ImportPage() {
  const app = useApp();
  const now = useNow(5000);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [drag, setDrag] = useState(false);

  const report = (r: ImportResult) => {
    setBusy(false);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Import failed.' });
    setMsg({ kind: 'ok', text: r.added ? 'Imported.' : 'This save was already imported (same save time).' });
    if (r.added) location.hash = '#/';
  };
  const run = async (p: Promise<ImportResult>) => {
    setBusy(true);
    setMsg(null);
    report(await p);
  };

  return (
    <section class="import">
      <h1>Import a save</h1>
      <p class="notice">
        The <b>save string</b> (copied at character select) has no running action. The <b>.sav file</b> does, which the
        current-action forecast needs.
      </p>
      {msg && <p class={`notice ${msg.kind}`}>{msg.text}</p>}

      <div class="card">
        <h2>Paste save string</h2>
        <textarea
          rows={4}
          placeholder="Paste the save string here"
          value={text}
          onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        />
        <button class="btn primary" disabled={busy || !text.trim()} onClick={() => run(app.actions.importSave(text, 'paste'))}>
          Import
        </button>
      </div>

      <div class="card">
        <h2>Drop or choose a .sav file</h2>
        <label
          class={`drop${drag ? ' over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            const f = e.dataTransfer?.files?.[0];
            if (f) void run(app.actions.importFile(f));
          }}
        >
          Drop a .sav file here, or click to choose
          <input
            type="file"
            accept=".sav"
            hidden
            onChange={(e) => {
              const input = e.target as HTMLInputElement;
              const f = input.files?.[0];
              input.value = '';
              if (f) void run(app.actions.importFile(f));
            }}
          />
        </label>
      </div>

      {app.desktop ? (
        <DesktopCard desktop={app.desktop} now={now} />
      ) : (
        <div class="card">
          <h2>Automatic imports</h2>
          <p>
            Want automatic imports? The desktop app reads your save folder every second and re-imports on its own:{' '}
            <a href={`${REPO_URL}/releases/latest`} target="_blank" rel="noopener noreferrer">
              Download for Windows
            </a>
          </p>
          <p class="muted">
            It is a portable .exe and unsigned, so Windows SmartScreen asks once ("More info" then "Run anyway").
          </p>
        </div>
      )}
    </section>
  );
}
