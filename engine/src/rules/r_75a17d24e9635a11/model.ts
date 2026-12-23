import { z } from "zod";

export const COLORS = ["Crimson", "Navy", "Olive", "Khaki", "Ivory", "Charcoal"] as const;
export type Color = (typeof COLORS)[number];

export const DIRECTIONS = ["N", "S", "E", "W"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const RESOURCE_TYPES = ["stone", "gold", "grain", "wool"] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const TERRAIN_TYPES = ["Quarry", "Mine", "Field", "Pasture"] as const;
export type TerrainType = (typeof TERRAIN_TYPES)[number];

export const PARAM_NAMES = ["$SELF", "$ALLY", "$ENEMY", "$DECOY"] as const;
export type ParamName = (typeof PARAM_NAMES)[number];

export const GRID_SIZE = 6;
export const MAX_DAYS = 30;
export const MAX_REGIMENTS = 4;
export const MAX_SURVIVORS_TO_ADVANCE = 2;
export const BASE_HARVEST_YIELD = 8;
export const INVENTORY_CAPACITY_PER_SOLDIER = 50;
export const WALL_MAX_HP = 50;
export const WALL_ACTIVE_HP = 25;
export const WALL_STONE_PER_HP = 2;
export const WALL_MASS_MULTIPLIER = 2.4;
export const RECRUIT_GOLD_COST = 20;
export const RECRUIT_MAX_PER_TURN = 10;
export const SPLIT_GOLD_COST = 0;
export const UNIFORM_WOOL_PER_COMPONENT = 5;
export const DRAFT_PROTOCOL_GOLD = 80;
export const DRAFT_PROTOCOL_WOOL = 40;
export const PATCH_PROTOCOL_GOLD = 40;
export const PATCH_PROTOCOL_WOOL = 20;
export const MAX_PROTOCOL_OPS_PER_TIER = 8;
export const MAX_LOADOUT_OPS_PER_TIER = 16;
export const COMBAT_SAFETY_MAX_ROUNDS = 50;
export const CAPITAL_CAPTURE_BONUS = 10;
export const LETHALITY_K = 0.30;
export const STARVATION_DESERTION_RATE = 0.15;
export const MAX_TELEGRAPHS_PER_TURN = 3;

export const TERRAIN_TO_RESOURCE: Record<TerrainType, ResourceType> = {
  Quarry: "stone",
  Mine: "gold",
  Field: "grain",
  Pasture: "wool",
};

export interface Coord {
  x: number;
  y: number;
}

export interface Uniform {
  coat: Color;
  trim: Color;
}

export interface PartialUniform {
  coat?: Color | null;
  trim?: Color | null;
}

export interface Inventory {
  stone: number;
  gold: number;
  grain: number;
  wool: number;
}

export interface ProtocolTiers {
  retreat?: string | null;
  stand_down?: string | null;
  focus?: string | null;
  attack?: string | null;
}

export interface Protocol {
  id: string;
  name: string;
  author: string; // commander id or "system"
  version: number;
  retreat: string;
  stand_down: string;
  focus: string;
  attack: string;
}

export interface Tile {
  x: number;
  y: number;
  terrain: TerrainType;
  supply: number;
  maxSupply: number;
  isCentralDepot: boolean;
  capitalOwner?: string;
  capitalCaptured?: boolean;
}

export interface Wall {
  hp: number;
  active: boolean;
  trimKey: Color;
}

export interface Regiment {
  id: string;
  owner: string;
  x: number;
  y: number;
  soldiers: number;
  strength: number;
  ration: 1 | 2 | 3;
  uniform: Uniform;
  inventory: Inventory;
  protocolIds: string[];
  fixedProtocols?: Record<string, Protocol>;
}

export interface PlayerState {
  id: string;
  name: string;
  color: Color;
  profile: string;
  initialLog?: string;
  alive: boolean;
  eliminatedDay?: number;
  kills: number;
  capitalsCaptured: number;
  params: Record<ParamName, PartialUniform | null>;
  knownProtocolIds: string[];
}

export interface DeliveredTelegraph {
  day: number;
  from: string;
  to: string;
  message: string;
  attachedProtocolId?: string;
}

export interface DeliveredDispatch {
  day: number;
  from: string;
  message: string;
}

export interface CombatRoundLog {
  round: number;
  actions: Array<{
    uniform: string;
    tier: "RETREAT" | "STAND_DOWN" | "FOCUS" | "ATTACK" | "PINNED_RETREAT";
    targetUniform?: string;
    tacticalRoll?: number;
    killsInflicted?: number;
    retreatedTo?: Coord;
  }>;
}

export interface CombatReceipt {
  day: number;
  coord: Coord;
  isFollowUp: boolean;
  participants: Array<{
    uniform: string;
    startSoldiers: number;
    endSoldiers: number;
    killsInflicted: number;
    casualtiesTaken: number;
    retreated: boolean;
    retreatedTo?: Coord;
    strengthStart: number;
    strengthEnd: number;
    lootGained: Inventory;
  }>;
  rounds: CombatRoundLog[];
}

export interface PlayerRanking {
  rank: number;
  playerId: string;
  name: string;
  color: Color;
  alive: boolean;
  score: number;
  kills: number;
  capitalsCaptured: number;
  survivingSoldiers: number;
  carriedResources: number;
  activeRegiments: number;
  advances: boolean;
}

export interface Day1Spawn {
  playerId: string;
  name: string;
  uniform: Uniform;
  coord: Coord;
}

export type RngState = [number, number, number, number];

export interface GameState {
  day: number;
  finished: boolean;
  endedReason?: "survivors" | "day_limit";
  rng: RngState;
  board: Tile[];
  walls: Record<string, Wall>;
  players: Record<string, PlayerState>;
  playerOrder: string[];
  regiments: Record<string, Regiment>;
  nextRegimentSeq: Record<string, number>;
  protocols: Record<string, Protocol>;
  nextProtocolSeq: number;
  pendingTelegraphs: DeliveredTelegraph[];
  pendingDispatches: DeliveredDispatch[];
  deliveredTelegraphs: DeliveredTelegraph[];
  deliveredDispatches: DeliveredDispatch[];
  lastTurnCombatReceipts: CombatReceipt[];
  lastTurnActions: Record<string, string>;
  day1Spawns: Day1Spawn[];
  finalRankings?: PlayerRanking[];
}

// --- Deterministic xoshiro128** PRNG with serializable state ---

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

export function initRngState(seed: number): RngState {
  let s = seed >>> 0;
  const nextSplitMix = (): number => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  const state: RngState = [nextSplitMix(), nextSplitMix(), nextSplitMix(), nextSplitMix()];
  if (state[0] === 0 && state[1] === 0 && state[2] === 0 && state[3] === 0) {
    state[0] = 1;
  }
  return state;
}

export class Rng {
  private s: RngState;

  constructor(state: RngState) {
    this.s = [state[0] >>> 0, state[1] >>> 0, state[2] >>> 0, state[3] >>> 0];
  }

  static fromSeed(seed: number): Rng {
    return new Rng(initRngState(seed));
  }

  snapshot(): RngState {
    return [this.s[0], this.s[1], this.s[2], this.s[3]];
  }

  nextUint32(): number {
    const result = Math.imul(rotl(Math.imul(this.s[1], 5) >>> 0, 7), 9) >>> 0;
    const t = (this.s[1] << 9) >>> 0;
    this.s[2] = (this.s[2] ^ this.s[0]) >>> 0;
    this.s[3] = (this.s[3] ^ this.s[1]) >>> 0;
    this.s[1] = (this.s[1] ^ this.s[2]) >>> 0;
    this.s[0] = (this.s[0] ^ this.s[3]) >>> 0;
    this.s[2] = (this.s[2] ^ t) >>> 0;
    this.s[3] = rotl(this.s[3], 11);
    return result;
  }

  /** Uniform float in [0, 1) */
  next(): number {
    return this.nextUint32() / 0x100000000;
  }

  /** Uniform float in [min, max) */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Uniform integer in [0, maxExclusive - 1] */
  nextInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    return Math.floor(this.next() * maxExclusive);
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error("Cannot pick from empty array");
    return items[this.nextInt(items.length)]!;
  }

  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.nextInt(i + 1);
      const tmp = items[i]!;
      items[i] = items[j]!;
      items[j] = tmp;
    }
    return items;
  }
}

