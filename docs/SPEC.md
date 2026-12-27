# Melvor 2 Toolbox — Product Spec

Status: screens designed through user interviews (2026-12-10). Tools and Combat not yet designed.

## Principles

1. **Planning tool, not a hand-holder.** Show facts and comparisons; never "do this next". No Sell/Hold verdicts.
2. **One thing at a time.** The player runs one action at a time. No walls of alerts — warnings only where they concern the current action.
3. **Clean over complete.** Every element must earn its place; details live behind a click.
4. **Expected values.** Randomness (doubling, step skips, preservation) is shown as expected values and labelled as such.

## Platform

- Static SPA on GitHub Pages, no backend. Save data never leaves the browser.
- Desktop / second-monitor first; phone only needs to be usable.
- Navigation: **left sidebar like the game** — Dashboard, Bank, skill list (with levels), Tools.

### Save import
- Paste the in-game save string ("Copy save string to clipboard": Base64 of the `.sav`).
- **Desktop app** (Electron, Windows portable exe): watches the game's save folder itself (fs.watch plus a 1 s mtime
  poll) and re-imports automatically as a background import (replaces the newest snapshot within 1 h, no navigation).
  The folder can be changed or reset on the import page. The browser has no folder watch (Chrome blocks `%APPDATA%`);
  its import page links to the desktop app instead.
- Save history kept in the browser (needed for "progress since previous import").
- **Note:** the save string can only be copied at character select, where no action is running, so it carries no
  current action. The dashboard's current-action forecast needs the live `.sav` (desktop app or drag & drop).
  Drag & drop of the `.sav` file is therefore kept as a fallback import.

### Friends
- Multiple profiles in one browser, switchable.
- Share a read-only snapshot link (derived summary encoded in the URL; full save is too large).
- Compare with a friend: side-by-side with an imported friend profile.

## Dashboard

1. **Current-action forecast** (from the action running in the save; expected values):
   - When inputs run out (duration + clock time); limiting input and remaining stock of each input.
   - Expected result by then: XP, level-ups, items produced, inputs consumed.
   - If the save is stale: "this action likely stopped ~31h ago".
2. **Skill grid**: tile per skill — level + progress bar, mastery progress. Click → skill page.
3. **Suggested goals**: max 3, dismissible (stay hidden; next moves up). Options, not orders.
   - Kinds: near Mastery Guild ranks; upgrades obtainable now.
   - **"Obtainable now"** = buyable with current gold, craftable from current bank, or lootable via an unlocked thieving target, or via combat in an unlocked area where the target is at or slightly above the player's best combat level for the best combat style.
4. **Progress since previous import**: XP, levels, gold, items gained.

## Skill page

Header: level + progress, mastery %. Tabs: **XP · Gold · Mastery · Improve**. Always opens on XP.

### XP and Gold tabs
- Rows: unlocked actions + next 2–3 locked (dimmed, level requirement shown).
- **Bank filter** ("only what my bank can make"):
  - OFF: effective XP/hr (Gold: net gold/hr) and crafts/hr. Unmakeable rows show "—" for runs-for.
  - ON: **runs for**, XP/hr (or gold/hr), **total XP** (or total gold if all output sold) until the bank runs out.
- No time-per-craft column (the user would have to do maths with it).
- Gold: gathering is "free" → gold/hr = sell value of output. Crafts: output sell value − input sell value.
- Row click → **breakdown + bank totals**: base steps × step time → step-skip chance → each modifier → effective time; inputs/hr, outputs/hr; total crafts/XP/gold the bank allows; which input runs out first.

- **Search box** (interview 2026-12-11): matches recipe/action name, any input or any output (case-insensitive,
  substring). While a query is active the "unlocked + next 3 locked" limit is lifted: every matching row of the skill
  shows, locked ones dimmed with their level. Clearing the box restores the normal rows.

### Hunting (interview 2026-12-22)
- An animal can be hunted with several traps, or trapless once unlocked. Rows are **not** tied to what is selected in the
  game: each animal is computed with the **best usable method** (XP tab by XP, Gold tab by gold). Usable = trapless
  unlocked, or a trap that is owned, craftable or buyable. With the bank filter: only trapless or owned traps.
