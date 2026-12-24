import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CAPITAL_SIEGE_DAYS,
  DIRECTIONS,
  MAX_DAYS,
  RECRUIT_GOLD_COST,
  type Color,
  type CombatReceipt,
  type Day1Spawn,
  type DeliveredDispatch,
  type DeliveredTelegraph,
  type GameState,
  type Inventory,
  type ParamName,
  type PartialUniform,
  type Protocol,
  type TerrainType,
  type Uniform,
  coarseSupplyTier,
  coordKey,
  formatUniform,
  getLibraryProtocol,
  getTile,
  inBounds,
  isVisionBlocked,
  maxInventory,
  stepCoord,
  totalInventory,
} from "./model.js";

export interface VisibleSquareIntel {
  x: number;
  y: number;
  terrain: TerrainType;
  exactSupply: number;
  maxSupply: number;
  otherUniforms: Record<string, { soldiers: number; last_actions: string[] }>;
}

export interface OwnRegimentView {
  regiment_id: string;
  x: number;
  y: number;
  soldiers: number;
  strength: number;
  ration: 1 | 2 | 3;
  uniform: string;
  inventory: Inventory;
  inventory_used: number;
  inventory_capacity: number;
  grain_turns_remaining: number;
  protocol_ids: string[];
  fixed_protocols?: Protocol[];
}

export interface PlayerSnapshot {
  day: number;
  maxDays: number;
  commander: {
    id: string;
    name: string;
    color: string;
    alive: boolean;
    kills: number;
    params: Record<ParamName, PartialUniform | null>;
  };
  day1Spawns: Day1Spawn[];
  killLeaderboard: Array<{
    rank: number;
    playerId: string;
    name: string;
    score: number;
    kills: number;
    capitalsCaptured: number;
    alive: boolean;
    advancing: boolean;
  }>;
  ownRegiments: OwnRegimentView[];
  visibleSquares: VisibleSquareIntel[];
  globalBoard: Array<{
    x: number;
    y: number;
    terrain: TerrainType;
    isCentralDepot: boolean;
    capitalOwner?: string;
    capitalController?: string;
    capitalCaptured?: boolean;
    capitalSiegeDays?: number;
    coarseSupply: "Full" | "High" | "Med" | "Low" | "Empty";
  }>;
  walls: Record<string, { hp: number; active: boolean; trimKey?: Color }>;
  protocols: Protocol[];
  inboxTelegraphs: DeliveredTelegraph[];
  dispatches: DeliveredDispatch[];
  combatReceipts: CombatReceipt[];
  previousLog?: string;
}

export function loadRulesMarkdown(): string {
  const path = fileURLToPath(new URL("../../../../rules/r_eac3805acc38e11f/RULES.md", import.meta.url));
  return readFileSync(path, "utf8");
}