// --- Geometry, Uniform & Inventory Helpers ---

export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE;
}

export function tileIndex(x: number, y: number): number {
  return y * GRID_SIZE + x;
}

export function getTile(state: GameState, x: number, y: number): Tile {
  ensure(inBounds(x, y), `Out-of-bounds tile (${x},${y})`);
  return state.board[tileIndex(x, y)]!;
}

export function coordKey(x: number, y: number): string {
  return `${x},${y}`;
}

export function stepCoord(x: number, y: number, dir: Direction): Coord | null {
  const nx = x + (dir === "E" ? 1 : dir === "W" ? -1 : 0);
  const ny = y + (dir === "S" ? 1 : dir === "N" ? -1 : 0);
  return inBounds(nx, ny) ? { x: nx, y: ny } : null;
}

export function oppositeDir(dir: Direction): Direction {
  if (dir === "N") return "S";
  if (dir === "S") return "N";
  if (dir === "E") return "W";
  return "E";
}

export function directionBetween(from: Coord, to: Coord): Direction {
  if (to.x === from.x && to.y === from.y - 1) return "N";
  if (to.x === from.x && to.y === from.y + 1) return "S";
  if (to.x === from.x + 1 && to.y === from.y) return "E";
  if (to.x === from.x - 1 && to.y === from.y) return "W";
  throw new Error(`Coordinates (${from.x},${from.y}) and (${to.x},${to.y}) are not orthogonally adjacent`);
}