- Extra columns: **Method** and **Journal** level. An animal without any usable trap shows as locked with what it needs.
- Bait is left out of the rows (2-4 % XP); the detail says what it adds and costs.
- Detail: table of **all methods** (XP/h, gold/h, catches/h, traps per catch, stock, requirement; not yet usable ones dimmed),
  the rates at **journal level 25** and how long it takes to get there.
- The dashboard forecast of a running hunt uses the method selected in the save.
- Single items ("where do I get it, how fast") belong to the item page, which shows the hunting rate and its method.

### Beastcrafting: hunting time (interview 2026-12-22)
- Switch **Include hunting time** with a number of crafts (default 100): XP/h and gold/h over hunting + tanning + crafting.
  Only Beastcrafting XP counts; hunting XP is listed in the detail. Excludes the bank filter and the other way round.
- The bank is used first, the rest is hunted with the best usable method. Materials of one animal are hunted together.
  Missing materials no animal gives (bars, gems) are listed but not timed. Recipes whose animal is still locked sort last.
- Detail (always): each material with needed / from bank / missing, the animal it comes from and the time.

### Mastery tab (Mastery Guild)
Mechanics: per-skill pool of guild points from tasks ("Complete N crafts" of a category, "Skip N crafting steps", "Unlock X"); tier chains Novice→Expert worth 1/2/3/5/8/12 pts; points reach ranks granting skill bonuses.
- Header: **next rank + its bonus + cheapest path**: how long to stay on which action (tasks sharing an action finish together), ~total time; random item drops are simulated: the average is shown, the 10-90 % range is in the tooltip. One line per action, only the first one open; tiers of one task share a row (next tier, then the later targets).
- List: **next tier per chain**; expand chain to see later tiers and their points.
- Sort by: fastest to finish · points per hour · closest to done. Bank-only toggle (may yield no feasible tasks — then still show the most effective ones if resources were available).
- Each task names its best craft; the craft detail lists **every task that craft advances**.
- Non-craft tasks ("Unlock Andy") in a separate section, no ETA.

### Improve tab
- **Bonus breakdown**: where speed/XP/doubling/preservation come from (tools, gear, mastery, astrology, pets, shop…).
  - Missing bonuses (interview 2026-12-11): inside an expanded stat, below the player's own sources, the bonuses the
    player doesn't have yet are listed greyed with **just the requirement** ("Smithing level 70", "250k gp",
    "61 guild points"): unreached Mastery Guild ranks, toolbelt items and potions not equipped, shop upgrades not
    bought (or not maxed), pets not found, astrology nodes not unlocked, agility obstacles not built.
  - Several items for the same toolbelt slot: one greyed line for the slot with its best missing item; expanding it
    lists every item for that slot (breakdown of the breakdown).
  - Next to each stat total a small "max possible" (total if every missing source listed were added; per slot only
    the best item counts).
- **Upgrade impact**: only upgrades obtainable now (dashboard rule), each with % gain on rates and cost.
- **Gear check**: equipped vs. better gear owned **or obtainable now**, with gain per swap.

### Thieving: Loot tab (interview 2026-12-11)
Thieving keeps XP · Gold · Mastery · Improve for quick comparison and adds a **Loot** tab (thieving only).
- **Overview table**, one row per target (locked ones dimmed with their level):
  - success %, plus best reachable % now and best ever;
  - stages;
  - death chance per hour;
  - XP/h and gold/h.
- Clicking a row opens the detail below the table.
- **Drop table** per target: every drop (currency, common, rare, completion) with
  - expected per hour,
  - chance per successful steal,
  - time to first drop (expected, and the 90 % "unlucky" time).

  Numbers use the player's current stealth, stages, stun time and fortune.
