import {
  COMBAT_SAFETY_MAX_ROUNDS,
  DIRECTIONS,
  LETHALITY_K,
  RESOURCE_TYPES,
  type CombatReceipt,
  type CombatRoundLog,
  type Coord,
  type GameState,
  type Inventory,
  type Protocol,
  type Regiment,
  type Rng,
  addInventoryClamped,
  coordKey,
  emptyInventory,
  formatUniform,
  getLibraryProtocol,
  isMoveBlocked,
  stepCoord,
  strMult,
} from "./model.js";
import { type EvalContext, evaluateTier } from "./protocol.js";

function getRegimentProtocols(state: GameState, reg: Regiment): Protocol[] {
  const result: Protocol[] = [];
  for (const id of reg.protocolIds) {
    const p = reg.fixedProtocols?.[id] ?? getLibraryProtocol(state, id);
    if (p) result.push(p);
  }
  return result;
}

/**
 * Checks mutual STAND_DOWN between two co-occupying regiments at Round 1
 * (neither evaluates RETREAT, FOCUS, or ATTACK against the other).
 */
export function isMutualStandDown(state: GameState, regA: Regiment, regB: Regiment, rng: Rng): boolean {
  const checkOneWay = (me: Regiment, opp: Regiment): boolean => {
    const owner = state.players[me.owner]!;
    const protocols = getRegimentProtocols(state, me);
    const ctx: EvalContext = {
      round: 1,
      my_soldiers: me.soldiers,
      my_strength: me.strength,
      my_loss_pct: 0,
      uniform: opp.uniform,
      soldiers: opp.soldiers,
      kills_taken: 0,
      params: owner.params,
      rng,
    };
    if (evaluateTier(protocols, "retreat", ctx)) return false;
    if (evaluateTier(protocols, "stand_down", ctx)) return true;
    if (evaluateTier(protocols, "focus", ctx)) return false;
    if (evaluateTier(protocols, "attack", ctx)) return false;
    return true;
  };
  return checkOneWay(regA, regB) && checkOneWay(regB, regA);
}

interface BattleParticipant {
  reg: Regiment;
  startSoldiers: number;
  startStrength: number;
  retreated: boolean;
  retreatedTo?: Coord;
  killsInflicted: number;
  killsTakenFrom: Map<string, number>;
  lootGained: Inventory;
}

function chooseRetreatDestination(
  state: GameState,
  reg: Regiment,
  originSquares: Map<string, Coord>,
  visitedRetreats: Set<string>,
  rng: Rng,
): Coord | null {
  const here: Coord = { x: reg.x, y: reg.y };
  const passableUnvisited: Coord[] = [];
  for (const dir of DIRECTIONS) {
    const adj = stepCoord(reg.x, reg.y, dir);
    if (!adj) continue;
    if (isMoveBlocked(state, here, adj, reg.uniform.trim)) continue;
    if (visitedRetreats.has(coordKey(adj.x, adj.y))) continue;
    passableUnvisited.push(adj);
  }
  if (passableUnvisited.length === 0) return null;

  // Priority 1: MOBILIZE originSquare if passable & unvisited
  const origin = originSquares.get(reg.id);
  if (origin) {
    const match = passableUnvisited.find(c => c.x === origin.x && c.y === origin.y);
    if (match) return match;
  }

  // Priority 2: Random passable unvisited adjacent square occupied by at least one friendly regiment
  const allRegs = Object.values(state.regiments).filter(r => r.soldiers > 0 && r.id !== reg.id);
  const friendlySquares = passableUnvisited.filter(c =>
    allRegs.some(r => r.x === c.x && r.y === c.y && r.owner === reg.owner),
  );
  if (friendlySquares.length > 0) return rng.pick(friendlySquares);

  // Priority 3: Random passable unvisited completely unoccupied adjacent square
  const emptySquares = passableUnvisited.filter(c => !allRegs.some(r => r.x === c.x && r.y === c.y));
  if (emptySquares.length > 0) return rng.pick(emptySquares);

  // Priority 4: Random remaining passable unvisited adjacent square
  return rng.pick(passableUnvisited);
}

function pickTarget(
  me: BattleParticipant,
  candidates: BattleParticipant[],
  rng: Rng,
): BattleParticipant {
  let bestKills = -1;
  let bestSoldiers = -1;
  let tied: BattleParticipant[] = [];
  for (const c of candidates) {
    const kt = me.killsTakenFrom.get(c.reg.id) ?? 0;
    if (kt > bestKills || (kt === bestKills && c.reg.soldiers > bestSoldiers)) {
      bestKills = kt;
      bestSoldiers = c.reg.soldiers;
      tied = [c];
    } else if (kt === bestKills && c.reg.soldiers === bestSoldiers) {
      tied.push(c);
    }
  }
  return tied.length === 1 ? tied[0]! : rng.pick(tied);
}

