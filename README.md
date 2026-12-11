# Melvor 2 Toolbox

A planning companion for **Melvor Idle 2**, running in the browser or as a desktop app. Build it yourself (see Development) or
host it on your own GitHub Pages.

Import your save (paste the save string from character select, or drop the `.sav`; the desktop
app imports it for you) and get:

- **Dashboard**: current-action forecast (when inputs run out, expected XP and level-ups), skill grid with mastery
  progress, up to 3 suggested goals, progress since your previous import.
- **Skill pages**: effective XP/h, gold/h and crafts/h for every action using all your bonuses; bank filter
  (runs for, total XP/gold); per-action breakdown; Mastery Guild planner; Improve tab (bonus breakdown, upgrade
  impact, gear check).
- **Bank**: value per tab, change since last import, where each item is used, how to get more, processing chains
  with extra gold per hour.
- **Search** (Ctrl+K) for items and actions; item pages with "becomes" / "made from" trees.
- **Friends**: multiple profiles, share a snapshot link, compare side by side.

Your save never leaves your browser: there is no backend; data is stored in IndexedDB.

## Desktop app

A Windows desktop app wraps the full toolbox in a window. It reads the game's save folder
(`%APPDATA%\Games By Malcs\Melvor Idle 2`) itself, checks it every second, re-imports whenever the game saves, and
works offline. It is a portable `.exe` (no installer) and unsigned, so Windows SmartScreen asks once ("More info",
then "Run anyway"). It updates itself from new releases.

Download the latest build from the [Releases page](https://github.com/delflein/melvor2-toolbox/releases/latest).
To build it yourself: `npm ci`, `npm --prefix desktop ci`, then `npm run desktop:dev` (run) or
`npm run desktop:dist` (portable exe in `desktop/dist/`). Pushing a `v*` tag builds and publishes it through
GitHub Actions.

## Development

```sh
npm ci
npm run dev        # dev server
npm test           # vitest (save-based tests skip without fixtures in saves/)
npm run build
```

Game data (`public/data/game-data.json`) and icons (`public/icons/`) are extracted from a local game install with
`npm run extract-gamedata`, `npm run build-data` and `npm run extract-icons`. See `docs/` for the spec, architecture
and save-format research.

Fan-made and free. Not affiliated with or endorsed by Jagex Ltd. or Games by Malcs PTY LTD; Melvor Idle, game content and graphics belong to their respective owners.