- **Survival**:
  - The player's max HP comes from a small player-stat engine: Hitpoints level × 10, then % and flat modifiers. This engine is the seed of the later Combat pages.
  - Uses the food selected for thieving and its bank count, with auto-eat threshold and healing.
  - Shows "safe for ~X h until food runs out", then the death chance per hour after that.
  - States what a death costs: a random toolbelt slot loses 10 % of its stack (or the item), and thieving stops.
- **Stealth**:
  - Many targets never reach 100 %, so show current %, **best now** (sources whose requirements are already met) and **best ever** (every source in the game).
  - Below that, the missing stealth sources with their requirement, as on the Improve tab.
- **Access** (chests): Lockpick or key.
  - Without the key, show lockpicks per hour and how long the stock lasts.
  - Point out the key, which is never used up and gives +500 stealth and +50 fortune on that chest.
- **Heist bonuses** (heists) and **distractions** (buy once, own forever; may need other skills): what each does, its requirement, and whether the player has it.
- **Gear swaps** (interview 2026-12-11): owned toolbelt items (bank, not equipped) that fit an unlocked slot, each swapped in on its own against the current setup.
  - Listed when it improves at least one of: success, death chance, rare / completion drops per hour, gold/h, XP/h, time to finish an open mastery task on this target.
  - Shows those numbers now and with the swap, losses included (e.g. stealth traded for rare loot on a target that stays at 100 %). Rare-drop gains first. Hidden when there is none.
- **Luck panel** (not on the first view; opened per target): drop counts from the save's loot history.
  - For each drop, the actual count against the expected distribution for the player's number of successful steals.
  - A bell curve with the player's position marked as a percentile.

## Bank

Answers: what can I sell safely · is it worth processing first · what is it all worth. **Facts only, no verdicts.**
- Organised **like the in-game bank tabs**.
- Header: total sell value (gold + items), change since previous import, value per tab, top 5 holdings.
- Item detail:
  - Sell value (per item, per stack).
  - **Where it's used** with quantities: unlocked recipes, recipes a few levels away, obtainable upgrades (= "needed" definition).
  - **How to get more**: sources and rate/hr where known.
  - **Processing options**: any depth, value of each product and **extra gold per hour of processing time**.

## Search (interview 2026-12-11)
- **Global search** in the top bar, always visible; `Ctrl+K` focuses it. Results drop down while typing, keyboard
  navigable (↑/↓/Enter/Esc).
- Finds **items** (any game item, owned or not → item page) and **recipes/actions** (crafts, trees, rocks, fish,
  thieving targets… → that skill's page with the row selected and its detail open).
- Owned items / unlocked actions rank above others at equal match quality; each result shows icon, name and a
  muted hint (skill + level for actions, owned quantity for items).

## Item page (`#/item/<id>`)
- Reached from search, the Bank and any item link. The Bank keeps its side panel and links to the full page.
- Header: icon, name, sell value, owned quantity.
- **Paths, both directions, as expandable trees** (open only the branches you care about):
  - **Becomes** (downstream): each recipe using the item → its product, recursively. Per step: skill, level,
    other inputs, product value, extra gold/h of processing; locked steps dimmed with the level needed.
  - **Made from** (upstream): each recipe producing the item → its inputs, recursively down to raw materials;
    alternative recipes are sibling branches. Per step: skill, level, quantity needed per 1 of the item, owned stock;
    raw materials show where to gather them (rate/h).
  - Locked recipes included, dimmed. Cycles cut; depth bounded.
- Below: the existing item facts — where it's used, how to get more, sell value per stack.

## Tools (later — not yet designed)
Candidates: crafting-chain / item goal planner, level goal planner. Interview before building.

## Combat (last)
Many combat sims exist. Only the light "can I loot this" heuristic above is needed early.

## Build order
1. Groundwork: game-data extraction script, save parser validated against a real save.
2. Shell: import, profiles, sidebar, skill grid; base rates without modifiers.
3. Personal modifiers → effective rates; validate against in-game numbers.
4. Skill page tabs (XP, Gold, Improve), current-action forecast.
5. Mastery tab, Bank, suggested goals, progress since import.
6. Friends features (snapshot link, compare).
7. Tools (after interview). Combat last.