export function wallKey(coord: Coord, dir: Direction): string {
  return `${coord.x},${coord.y}:${dir}`;
}

export function getFacingWall(state: GameState, from: Coord, to: Coord): Wall | undefined {
  return state.walls[wallKey(to, directionBetween(to, from))];
}

/** Strictly one-way vision block: an active wall on `to`'s side facing `from` blocks looking from `from` into `to`. */
export function isVisionBlocked(state: GameState, from: Coord, to: Coord): boolean {
  const w = getFacingWall(state, from, to);
  return w !== undefined && w.active;
}

/** Directional Trim-keyed movement block: an active wall on `to`'s side facing `from` blocks entering `to` unless `moverTrim === wall.trimKey`. */
export function isMoveBlocked(state: GameState, from: Coord, to: Coord, moverTrim: Color): boolean {
  const w = getFacingWall(state, from, to);
  return w !== undefined && w.active && w.trimKey !== moverTrim;
}

export function strMult(strength: number): number {
  return 0.25 + strength / 10;
}

export function formatUniform(u: Uniform): string {
  return `${u.coat}/${u.trim}`;
}

export function parseUniformLiteral(raw: string): Uniform | null {
  const parts = raw.split("/");
  if (parts.length !== 2) return null;
  const coat = COLORS.find(c => c.toLowerCase() === parts[0]!.trim().toLowerCase());
  const trim = COLORS.find(c => c.toLowerCase() === parts[1]!.trim().toLowerCase());
  if (!coat || !trim) return null;
  return { coat, trim };
}

export function uniformsEqual(a: Uniform, b: Uniform): boolean {
  return a.coat === b.coat && a.trim === b.trim;
}

export function uniformDiffCount(a: Uniform, b: Uniform): 0 | 1 | 2 {
  let diff = 0;
  if (a.coat !== b.coat) diff++;
  if (a.trim !== b.trim) diff++;
  return diff as 0 | 1 | 2;
}

export function emptyInventory(): Inventory {
  return { stone: 0, gold: 0, grain: 0, wool: 0 };
}

export function cloneInventory(inv: Inventory): Inventory {
  return { stone: inv.stone, gold: inv.gold, grain: inv.grain, wool: inv.wool };
}

export function totalInventory(inv: Inventory): number {
  return inv.stone + inv.gold + inv.grain + inv.wool;
}

export function maxInventory(soldiers: number): number {
  return soldiers * INVENTORY_CAPACITY_PER_SOLDIER;
}

/**
 * Auto-clamp incoming resources proportionally if adding `incoming` would exceed
 * `maxInventory(soldiers)`. Existing stockpiles are never reduced.
 */
export function addInventoryClamped(current: Inventory, incoming: Inventory, soldiers: number): Inventory {
  const cap = maxInventory(soldiers);
  const used = totalInventory(current);
  const free = Math.max(0, cap - used);
  const incTotal = totalInventory(incoming);
  if (incTotal <= 0 || free <= 0) {
    return emptyInventory();
  }
  const added = emptyInventory();
  if (incTotal <= free) {
    for (const r of RESOURCE_TYPES) {
      current[r] += incoming[r];
      added[r] = incoming[r];
    }
    return added;
  }
  const ratio = free / incTotal;
  for (const r of RESOURCE_TYPES) {
    const gain = Math.floor(incoming[r] * ratio);
    current[r] += gain;
    added[r] = gain;
  }
  return added;
}