export interface CombatSquareResult {
  receipt: CombatReceipt;
  followUpCoords: Coord[];
  harvestBlockedRegimentIds: Set<string>;
  resourcesLost: Map<string, Inventory>;
}

export function resolveCombatSquare(
  state: GameState,
  coord: Coord,
  isFollowUp: boolean,
  rng: Rng,
  originSquares: Map<string, Coord>,
  visitedRetreats: Map<string, Set<string>>,
): CombatSquareResult | null {
  const regsHere = Object.values(state.regiments)
    .filter(r => r.soldiers > 0 && r.x === coord.x && r.y === coord.y)
    .sort((a, b) => a.id.localeCompare(b.id));

  if (regsHere.length < 2) return null;

  const participants: BattleParticipant[] = regsHere.map(reg => ({
    reg,
    startSoldiers: reg.soldiers,
    startStrength: reg.strength,
    retreated: false,
    killsInflicted: 0,
    killsTakenFrom: new Map(),
    lootGained: emptyInventory(),
  }));

  const rounds: CombatRoundLog[] = [];
  const followUpCoords: Coord[] = [];
  const harvestBlockedRegimentIds = new Set<string>();
  const resourcesLost = new Map<string, Inventory>();

  for (let round = 1; round <= COMBAT_SAFETY_MAX_ROUNDS; round++) {
    const active = participants.filter(p => p.reg.soldiers > 0 && !p.retreated);
    if (active.length < 2) break;

    interface Decision {
      tier: "RETREAT" | "PINNED_RETREAT" | "STAND_DOWN" | "FOCUS" | "ATTACK";
      target?: BattleParticipant;
      retreatDest?: Coord;
    }

    const decisions = new Map<string, Decision>();

    for (const me of active) {
      const owner = state.players[me.reg.owner]!;
      const protocols = getRegimentProtocols(state, me.reg);
      const others = active.filter(p => p.reg.id !== me.reg.id);
      const lossPct = ((me.startSoldiers - me.reg.soldiers) / me.startSoldiers) * 100;

      const makeCtx = (opp: BattleParticipant): EvalContext => ({
        round,
        my_soldiers: me.reg.soldiers,
        my_strength: me.reg.strength,
        my_loss_pct: lossPct,
        uniform: opp.reg.uniform,
        soldiers: opp.reg.soldiers,
        kills_taken: me.killsTakenFrom.get(opp.reg.id) ?? 0,
        params: owner.params,
        rng,
      });

      // Tier 1: RETREAT (global — triggers if TRUE for any opposing active regiment)
      let wantsRetreat = false;
      for (const opp of others) {
        if (evaluateTier(protocols, "retreat", makeCtx(opp))) {
          wantsRetreat = true;
          break;
        }
      }

      if (wantsRetreat) {
        harvestBlockedRegimentIds.add(me.reg.id);
        const visited = visitedRetreats.get(me.reg.id) ?? new Set<string>();
        const dest = chooseRetreatDestination(state, me.reg, originSquares, visited, rng);
        if (dest) {
          decisions.set(me.reg.id, { tier: "RETREAT", retreatDest: dest });
        } else {
          decisions.set(me.reg.id, { tier: "PINNED_RETREAT" });
        }
        continue;
      }

      // Tier 2: STAND_DOWN (per-target filter)
      const eligible: BattleParticipant[] = [];
      for (const opp of others) {
        if (!evaluateTier(protocols, "stand_down", makeCtx(opp))) {
          eligible.push(opp);
        }
      }

      if (eligible.length === 0) {
        decisions.set(me.reg.id, { tier: "STAND_DOWN" });
        continue;
      }

      // Tier 3: FOCUS
      const focusCandidates = eligible.filter(opp => evaluateTier(protocols, "focus", makeCtx(opp)));
      if (focusCandidates.length > 0) {
        decisions.set(me.reg.id, { tier: "FOCUS", target: pickTarget(me, focusCandidates, rng) });
        continue;
      }

      // Tier 4: ATTACK
      const attackCandidates = eligible.filter(opp => evaluateTier(protocols, "attack", makeCtx(opp)));
      if (attackCandidates.length > 0) {
        decisions.set(me.reg.id, { tier: "ATTACK", target: pickTarget(me, attackCandidates, rng) });
        continue;
      }

      decisions.set(me.reg.id, { tier: "STAND_DOWN" });
    }

    // Stop immediately if no active regiment chooses FOCUS or ATTACK
    // (covers mutual STAND_DOWN ceasefire and all-PINNED_RETREAT stall)
    const anyAttacking = active.some(p => {
      const t = decisions.get(p.reg.id)!.tier;
      return t === "FOCUS" || t === "ATTACK";
    });
    if (!anyAttacking) {
      rounds.push({
        round,
        actions: active.map(p => ({ uniform: formatUniform(p.reg.uniform), tier: decisions.get(p.reg.id)!.tier })),
      });
      break;
    }

    // Compute raw kills for each attacker
    interface AttackRoll {
      attacker: BattleParticipant;
      target: BattleParticipant;
      tier: "FOCUS" | "ATTACK";
      roll: number;
      rawKills: number;
      creditedKills: number;
    }

    const rollsByTarget = new Map<string, AttackRoll[]>();
    const rollByAttacker = new Map<string, AttackRoll>();

    for (const me of active) {
      const dec = decisions.get(me.reg.id)!;
      if ((dec.tier === "FOCUS" || dec.tier === "ATTACK") && dec.target) {
        harvestBlockedRegimentIds.add(me.reg.id);
        harvestBlockedRegimentIds.add(dec.target.reg.id);
        const targetDec = decisions.get(dec.target.reg.id)!;
        const mRetreat = targetDec.tier === "RETREAT" ? 0.5 : 1.0;
        const roll = rng.range(0.25, 0.75) + rng.range(0.25, 0.75);
        const power = me.reg.soldiers * strMult(me.reg.strength) * LETHALITY_K * roll * mRetreat;
        const floorP = Math.floor(power);
        const rawKills = floorP + (rng.next() < power - floorP ? 1 : 0);
        const entry: AttackRoll = {
          attacker: me,
          target: dec.target,
          tier: dec.tier,
          roll: Math.round(roll * 1000) / 1000,
          rawKills,
          creditedKills: rawKills,
        };
        rollByAttacker.set(me.reg.id, entry);
        const list = rollsByTarget.get(dec.target.reg.id) ?? [];
        list.push(entry);
        rollsByTarget.set(dec.target.reg.id, list);
      }
    }

    // Dogpile scaling: total credited kills on each target <= target.soldiers
    for (const [, attacks] of rollsByTarget) {
      const target = attacks[0]!.target;
      const totalRaw = attacks.reduce((s, a) => s + a.rawKills, 0);
      if (totalRaw > target.reg.soldiers) {
        const cap = target.reg.soldiers;
        let allocated = 0;
        const remainders: Array<{ attack: AttackRoll; frac: number }> = [];
        for (const a of attacks) {
          const exact = (a.rawKills / totalRaw) * cap;
          const base = Math.floor(exact);
          a.creditedKills = base;
          allocated += base;
          remainders.push({ attack: a, frac: exact - base });
        }
        let leftover = cap - allocated;
        remainders.sort((a, b) => b.frac - a.frac);
        for (let i = 0; i < leftover && i < remainders.length; i++) {
          remainders[i]!.attack.creditedKills += 1;
        }
      }
    }

    // Apply casualties simultaneously
    for (const [, attacks] of rollsByTarget) {
      const target = attacks[0]!.target;
      let totalLost = 0;
      for (const a of attacks) {
        if (a.creditedKills <= 0) continue;
        totalLost += a.creditedKills;
        a.attacker.killsInflicted += a.creditedKills;
        target.killsTakenFrom.set(
          a.attacker.reg.id,
          (target.killsTakenFrom.get(a.attacker.reg.id) ?? 0) + a.creditedKills,
        );
        // Credit campaign kill score only for non-self kills
        if (a.attacker.reg.owner !== target.reg.owner) {
          state.players[a.attacker.reg.owner]!.kills += a.creditedKills;
        }
      }
      target.reg.soldiers = Math.max(0, target.reg.soldiers - totalLost);
    }

    // Build round log and apply -1 strength drain + successful retreats
    const roundActions: CombatRoundLog["actions"] = [];
    for (const me of active) {
      const dec = decisions.get(me.reg.id)!;
      const rollInfo = rollByAttacker.get(me.reg.id);
      const logEntry: CombatRoundLog["actions"][number] = {
        uniform: formatUniform(me.reg.uniform),
        tier: dec.tier,
      };
      if (dec.target) logEntry.targetUniform = formatUniform(dec.target.reg.uniform);
      if (rollInfo) {
        logEntry.tacticalRoll = rollInfo.roll;
        logEntry.killsInflicted = rollInfo.creditedKills;
      }
      if (dec.tier === "RETREAT" && dec.retreatDest) {
        logEntry.retreatedTo = dec.retreatDest;
      }
      roundActions.push(logEntry);

      // -1 strength drain per active round (clamped 0..10)
      me.reg.strength = Math.max(0, me.reg.strength - 1);

      // Apply retreat exit if survived
      if (dec.tier === "RETREAT" && dec.retreatDest && me.reg.soldiers > 0) {
        let visited = visitedRetreats.get(me.reg.id);
        if (!visited) {
          visited = new Set();
          visitedRetreats.set(me.reg.id, visited);
        }
        visited.add(coordKey(coord.x, coord.y));

        const occupiedBeforeMove = Object.values(state.regiments).some(
          r => r.soldiers > 0 && r.id !== me.reg.id && r.x === dec.retreatDest!.x && r.y === dec.retreatDest!.y,
        );

        me.reg.x = dec.retreatDest.x;
        me.reg.y = dec.retreatDest.y;
        me.retreated = true;
        me.retreatedTo = dec.retreatDest;

        if (occupiedBeforeMove) {
          followUpCoords.push(dec.retreatDest);
        }
      }
    }

    rounds.push({ round, actions: roundActions });
  }

  // Per-regiment loot redistribution
  const eligibleHolders = new Map<string, BattleParticipant>();
  for (const p of participants) {
    if (p.reg.soldiers > 0 && !p.retreated) {
      eligibleHolders.set(p.reg.id, p);
    }
  }

  for (const victim of participants) {
    const lost = victim.startSoldiers - victim.reg.soldiers;
    if (lost <= 0) continue;

    const dropRatio = lost / victim.startSoldiers;
    const dropped = emptyInventory();
    for (const r of RESOURCE_TYPES) {
      const amt = Math.floor(victim.reg.inventory[r] * dropRatio);
      dropped[r] = amt;
      victim.reg.inventory[r] -= amt;
    }
    resourcesLost.set(victim.reg.id, dropped);

    // Sum kills inflicted on this victim by eligible hold-the-field killers
    let eligibleTotalKills = 0;
    const killerShares: Array<{ killer: BattleParticipant; kills: number }> = [];
    for (const [attackerId, kills] of victim.killsTakenFrom) {
      const holder = eligibleHolders.get(attackerId);
      if (holder && kills > 0) {
        eligibleTotalKills += kills;
        killerShares.push({ killer: holder, kills });
      }
    }

    if (eligibleTotalKills <= 0) continue;

    for (const { killer, kills } of killerShares) {
      const share = emptyInventory();
      for (const r of RESOURCE_TYPES) {
        share[r] = Math.floor(dropped[r] * (kills / eligibleTotalKills));
      }
      const added = addInventoryClamped(killer.reg.inventory, share, killer.reg.soldiers);
      for (const r of RESOURCE_TYPES) {
        killer.lootGained[r] += added[r];
      }
    }
  }

  // Prune wiped regiments
  for (const p of participants) {
    if (p.reg.soldiers <= 0) {
      delete state.regiments[p.reg.id];
    }
  }

  // Check in-campaign elimination
  checkEliminations(state);

  const receipt: CombatReceipt = {
    day: state.day,
    coord,
    isFollowUp,
    participants: participants.map(p => {
      const entry: CombatReceipt["participants"][number] = {
        uniform: formatUniform(p.reg.uniform),
        startSoldiers: p.startSoldiers,
        endSoldiers: p.reg.soldiers,
        killsInflicted: p.killsInflicted,
        casualtiesTaken: p.startSoldiers - p.reg.soldiers,
        retreated: p.retreated,
        strengthStart: p.startStrength,
        strengthEnd: p.reg.strength,
        lootGained: p.lootGained,
      };
      if (p.retreatedTo) entry.retreatedTo = p.retreatedTo;
      return entry;
    }),
    rounds,
  };

  return { receipt, followUpCoords, harvestBlockedRegimentIds, resourcesLost };
}

export function checkEliminations(state: GameState): void {
  const regCountByOwner = new Map<string, number>();
  for (const reg of Object.values(state.regiments)) {
    if (reg.soldiers > 0) {
      regCountByOwner.set(reg.owner, (regCountByOwner.get(reg.owner) ?? 0) + 1);
    }
  }
  for (const player of Object.values(state.players)) {
    if (player.alive && (regCountByOwner.get(player.id) ?? 0) === 0) {
      player.alive = false;
      player.eliminatedDay = state.day;
    }
  }
}
