import { useState } from 'preact/hooks';
import { useApp, type ImportResult } from '../state/app.tsx';
import { JUNCTION_COMMAND, JUNCTION_PICK_HINT, SAVE_FOLDER_HINT } from '../state/watch.ts';
import { timeAgo, useNow } from '../state/time.ts';

export function ImportPage() {
  const app = useApp();
  const { watch } = app;
  const now = useNow(5000);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [drag, setDrag] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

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

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  const copyButton = (text: string) => (
    <button class="btn small" onClick={() => copy(text)}>
      {copied === text ? 'Copied' : 'Copy'}
    </button>
  );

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

      <div class="card">
        <h2>Watch save folder</h2>
        {!watch.supported ? (
          <p class="muted">Needs Chrome or Edge. In this browser use drag &amp; drop above.</p>
        ) : (
          <>
            <p>
              Pick the game's save folder; the newest <code>save_*.sav</code> is re-imported whenever it changes (checked
              every 5 s while this tab is open).
            </p>
            <p>
              The saves live in <code>{SAVE_FOLDER_HINT}</code>, but Chrome refuses any folder under AppData ("contains
              system files"). One-time setup: run this in PowerShell to create a folder link in your user folder (no admin
              needed; it only points at the game's folder and can be deleted any time):
            </p>
            <p class="path">
              <code>{JUNCTION_COMMAND}</code>
              {copyButton(JUNCTION_COMMAND)}
            </p>
            <p class="path">
              Then choose <code>{JUNCTION_PICK_HINT}</code>
              {copyButton(JUNCTION_PICK_HINT)}
            </p>
            {watch.status === 'off' && (
              <button class="btn primary" onClick={() => app.actions.startWatch()}>
                Choose folder
              </button>
            )}
            {watch.status === 'needs-permission' && (
              <p>
                Folder <b>{watch.folderName}</b> remembered.{' '}
                <button class="btn primary" onClick={() => app.actions.resumeWatch()}>
                  Resume watching
                </button>{' '}
                <button class="btn" onClick={() => app.actions.stopWatch()}>
                  Forget
                </button>
              </p>
            )}
            {watch.status === 'watching' && (
              <p>
                Watching <b>{watch.folderName}</b>
                {watch.lastFile && <> — last import: {watch.lastFile}</>}
                {watch.lastCheck && <> (checked {timeAgo(watch.lastCheck, now)})</>}{' '}
                <button class="btn" onClick={() => app.actions.stopWatch()}>
                  Stop
                </button>
              </p>
            )}
            {watch.error && <p class="notice error">{watch.error}</p>}
          </>
        )}
      </div>
    </section>
  );
}