export function weightedAverageStrength(
  soldiersA: number,
  strengthA: number,
  soldiersB: number,
  strengthB: number,
): number {
  const total = soldiersA + soldiersB;
  if (total <= 0) return 0;
  return Math.floor((soldiersA * strengthA + soldiersB * strengthB) / total);
}

export function coarseSupplyTier(supply: number, maxSupply: number): "Full" | "High" | "Med" | "Low" | "Empty" {
  if (supply <= 0 || maxSupply <= 0) return "Empty";
  const pct = (supply / maxSupply) * 100;
  if (pct > 75) return "Full";
  if (pct > 50) return "High";
  if (pct > 25) return "Med";
  return "Low";
}

// --- Zod Schemas ---

export const ColorSchema = z.enum(COLORS);
export const DirectionSchema = z.enum(DIRECTIONS);

export const CommanderConfigSchema = z.object({
  id: z.string().min(1).max(32).regex(/^[a-z0-9_-]+$/i, "Commander id must be alphanumeric/slug"),
  name: z.string().min(1).max(64),
  color: ColorSchema,
  profile: z.string().min(1),
  initial_log: z.string().optional(),
});
export type CommanderConfig = z.infer<typeof CommanderConfigSchema>;

export const RosterSchema = z
  .array(CommanderConfigSchema)
  .length(6, "Roster must contain exactly 6 commanders")
  .superRefine((roster, ctx) => {
    const ids = new Set<string>();
    const colors = new Set<Color>();
    for (const [i, c] of roster.entries()) {
      if (ids.has(c.id)) {
        ctx.addIssue({ code: "custom", path: [i, "id"], message: `Duplicate commander id: ${c.id}` });
      }
      ids.add(c.id);
      if (colors.has(c.color)) {
        ctx.addIssue({ code: "custom", path: [i, "color"], message: `Duplicate starting color: ${c.color}` });
      }
      colors.add(c.color);
    }
  });

const PartialUniformSchema = z.object({
  coat: ColorSchema.nullable().optional(),
  trim: ColorSchema.nullable().optional(),
});

const ResourceBundleSchema = z.object({
  stone: z.number().int().min(0).optional(),
  gold: z.number().int().min(0).optional(),
  grain: z.number().int().min(0).optional(),
  wool: z.number().int().min(0).optional(),
});

const ProtocolTiersSchema = z.object({
  retreat: z.string().nullable().optional(),
  stand_down: z.string().nullable().optional(),
  focus: z.string().nullable().optional(),
  attack: z.string().nullable().optional(),
});

const BaseOrderFields = {
  regiment_id: z.string().min(1),
  ration: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  accept_from: z.array(z.string()).optional(),
};

const TransferOrderSchema = z.object({
  regiment_id: z.string().min(1),
  target_regiment_id: z.string().min(1).optional(),
  target_uniform: z.string().min(1).optional(),
  target_coord: z.object({
    x: z.number().int().min(0).max(GRID_SIZE - 1),
    y: z.number().int().min(0).max(GRID_SIZE - 1),
  }).optional(),
  soldiers: z.number().int().min(0).optional(),
  resources: ResourceBundleSchema.optional(),
});
export type TransferOrder = z.infer<typeof TransferOrderSchema>;

export const RegimentOrderSchema = z.discriminatedUnion("action", [
  z.object({ ...BaseOrderFields, action: z.literal("MOBILIZE"), dir: z.union([DirectionSchema, z.literal("stay")]) }),
  z.object({ ...BaseOrderFields, action: z.literal("BUILD_WALL"), edge: DirectionSchema }),
  z.object({
    ...BaseOrderFields,
    action: z.literal("BREACH_WALL"),
    edge: DirectionSchema,
    side: z.enum(["facing", "own"]).optional(),
  }),
  z.object({ ...BaseOrderFields, action: z.literal("RECOVER") }),
  z.object({ ...BaseOrderFields, action: z.literal("RECRUIT"), count: z.number().int().min(1).max(RECRUIT_MAX_PER_TURN) }),
  z.object({ ...BaseOrderFields, action: z.literal("CHANGE_UNIFORM"), coat: ColorSchema, trim: ColorSchema }),
  z.object({ ...BaseOrderFields, action: z.literal("DRAFT_PROTOCOL"), name: z.string().min(1).max(64), tiers: ProtocolTiersSchema }),
  z.object({ ...BaseOrderFields, action: z.literal("PATCH_PROTOCOL"), protocol_id: z.string().min(1), tiers: ProtocolTiersSchema }),
  z.object({
    ...BaseOrderFields,
    action: z.literal("ADOPT_PROTOCOL"),
    protocol_ids: z.array(z.string().min(1)).min(1),
    fixed_versions: z.array(z.object({
      protocol_id: z.string().min(1),
      version: z.number().int().positive(),
    })).optional(),
  }),
  z.object({
    ...BaseOrderFields,
    action: z.literal("SPLIT"),
    soldiers: z.number().int().min(1),
    resources: ResourceBundleSchema.optional(),
  }),
]);
export type RegimentOrder = z.infer<typeof RegimentOrderSchema>;

