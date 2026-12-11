# Melvor 2 Toolbox

A planning companion for **Melvor Idle 2**, running entirely in the browser. Build it yourself (see Development) or
host it on your own GitHub Pages.

Import your save (paste the save string from character select, drop the `.sav`, or watch the save folder in
Chrome/Edge) and get:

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
