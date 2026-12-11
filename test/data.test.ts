import { describe, it, expect, beforeAll } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadGameDataFromFile, buildIndex, allRecipeRows } from "../src/data/load.ts";
import type { GameData, ArtisanRecipe, WoodcuttingRecipe } from "../src/data/types.ts";
import type { GameIndex } from "../src/data/load.ts";

const RAW = resolve(import.meta.dirname, "../gamedata/raw/MelvorBase.json");
const OUT = resolve(import.meta.dirname, "../public/data/game-data.json");
const have = existsSync(RAW) && existsSync(OUT);

describe.skipIf(!have)("game data", () => {
  if (!have) return; // skipped suites are still collected; don't load fixtures
  let data: GameData;
  let ix: GameIndex;
  beforeAll(async () => {
    data = await loadGameDataFromFile(OUT);
    ix = buildIndex(data);
  });

  /** Collect every value under a given key name, anywhere in the dataset. */
  function collect(root: unknown, keys: Set<string>): string[] {
    const out: string[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (keys.has(k)) {
            if (typeof x === "string") out.push(x);
            else if (Array.isArray(x)) for (const e of x) if (typeof e === "string") out.push(e);
          }
          walk(x);
        }
      }
    };
    walk(root);
    return out;
  }

  it("has meta and non-trivial tables", () => {
    expect(data.meta.gameVersion).toMatch(/^\d/);
    expect(data.items.length).toBeGreaterThan(1500);
    expect(data.recipes.artisan.length).toBeGreaterThan(500);
    expect(data.mastery.tasks.length).toBeGreaterThan(3000);
    expect(data.shop.purchases.length).toBeGreaterThan(400);
  });

  it("all ids are namespaced and unique per table", () => {
    for (const t of [data.items, data.recipes.artisan, data.mastery.tasks, data.shop.purchases, data.pets]) {
      const seen = new Set<string>();
      for (const r of t) {
        expect(r.id).toMatch(/^\w+:/);
        expect(seen.has(r.id)).toBe(false);
        seen.add(r.id);
      }
    }
  });

  it("every referenced item exists", () => {
    const refs = collect(data, new Set(["item", "junkItem", "upgradedItem", "rootItems", "barItem", "stoneItem", "essenceItem", "storageItems"]));
    const missing = [...new Set(refs.filter((i) => !ix.items.has(i)))];
    expect(missing).toEqual([]);
  });

  it("every item ingredient/product of artisan recipes exists, and ingredients are non-empty", () => {
    for (const r of data.recipes.artisan) {
      for (const p of r.products) expect(ix.items.has(p.item), `${r.id} product ${p.item}`).toBe(true);
      for (const i of r.ingredients?.items ?? []) expect(ix.items.has(i.item), `${r.id} ingredient ${i.item}`).toBe(true);
    }
  });

  it("every toolbelt item fits an existing slot type, every slot's type exists", () => {
    const types = new Set(data.toolbelt.slotTypes.map((s) => s.id));
    let n = 0;
    for (const it of data.items) {
      const tb = it.capabilities?.toolbelt;
      if (!tb) continue;
      n++;
      expect(types.has(tb.fitsInSlot), `${it.id} -> ${tb.fitsInSlot}`).toBe(true);
    }
    expect(n).toBeGreaterThan(300);
    for (const s of data.toolbelt.slots) expect(types.has(s.fitsType), s.id).toBe(true);
  });

  it("skill toolbelt slots, categories and recipes resolve", () => {
    const slots = new Set(data.toolbelt.slots.map((s) => s.id));
    const cats = new Set([
      ...data.recipes.categories.map((c) => c.id),
      ...data.recipes.woodcuttingCategories.map((c) => c.id),
      ...data.recipes.miningCategories.map((c) => c.id),
      ...data.recipes.fishingLocations.map((c) => c.id),
      ...data.recipes.thievingLocations.map((c) => c.id),
      ...data.recipes.agility.locations.map((c) => c.id),
      ...data.recipes.hunting.locations.map((c) => c.id),
      ...data.recipes.farming.categories.map((c) => c.id),
      ...data.recipes.ranching.categories.map((c) => c.id),
    ]);
    for (const s of data.skills) {
      for (const sl of s.toolbeltSlots) expect(slots.has(sl), `${s.id} slot ${sl}`).toBe(true);
      for (const c of s.categories) expect(cats.has(c.id), `${s.id} category ${c.id}`).toBe(true);
      for (const r of s.recipeIds) {
        expect(ix.recipe(s.id, r), `${s.id} recipe ${r}`).toBeTruthy();
        expect(ix.recipe(s.id, r)!.skill, `${s.id} recipe ${r} skill`).toBe(s.id);
      }
    }
    expect(ix.skills.get("MelvorBase:Smithing")?.recipeIds.length).toBeGreaterThan(100);
  });

  it("recipe categories/subcategories exist", () => {
    const cats = new Set(data.recipes.categories.map((c) => c.id));
    const subs = new Set(data.recipes.subcategories.map((c) => c.id));
    for (const r of [...data.recipes.artisan, ...data.recipes.cooking, ...data.recipes.herblore, ...data.recipes.firemaking]) {
      if (r.category) expect(cats.has(r.category), `${r.id} cat ${r.category}`).toBe(true);
      if (r.subcategory) expect(subs.has(r.subcategory), `${r.id} sub ${r.subcategory}`).toBe(true);
    }
  });

  it("mastery tasks reference existing skills, tiers, recipes and linked tasks", () => {
    const tiers = new Set(data.mastery.categories.map((c) => c.id));
    expect(tiers.size).toBe(6);
    for (const t of data.mastery.tasks) {
      expect(ix.skills.has(t.skill), `${t.id} skill`).toBe(true);
      if (!t.inactive) expect(ix.skills.get(t.skill)!.masteryTaskIds).toContain(t.id);
      expect(tiers.has(t.category), `${t.id} tier`).toBe(true);
      if (t.linkedTask) expect(ix.masteryTasks.has(t.linkedTask), `${t.id} linked`).toBe(true);
      const g = t.goal;
      if (g?.recipe) expect(ix.recipe(t.skill, g.recipe), `${t.id} recipe ${g.recipe}`).toBeTruthy();
    }
    for (const r of data.mastery.ranks) expect(ix.skills.has(r.skill), r.id).toBe(true);
    for (const b of data.mastery.bonuses) expect(ix.skills.has(b.skill), b.id).toBe(true);
    const smith = ix.skills.get("MelvorBase:Smithing")!;
    expect(smith.order.masteryGuildRanks?.length).toBe(7);
    expect(smith.masteryTaskIds.length).toBeGreaterThan(50);
  });

  it("shop purchases have valid costs/provides", () => {
    const sub = new Set(data.shop.subcategories.map((s) => s.id));
    const cur = new Set(data.currencies.map((c) => c.id));
    for (const p of data.shop.purchases) {
      expect(sub.has(p.subcategory), `${p.id} sub`).toBe(true);
      for (const c of p.costs?.currencies ?? []) expect(cur.has(c.currency), `${p.id} ${c.currency}`).toBe(true);
    }
  });

  it("every modifier has a stat, numeric value and context", () => {
    let n = 0;
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        if ("stat" in o && "value" in o && "context" in o) {
          n++;
          expect(typeof o.value).toBe("number");
          const s = o.stat as Record<string, unknown>;
          expect(typeof (s.group ?? s.type)).toBe("string");
        }
        Object.values(o).forEach(walk);
      }
    };
    walk(data);
    expect(n).toBeGreaterThan(2000);
  });

  it("recipe ids are unique within a skill; colliding ids resolve per skill", () => {
    for (const [skill, m] of ix.recipesBySkill) {
      const rows = allRecipeRows(data.recipes).filter((r) => r.skill === skill);
      expect(m.size, `${skill} has duplicate recipe ids`).toBe(new Set(rows.map((r) => r.id)).size);
      expect(rows.length, `${skill} has duplicate recipe ids`).toBe(m.size);
    }
    const oak = "MelvorBase:OakTree";
    const wc = ix.recipe("MelvorBase:Woodcutting", oak) as WoodcuttingRecipe;
    expect(wc).toBe(data.recipes.woodcutting.find((r) => r.id === oak));
    expect(wc.baseMaxHealth).toBeGreaterThan(0);
    expect(ix.recipe("MelvorBase:Farming", oak)).toBe(data.recipes.farming.recipes.find((r) => r.id === oak));
    expect(ix.recipe("MelvorBase:Farming", oak)).not.toBe(wc);
    expect(ix.recipe("MelvorBase:Mining", "MelvorBase:Ruby")?.skill).toBe("MelvorBase:Mining");
    expect(ix.recipe("MelvorBase:Crafting", "MelvorBase:Ruby")?.skill).toBe("MelvorBase:Crafting");
  });

  it("condition and scaling are normalized like requirements", () => {
    const s = JSON.stringify(data);
    expect(s).not.toMatch(/"(?:condition|scaling)":{[^}]*"(?:Type|Data|Entity|Component)":/);
    expect(s).toMatch(/"condition":{"type":"/);
    expect(s).toMatch(/"scaling":{"type":"/);
  });

  it("spot check: Smithing StonePlatebody", () => {
    const r = ix.recipe("MelvorBase:Smithing", "MelvorBase:StonePlatebody") as ArtisanRecipe;
    expect(r.skill).toBe("MelvorBase:Smithing");
    expect(r.steps).toBe(5);
    expect(r.baseInterval).toBe(2000);
    expect(r.baseExperience).toBe(17);
  });

  it("spot check: HobforgeGloves", () => {
    const it = ix.items.get("MelvorBase:HobforgeGloves")!;
    const tb = it.capabilities!.toolbelt!;
    expect(tb.fitsInSlot).toBe("MelvorBase:SmithingGloves");
    expect(tb.bonuses).toHaveLength(3);
    const dbl = tb.bonuses!.find((b) => b.stat.name === "DoublingChance")!;
    expect(dbl.stat.type).toBe("MelvorBase:ArtisanAction");
    expect(dbl.value).toBe(0.01);
    expect(dbl.component).toBe("MelvorBase:Smithing/Action");
  });

  it("global modifiers keep their group", () => {
    const fire = data.recipes.bonfires[0]!;
    expect(fire.bonuses![0]!.stat.group).toBe("GlobalPercentXpGained");
  });
});