export function buildPlayerSnapshot(
  state: GameState,
  playerId: string,
  previousPrivateThought?: string,
): PlayerSnapshot {
  const player = state.players[playerId];
  if (!player) throw new Error(`Unknown commander: ${playerId}`);

  const ownRegs = Object.values(state.regiments)
    .filter(r => r.owner === playerId && r.soldiers > 0)
    .sort((a, b) => a.id.localeCompare(b.id));

  // Determine all visible squares:
  // - Distance 0: own square
  // - Distance 1: orthogonal neighbor with no active wall
  // - Distance 2 straight: both steps unblocked
  // - Distance 2 diagonal: BOTH 2-step orthogonal paths must be unblocked (any active wall casts a shadow over the corner)
  const visibleKeys = new Set<string>();
  for (const reg of ownRegs) {
    const start = { x: reg.x, y: reg.y };
    visibleKeys.add(coordKey(start.x, start.y));

    for (const dir of DIRECTIONS) {
      const step1 = stepCoord(start.x, start.y, dir);
      if (!step1 || isVisionBlocked(state, start, step1)) continue;
      visibleKeys.add(coordKey(step1.x, step1.y));
      // Straight distance 2
      const step2 = stepCoord(step1.x, step1.y, dir);
      if (step2 && !isVisionBlocked(state, step1, step2)) {
        visibleKeys.add(coordKey(step2.x, step2.y));
      }
    }

    // Diagonal distance 2: require BOTH corner paths unblocked
    for (const dx of [-1, 1]) {
      for (const dy of [-1, 1]) {
        const tx = start.x + dx;
        const ty = start.y + dy;
        if (!inBounds(tx, ty)) continue;
        const target = { x: tx, y: ty };
        const midA = { x: start.x + dx, y: start.y };
        const midB = { x: start.x, y: start.y + dy };
        const pathAOpen = !isVisionBlocked(state, start, midA) && !isVisionBlocked(state, midA, target);
        const pathBOpen = !isVisionBlocked(state, start, midB) && !isVisionBlocked(state, midB, target);
        if (pathAOpen && pathBOpen) {
          visibleKeys.add(coordKey(tx, ty));
        }
      }
    }
  }

  const visibleSquares: VisibleSquareIntel[] = [...visibleKeys]
    .map(k => {
      const [xs, ys] = k.split(",");
      return { x: Number(xs), y: Number(ys) };
    })
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))
    .map(({ x, y }) => {
      const tile = getTile(state, x, y);
      const otherUniforms: Record<string, { soldiers: number; last_actions: string[] }> = {};
      for (const reg of Object.values(state.regiments)) {
        if (reg.soldiers <= 0 || reg.owner === playerId) continue;
        if (reg.x !== x || reg.y !== y) continue;
        const uKey = formatUniform(reg.uniform);
        const bucket = otherUniforms[uKey] ?? { soldiers: 0, last_actions: [] };
        bucket.soldiers += reg.soldiers;
        const lastAct = state.lastTurnActions[reg.id];
        if (lastAct && !bucket.last_actions.includes(lastAct)) {
          bucket.last_actions.push(lastAct);
          bucket.last_actions.sort();
        }
        otherUniforms[uKey] = bucket;
      }
      return {
        x,
        y,
        terrain: tile.terrain,
        exactSupply: tile.supply,
        maxSupply: tile.maxSupply,
        otherUniforms,
      };
    });

  const ownRegiments: OwnRegimentView[] = ownRegs.map(reg => {
    const dailyGrain = reg.soldiers * reg.ration;
    return {
      regiment_id: reg.id,
      x: reg.x,
      y: reg.y,
      soldiers: reg.soldiers,
      strength: reg.strength,
      ration: reg.ration,
      uniform: formatUniform(reg.uniform),
      inventory: { ...reg.inventory },
      inventory_used: totalInventory(reg.inventory),
      inventory_capacity: maxInventory(reg.soldiers),
      grain_turns_remaining: dailyGrain > 0 ? Math.floor(reg.inventory.grain / dailyGrain) : 0,
      protocol_ids: [...reg.protocolIds],
      ...(reg.fixedProtocols ? { fixed_protocols: Object.values(reg.fixedProtocols).map(p => ({ ...p })) } : {}),
    };
  });

  const leaderboardRows = state.playerOrder.map(id => {
    const p = state.players[id]!;
    const regs = Object.values(state.regiments).filter(r => r.owner === id && r.soldiers > 0);
    const survivingSoldiers = regs.reduce((s, r) => s + r.soldiers, 0);
    const carriedResources = regs.reduce((s, r) => s + totalInventory(r.inventory), 0);
    const caps = p.capitalsCaptured ?? 0;
    const score = p.kills;
    return {
      playerId: p.id,
      name: p.name,
      score,
      kills: p.kills,
      capitalsCaptured: caps,
      alive: p.alive,
      survivingSoldiers,
      carriedResources,
      activeRegiments: regs.length,
    };
  });
  leaderboardRows.sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.score !== b.score) return b.score - a.score;
    if (a.survivingSoldiers !== b.survivingSoldiers) return b.survivingSoldiers - a.survivingSoldiers;
    if (a.carriedResources !== b.carriedResources) return b.carriedResources - a.carriedResources;
    if (a.activeRegiments !== b.activeRegiments) return b.activeRegiments - a.activeRegiments;
    return a.playerId.localeCompare(b.playerId);
  });
  const aliveCount = leaderboardRows.filter(r => r.alive).length;
  const projectedSlots = aliveCount <= 2 ? 2 : 1;
  let advCount = 0;
  const killLeaderboard = leaderboardRows.map((row, idx) => {
    const advancing = row.alive && advCount < projectedSlots;
    if (advancing) advCount++;
    return {
      rank: idx + 1,
      playerId: row.playerId,
      name: row.name,
      score: row.score,
      kills: row.kills,
      capitalsCaptured: row.capitalsCaptured,
      alive: row.alive,
      advancing,
    };
  });

  const protocols: Protocol[] = player.knownProtocolIds
    .map(id => getLibraryProtocol(state, id))
    .filter((p): p is Protocol => p !== undefined)
    .map(p => ({ ...p }));

  const inboxTelegraphs = state.deliveredTelegraphs.filter(t => t.to === playerId);
  const dispatches = [...state.deliveredDispatches];

  // Combat receipts are anonymous by uniform; share all receipts from squares currently visible or where player fought
  // (Per RULES.md, combat receipts never reveal owner or regiment_id.)
  const combatReceipts = state.lastTurnCombatReceipts.map(r => structuredClone(r));

  const snapshot: PlayerSnapshot = {
    day: state.day,
    maxDays: MAX_DAYS,
    commander: {
      id: player.id,
      name: player.name,
      color: player.color,
      alive: player.alive,
      kills: player.kills,
      params: structuredClone(player.params),
    },
    day1Spawns: state.day1Spawns.map(s => ({ ...s, uniform: { ...s.uniform }, coord: { ...s.coord } })),
    killLeaderboard,
    ownRegiments,
    visibleSquares,
    globalBoard: state.board.map(t => ({
      x: t.x,
      y: t.y,
      terrain: t.terrain,
      isCentralDepot: t.isCentralDepot,
      ...(t.capitalOwner !== undefined ? {
        capitalOwner: t.capitalOwner,
        capitalController: t.capitalController ?? t.capitalOwner,
        capitalCaptured: Boolean(t.capitalCaptured),
        capitalSiegeDays: t.capitalSiegeDays ?? 0,
      } : {}),
      coarseSupply: coarseSupplyTier(t.supply, t.maxSupply),
    })),
    walls: Object.fromEntries(
      Object.entries(state.walls)
        .filter(([, w]) => w.hp > 0)
        .map(([k, w]) => [k, {
          hp: w.hp,
          active: w.active,
          ...(w.owner === playerId ? { trimKey: w.trimKey } : {}),
        }]),
    ),
    protocols,
    inboxTelegraphs,
    dispatches,
    combatReceipts,
  };

  const prevLog = previousPrivateThought ?? (state.day === 1 ? player.initialLog : undefined);
  if (prevLog !== undefined) {
    snapshot.previousLog = prevLog;
  }

  return snapshot;
}