export const TurnSubmissionSchema = z.object({
  private_thought: z.string().min(1),
  params: z
    .object({
      $SELF: PartialUniformSchema.nullable().optional(),
      $ALLY: PartialUniformSchema.nullable().optional(),
      $ENEMY: PartialUniformSchema.nullable().optional(),
      $DECOY: PartialUniformSchema.nullable().optional(),
    })
    .optional(),
  dispatch: z.string().nullable().optional(),
  telegraphs: z
    .array(
      z.object({
        to: z.string().min(1),
        message: z.string().min(1),
        attach_protocol_id: z.string().min(1).nullable().optional(),
      }),
    )
    .max(MAX_TELEGRAPHS_PER_TURN)
    .optional(),
  orders: z.array(RegimentOrderSchema),
  transfers: z.array(TransferOrderSchema).optional(),
});
export type TurnSubmission = z.infer<typeof TurnSubmissionSchema>;

// --- Map Generation & Initial State ---

const OUTER_RING: Coord[] = [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }, { x: 4, y: 0 }, { x: 5, y: 0 },
  { x: 5, y: 1 }, { x: 5, y: 2 }, { x: 5, y: 3 }, { x: 5, y: 4 }, { x: 5, y: 5 },
  { x: 4, y: 5 }, { x: 3, y: 5 }, { x: 2, y: 5 }, { x: 1, y: 5 }, { x: 0, y: 5 },
  { x: 0, y: 4 }, { x: 0, y: 3 }, { x: 0, y: 2 }, { x: 0, y: 1 },
];

// Evenly spaced indices along the 20-tile perimeter (gaps of 3,3,4,3,3,4 => Manhattan distance >= 3 everywhere)
const MINE_RING_OFFSETS = [0, 3, 6, 10, 13, 16];

const CENTRAL_DEPOT_COORDS: Coord[] = [
  { x: 2, y: 2 },
  { x: 3, y: 2 },
  { x: 2, y: 3 },
  { x: 3, y: 3 },
];

export const STARTER_PROTOCOL_ID = "proto_starter";
export const STARTER_PROTOCOL: Readonly<Protocol> = {
  id: STARTER_PROTOCOL_ID,
  name: "Starter Protocol",
  author: "system",
  version: 2,
  retreat: "",
  stand_down: "uniform IS $SELF OR uniform IS $ALLY",
  focus: "uniform IS $ENEMY",
  attack: "uniform IS NOT $SELF",
};

export function getLibraryProtocol(state: GameState, id: string): Protocol | undefined {
  if (!Object.hasOwn(state.protocols, id)) return undefined;
  return id === STARTER_PROTOCOL_ID ? STARTER_PROTOCOL : state.protocols[id];
}

