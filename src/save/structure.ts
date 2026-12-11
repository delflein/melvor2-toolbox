import { BinaryReader, SaveFormatError, dotnetBinaryDateToMs } from './binary.ts';

/**
 * Known save format versions. Index = enum value.
 * The parser is written against Alpha0_11_8; older/newer versions are flagged, not rejected.
 */
export const SAVE_VERSIONS = [
  'Initial', 'Alpha0_4_4', 'Alpha0_4_5', 'Alpha0_4_6', 'Alpha0_5_0', 'Alpha0_5_1', 'Alpha0_5_3',
  'Alpha0_6_0', 'Alpha0_6_0_1', 'Localization', 'Alpha0_7_0', 'Alpha0_7_4', 'Alpha0_7_5', 'Alpha0_8_0',
  'Alpha0_8_2', 'Alpha0_8_3', 'Alpha0_9_0', 'Alpha0_9_1', 'Alpha0_9_2', 'Alpha0_9_4', 'Alpha0_9_5',
  'Alpha0_10_0', 'Alpha0_10_3', 'Alpha0_10_4', 'Alpha0_11_0', 'Alpha0_11_1', 'Alpha0_11_1_1', 'Alpha0_11_3',
  'Alpha0_11_4', 'Alpha0_11_5', 'Alpha0_11_5_4', 'Alpha0_11_5_5', 'Alpha0_11_7', 'Alpha0_11_8',
] as const;

export const SUPPORTED_SAVE_VERSION = 33; // Alpha0_11_8

export interface SaveHeader {
  version: number;
  versionName: string;
  uuid: string;
  characterName: string;
  gamemode: string;
  /** Unix ms of the save. */
  timestamp: number;
  activeEntityName: string;
  activeEntityIcon: string;
  activeActionName: string;
  activeActionIcon: string;
  totalLevel: number;
  gp: number;
  slayerCoins: number;
  isDemo: boolean;
}

export interface RawEntity {
  id: string;
  /** Component id -> the component's region bytes, decoded lazily by component readers. */
  components: Map<string, Uint8Array>;
  /** Entity-specific bytes written after the component list (e.g. a FirstTime flag). */
  trailing: Uint8Array;
}

export interface ComponentRef {
  entity: string;
  component: string;
}

export interface SaveStructure {
  header: SaveHeader;
  entities: Map<string, RawEntity>;
  /** Actions running when the game saved (ActiveActionManager). */
  activeActions: ComponentRef[];
}

function readHeader(r: BinaryReader): SaveHeader {
  const version = r.i32();
  if (version < 24) {
    // Pre-0.11 headers differ (no IsDemo, older layouts). Not worth supporting.
    throw new SaveFormatError(`Save version ${version} (${SAVE_VERSIONS[version] ?? '?'}) is too old`);
  }
  return {
    version,
    versionName: SAVE_VERSIONS[version] ?? `Unknown(${version})`,
    uuid: r.guid(),
    characterName: r.string(),
    gamemode: r.string(),
    timestamp: dotnetBinaryDateToMs(r.i64Big()),
    activeEntityName: r.string(),
    activeEntityIcon: r.string(),
    activeActionName: r.string(),
    activeActionIcon: r.string(),
    totalLevel: r.i32(),
    gp: r.i64(),
    slayerCoins: r.i64(),
    isDemo: r.bool(),
  };
}

function readEntity(id: string, r: BinaryReader): RawEntity {
  const components = new Map<string, Uint8Array>();
  const count = r.i32();
  for (let i = 0; i < count; i++) {
    const componentId = r.string();
    const region = r.region();
    components.set(componentId, region.raw(region.remaining));
  }
  return { id, components, trailing: r.raw(r.remaining) };
}

/**
 * Parses the decompressed save into its entity/component tree (Game.WriteTo).
 * Component payloads stay as bytes; see components.ts for typed readers.
 */
export function parseSaveStructure(bytes: Uint8Array): SaveStructure {
  const r = new BinaryReader(bytes);
  const header = readHeader(r);
  const entities = new Map<string, RawEntity>();
  const entityCount = r.i32();
  for (let i = 0; i < entityCount; i++) {
    const id = r.string();
    entities.set(id, readEntity(id, r.region()));
  }
  const activeActions = r.list((x) => ({ entity: x.string(), component: x.string() }));
  // Remaining: RNG state, EventLog, PassiveActionManager, OnboardingSkipped — not needed.
  return { header, entities, activeActions };
}
