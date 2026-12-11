# Architecture

Read `docs/SPEC.md` (what to build) first. Maintainer notes on the save format and game rules live in
`docs/internal/` (kept local, not published).

## Stack
- Vite + Preact + TypeScript (strict). No backend. Static build deployed to GitHub Pages (`base: './'`, hash routing).
- Tests: vitest. Node 26 runs `.ts` tools directly (type stripping): imports use explicit `.ts` extensions,
  no enums / parameter properties / namespaces (`erasableSyntaxOnly`).
- Shell note: Node is at `C:/Program Files/nodejs`; in Git Bash run `export PATH="/c/Program Files/nodejs:$PATH"` first.

## Layout and ownership
```
tools/                 Node scripts run by the developer (extract-gamedata, build-data, extract-icons, dump-save)
gamedata/raw/          Raw extracted game files (git-ignored). Regenerate: npm run extract-gamedata
public/data/           Generated compact game data shipped with the app (committed)
public/icons/          Generated item/skill icons (committed)
src/save/              Save decoding: binary reader, structure, component readers, PlayerState builder
src/data/              GameData types + loader for public/data
src/engine/            Pure logic, no DOM: modifiers, rates per skill, forecast, mastery planning, goals, bank analysis
src/ui/                Preact app: shell, router, pages, components, styles
desktop/               Electron wrapper (own package.json, plain CommonJS, no build step); see "Desktop app"
test/                  vitest; real-save fixtures in saves/ (git-ignored) — tests must skip when absent
```

## Data flow
```
save string / .sav ──decode──> bytes ──parseSaveStructure──> SaveStructure ──buildPlayerState──> PlayerState
public/data/game-data.json ──loadGameData──> GameData
(GameData, PlayerState) ──engine──> view models (rates, forecasts, goals, bank facts) ──> UI
```

## Desktop app
`desktop/` is a separate package so the web `npm ci` and the Pages deploy never install Electron.
- `main.cjs` serves the web build (`desktop/web`, a copy of `dist`) over a privileged `app://toolbox/` protocol
  (stable origin for fetch and IndexedDB, path-traversal guarded in `src/protocol.cjs`). Window: context isolation,
  sandbox, no node integration; external links open in the system browser; single instance.
- `src/saves.cjs` finds every `saves` folder below the game root (4 levels), watches them (fs.watch + 1 s poll,
  300 ms debounce, one read retry) and emits `{ name, path, mtimeMs, bytes }` when (path, mtime, size) changes.
- `src/update.cjs` checks GitHub Releases (10 s after start, then every 6 h). The portable exe downloads the new
  `-portable.exe` next to itself as `<exe>.new`; "Restart to update" renames `<exe>` to `<exe>.old`, the new file into
  place, relaunches and quits (`.old` is deleted on the next start). Not portable (dev): reports availability only.
- `preload.cjs` exposes `window.melvorDesktop`; `src/ui/state/desktop.ts` types it, `app.tsx` imports each save with
  `importSave(bytes, 'watch')` and exposes `app.desktop` (null in the browser).
- Tests: `test/desktop-*.test.ts` load the `.cjs` modules. Run `electron . --smoke` in `desktop/` for an end-to-end
  check against the real save folder (temporary user-data dir).
- Release: `.github/workflows/desktop.yml` on a `v*` tag builds the exe and attaches it to the release.

## Contracts
- `src/model/player.ts` — `PlayerState`: normalized player snapshot. Built only by `src/save/player.ts`.
  Engines and UI never touch raw save bytes.
- `src/data/types.ts` — `GameData`: normalized game data. Built only by `tools/build-data.ts`.
- Ids are always the full namespaced string (`MelvorBase:IronBar`). Skills are identified by entity id
  (`MelvorBase:Smithing`).
- Modifier values keep the game's shape (see `ModifierValue` in `src/data/types.ts`) so the engine can apply the
  game's own matching rule (context subset + sum).
- Times in ms, rates per hour, chances as 0..1, money in GP.

## Conventions
- Engines are pure functions of (GameData, PlayerState, options). Expected values, never simulations, unless a
  doc comment says otherwise.
- Every number shown to the user must be traceable: engine results carry a breakdown (sources of each modifier).
- UI follows `docs/SPEC.md` exactly — do not add screens, alerts or "recommended" verdicts not in the spec.