export function createInitialState(seed: number, rawRoster: unknown): GameState {
  const roster = RosterSchema.parse(rawRoster);
  const rng = Rng.fromSeed(seed);

  // Pick a random rotation on the 20-tile outer ring for the 6 Mines
  const rotation = rng.nextInt(OUTER_RING.length);
  const mineCoords = MINE_RING_OFFSETS.map(offset => OUTER_RING[(offset + rotation) % OUTER_RING.length]!);
  rng.shuffle(mineCoords);

  const mineSet = new Set(mineCoords.map(c => coordKey(c.x, c.y)));
  const depotSet = new Set(CENTRAL_DEPOT_COORDS.map(c => coordKey(c.x, c.y)));

  // Assign 2 Fields and 2 Pastures to the 4 Central Depots
  const depotTerrains: TerrainType[] = rng.shuffle(["Field", "Field", "Pasture", "Pasture"]);

  // Build 36 tiles with quadrant-balanced standard terrain (guarantees Quarry, Field, Pasture in every quadrant)
  const board: Tile[] = [];
  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      board.push({ x, y, terrain: "Field", supply: 250, maxSupply: 250, isCentralDepot: false });
    }
  }

  for (const c of mineCoords) {
    const t = board[tileIndex(c.x, c.y)]!;
    t.terrain = "Mine";
    t.supply = 800;
    t.maxSupply = 800;
  }

  for (const [i, c] of CENTRAL_DEPOT_COORDS.entries()) {
    const t = board[tileIndex(c.x, c.y)]!;
    t.terrain = depotTerrains[i]!;
    const depotSupply = t.terrain === "Field" ? 1000 : 600;
    t.supply = depotSupply;
    t.maxSupply = depotSupply;
    t.isCentralDepot = true;
  }

  // Assign standard squares per quadrant (each quadrant has 9 tiles minus 1 central depot minus 1-2 mines = 6-7 standard tiles)
  const standardTypes: TerrainType[] = ["Quarry", "Field", "Pasture"];
  for (let qy = 0; qy < 2; qy++) {
    for (let qx = 0; qx < 2; qx++) {
      const coords: Coord[] = [];
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const x = qx * 3 + dx;
          const y = qy * 3 + dy;
          const k = coordKey(x, y);
          if (!mineSet.has(k) && !depotSet.has(k)) {
            coords.push({ x, y });
          }
        }
      }
      rng.shuffle(coords);
      // Guarantee at least 2 of each standard type when >= 6 tiles, or at least 1 of each
      const assigned: TerrainType[] = [];
      for (let i = 0; i < coords.length; i++) {
        assigned.push(standardTypes[i % standardTypes.length]!);
      }
      rng.shuffle(assigned);
      for (let i = 0; i < coords.length; i++) {
        const c = coords[i]!;
        const t = board[tileIndex(c.x, c.y)]!;
        t.terrain = assigned[i]!;
        const stdSupply = t.terrain === "Field" ? 450 : 250;
        t.supply = stdSupply;
        t.maxSupply = stdSupply;
      }
    }
  }

  const players: Record<string, PlayerState> = {};
  const playerOrder: string[] = [];
  const regiments: Record<string, Regiment> = {};
  const nextRegimentSeq: Record<string, number> = {};
  const day1Spawns: Day1Spawn[] = [];

  for (let i = 0; i < roster.length; i++) {
    const cfg = roster[i]!;
    const spawn = mineCoords[i]!;
    const uniform: Uniform = { coat: cfg.color, trim: cfg.color };
    playerOrder.push(cfg.id);
    const playerState: PlayerState = {
      id: cfg.id,
      name: cfg.name,
      color: cfg.color,
      profile: cfg.profile,
      alive: true,
      kills: 0,
      capitalsCaptured: 0,
      params: {
        $SELF: { coat: cfg.color, trim: cfg.color },
        $ALLY: null,
        $ENEMY: null,
        $DECOY: null,
      },
      knownProtocolIds: [STARTER_PROTOCOL_ID],
    };
    if (cfg.initial_log !== undefined) {
      playerState.initialLog = cfg.initial_log;
    }
    players[cfg.id] = playerState;

    const spawnTile = board[tileIndex(spawn.x, spawn.y)]!;
    spawnTile.capitalOwner = cfg.id;
    spawnTile.capitalCaptured = false;

    const regId = `${cfg.id}_reg_1`;
    regiments[regId] = {
      id: regId,
      owner: cfg.id,
      x: spawn.x,
      y: spawn.y,
      soldiers: 10,
      strength: 10,
      ration: 1,
      uniform,
      inventory: { stone: 50, gold: 100, grain: 80, wool: 40 },
      protocolIds: [STARTER_PROTOCOL_ID],
    };
    nextRegimentSeq[cfg.id] = 2;

    day1Spawns.push({
      playerId: cfg.id,
      name: cfg.name,
      uniform,
      coord: { x: spawn.x, y: spawn.y },
    });
  }

  return {
    day: 1,
    finished: false,
    rng: rng.snapshot(),
    board,
    walls: {},
    players,
    playerOrder,
    regiments,
    nextRegimentSeq,
    protocols: { [STARTER_PROTOCOL_ID]: { ...STARTER_PROTOCOL } },
    nextProtocolSeq: 1,
    pendingTelegraphs: [],
    pendingDispatches: [],
    deliveredTelegraphs: [],
    deliveredDispatches: [],
    lastTurnCombatReceipts: [],
    lastTurnActions: {},
    day1Spawns,
  };
}