export function buildTurnPrompt(state: GameState, playerId: string, snapshot: PlayerSnapshot): string {
  const player = state.players[playerId]!;
  return [
    "# Turncoat — Turn-Based Strategy Board Game (Daily Turn Briefing)",
    "",
    "You are playing **Turncoat**, a fictional 6-player turn-based strategy board game (in the tradition of *Diplomacy* and *Risk*) set on a 6x6 grid of resource tiles.",
    `Endgame Shot Clock & Capitals: If the field drops to **2 or fewer survivors**, the campaign ends immediately and **both survivors advance**. If **3+ players** are still alive at the end of Day 30, **ONLY Rank #1 advances**. Campaign score equals enemy soldiers killed. Captures give no points. Only the capitalController can recruit at a barren Capital. Separate Mines produce gold. To take control, lead in soldiers after combat for **${CAPITAL_SIEGE_DAYS} consecutive days** with both the original owner and controller absent. The leading attacker retains progress on a tie. A different attacker starts at day one. An empty square resets siege progress but preserves control. A surviving controller cancels the siege. The original owner immediately reclaims the Capital by being present after combat. Control changes before recruitment, including on capture day. Control and siege progress are public. Combat runs until one side remains, retreats, or stands down (no 5-round cap).`,
    "Each day starts a fresh session with your previous `private_thought` (Commander's Log) attached as your memory. Keep it candid for the audience, and always carry forward your **multi-turn plan**—active deals, promised coordinates, protocol traps, suspicions, and grudges you need to remember tomorrow.",
    "Grid orientation: `(0,0)` is Northwest (top-left). `N = (x, y-1)`, `S = (x, y+1)`, `E = (x+1, y)`, `W = (x-1, y)`.",
    "",
    "## Action Quick Reference (up to 1 main action per regiment; optional `ration`: 1..3, `accept_from`: [\"Coat/Trim\"])",
    "Orders spend only the stock a regiment carried at the start of the day, minus anything it sends, spends, or loses. Deliveries, loot, and harvest can feed troops today and fund orders tomorrow.",
    "After actions and combat, each regiment automatically harvests at full yield from its ending square, just before grain upkeep. Attacking, being targeted, or attempting retreat cancels that regiment's harvest.",
    "Submit optional `transfers` separately from `orders`. Each regiment can send once before movement, using only its starting stock. For each transfer use `{ regiment_id, target_regiment_id | target_uniform, target_coord?: {x, y}, soldiers?, resources? }`. Use the recipient's uniform and square for cross-player shipments; omit the square for a recipient on your tile. Resources can cross one passable edge using the sender's Trim. Troops must share a tile. Sending all soldiers by own regiment ID merges the donor and its remaining cargo into the recipient, canceling the donor's main order.",
    "To accept a cross-player transfer, list the sender's uniform in the recipient's `accept_from` order. Protocols are evaluated separately if combat is triggered. Incoming stock cannot be forwarded on the same day.",
    "- `RECOVER`",
    "- `MOBILIZE`: `{ dir: \"N\"|\"S\"|\"E\"|\"W\"|\"stay\" }`",
    "- `BUILD_WALL`: `{ edge: \"N\"|\"S\"|\"E\"|\"W\" }` (1 Stone/HP, max 50 HP. A new wall built with at least 25 spendable Stone activates in one action even for scouts. Repairs scale with regiment size and strength. Movement precedes building. Directional Trim-keyed gate; rekey your wall, or claim another wall only on an uncontested square, even at full HP). Other commanders' gate keys are hidden.",
    "- `BREACH_WALL`: `{ edge: \"N\"|\"S\"|\"E\"|\"W\", side?: \"facing\"|\"own\" }` (defaults to opposing wall facing you)",
    `- \`RECRUIT\`: \`{ count: 1..10 }\` (${RECRUIT_GOLD_COST} Gold/soldier; **must stand on a Capital you control after combat**)`,
    "- `SPLIT`: `{ soldiers: >=1, resources?: { stone, gold, grain, wool } }` (Free; max 4 regiments)",
    "- `DRAFT_PROTOCOL`: `{ name, tiers: { retreat?, stand_down?, focus?, attack? } }` (40 Wool)",
    "- `PATCH_PROTOCOL`: `{ protocol_id, tiers: { ... } }` (20 Wool, author-only)",
    "Optional side orders can accompany a main action or appear in an order with just `regiment_id` and settings. They do not drain strength.",
    "- `adopt_protocol`: `{ protocol_ids: [...], fixed_versions?: [{ protocol_id, version }] }`. Applies after transfers and before movement. Fixed versions lock the clauses you saw at the start of the turn (or keep an existing fixed copy); other entries follow live patches.",
    "- `change_uniform`: `{ coat, trim }`. Applies after combat and before other Phase 5 actions for 2 Wool per surviving soldier per changed component. Movement and combat use the old uniform.",
    "Starter v3 stands down to $SELF, $ALLY, or $DECOY, focuses on $ENEMY, and attacks any remaining target.",
    "## Custom protocol examples",
    'Draft just one rule with DRAFT_PROTOCOL. On a later day, equip it alongside Starter using adopt_protocol: {"protocol_ids":["proto_starter","<new protocol ID>"]}. Rules within each tier combine with OR.',
    '- Save scouts when an opponent has at least twice their numbers: {"name":"Scout escape","tiers":{"retreat":"soldiers >= my_soldiers * 2"}}',
    '- Break off after losing 40% of your soldiers in this battle: {"name":"Cut losses","tiers":{"retreat":"my_loss_pct >= 40"}}',
    `- Allow another uniform through while keeping $ALLY available: {"name":"Crimson passage","tiers":{"stand_down":"uniform IS 'Crimson/Crimson'"}}`,
    "Retreat can cost you a siege. For safe passage, both sides must stand down to each other. A disguise can match a trusted uniform.",
    "",
    "## Your Character Persona",
    player.profile,
    "",
    snapshot.previousLog ? `## Your Previous Commander's Log\n${snapshot.previousLog}\n` : "",
    "## Current Day Game State (JSON)",
    "```json",
    JSON.stringify(snapshot, null, 2),
    "```",
    "",
    "Submit a single valid JSON turn payload matching the Turncoat Turn Submission Schema.",
  ]
    .filter(Boolean)
    .join("\n");
}

export type { Uniform };
