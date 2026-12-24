import { checkEliminations, resolveCombatSquare } from "./combat.js";
import {
  BASE_HARVEST_YIELD,
  CAPITAL_SIEGE_DAYS,
  DRAFT_PROTOCOL_GOLD,
  DRAFT_PROTOCOL_WOOL,
  GRID_SIZE,
  MAX_DAYS,
  MAX_REGIMENTS,
  MAX_SURVIVORS_TO_ADVANCE,
  MAX_TELEGRAPHS_PER_TURN,
  PARAM_NAMES,
  PATCH_PROTOCOL_GOLD,
  PATCH_PROTOCOL_WOOL,
  RECRUIT_GOLD_COST,
  RECRUIT_MAX_PER_TURN,
  RESOURCE_TYPES,
  SPLIT_GOLD_COST,
  STARTER_PROTOCOL,
  STARVATION_DESERTION_RATE,
  TERRAIN_TO_RESOURCE,
  UNIFORM_WOOL_PER_COMPONENT,
  WALL_ACTIVE_HP,
  WALL_MASS_MULTIPLIER,
  WALL_MAX_HP,
  WALL_STONE_PER_HP,
  type CombatReceipt,
  type Coord,
  type DeliveredDispatch,
  type DeliveredTelegraph,
  type GameState,
  type Inventory,
  type PlayerRanking,
  type Protocol,
  type Regiment,
  type RegimentOrder,
  type TransferOrder,
  Rng,
  type TurnSubmission,
  addInventoryClamped,
  cloneInventory,
  coordKey,
  emptyInventory,
  formatUniform,
  getLibraryProtocol,
  getTile,
  isMoveBlocked,
  oppositeDir,
  parseUniformLiteral,
  stepCoord,
  strMult,
  totalInventory,
  uniformDiffCount,
  uniformsEqual,
  wallKey,
  weightedAverageStrength,
} from "./model.js";
import { validateCombinedLoadout, validateSingleProtocolTiers } from "./protocol.js";

export interface TurnEvent {
  day: number;
  phase: string;
  type: string;
  data: Record<string, unknown>;
}

export interface TurnResolutionResult {
  nextState: GameState;
  events: TurnEvent[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeTiers(raw: {
  retreat?: string | null | undefined;
  stand_down?: string | null | undefined;
  focus?: string | null | undefined;
  attack?: string | null | undefined;
}): { retreat: string; stand_down: string; focus: string; attack: string } {
  return {
    retreat: (raw.retreat ?? "").trim(),
    stand_down: (raw.stand_down ?? "").trim(),
    focus: (raw.focus ?? "").trim(),
    attack: (raw.attack ?? "").trim(),
  };
}

export function resolveTurn(
  prevState: GameState,
  submissions: Record<string, TurnSubmission | null>,
): TurnResolutionResult {
  const state: GameState = structuredClone(prevState);
  state.protocols[STARTER_PROTOCOL.id] = { ...STARTER_PROTOCOL };
  const rng = new Rng(state.rng);
  const events: TurnEvent[] = [];
  const day = state.day;

  const emit = (phase: string, type: string, data: Record<string, unknown>) => {
    events.push({ day, phase, type, data });
  };

  // --- Phase 1: TELEGRAPHS, DISPATCHES & PARAMS ---
  const deliveredTelegraphs: DeliveredTelegraph[] = [];
  const deliveredDispatches: DeliveredDispatch[] = [];
  const ordersByRegiment = new Map<string, RegimentOrder>();
  const registeredRegiments = new Set<string>();
  const protocolAdoptions = new Map<string, NonNullable<RegimentOrder["adopt_protocol"]>>();
  const uniformChanges = new Map<string, NonNullable<RegimentOrder["change_uniform"]>>();
  const transfersByRegiment = new Map<string, TransferOrder>();
  const acceptFromByRegiment = new Map<string, Set<string>>();

  for (const playerId of state.playerOrder) {
    const player = state.players[playerId]!;
    if (!player.alive) continue;
    const sub = submissions[playerId];
    if (!sub) continue;

    // Live $PARAMS update (active immediately for combat)
    if (sub.params) {
      for (const pname of PARAM_NAMES) {
        if (Object.prototype.hasOwnProperty.call(sub.params, pname)) {
          const val = sub.params[pname];
          if (val === null || val === undefined) {
            player.params[pname] = null;
          } else {
            player.params[pname] = {
              coat: val.coat ?? null,
              trim: val.trim ?? null,
            };
          }
        }
      }
      emit("phase1", "params_updated", { playerId, params: player.params });
    }

    // Public Dispatch
    if (sub.dispatch && sub.dispatch.trim().length > 0) {
      const dispatch: DeliveredDispatch = {
        day,
        from: playerId,
        message: sub.dispatch.trim(),
      };
      deliveredDispatches.push(dispatch);
      emit("phase1", "dispatch", { from: playerId, message: dispatch.message });
    }

    // Private Telegraphs (up to 3)
    if (sub.telegraphs) {
      for (const tel of sub.telegraphs.slice(0, MAX_TELEGRAPHS_PER_TURN)) {
        const recipient = state.players[tel.to];
        if (!recipient || !recipient.alive || recipient.id === playerId) continue;
        const delivered: DeliveredTelegraph = {
          day,
          from: playerId,
          to: recipient.id,
          message: tel.message.trim(),
        };
        if (
          tel.attach_protocol_id &&
          player.knownProtocolIds.includes(tel.attach_protocol_id) &&
          state.protocols[tel.attach_protocol_id]
        ) {
          delivered.attachedProtocolId = tel.attach_protocol_id;
          if (!recipient.knownProtocolIds.includes(tel.attach_protocol_id)) {
            recipient.knownProtocolIds.push(tel.attach_protocol_id);
          }
        }
        deliveredTelegraphs.push(delivered);
        emit("phase1", "telegraph", {
          from: playerId,
          to: recipient.id,
          ...(delivered.attachedProtocolId ? { attachedProtocolId: delivered.attachedProtocolId } : {}),
        });
      }
    }

    // Register one optional transfer per owned regiment independently of its main order.
    for (const transfer of sub.transfers ?? []) {
      const reg = state.regiments[transfer.regiment_id];
      if (reg?.owner === playerId && !transfersByRegiment.has(reg.id)) {
        transfersByRegiment.set(reg.id, transfer);
      }
    }

    // Register per-regiment orders, sticky rations, and turn-scoped accept_from
    for (const order of sub.orders) {
      const reg = state.regiments[order.regiment_id];
      if (!reg || reg.owner !== playerId) continue;
      if (registeredRegiments.has(reg.id)) continue;
      registeredRegiments.add(reg.id);
      if ("action" in order) ordersByRegiment.set(reg.id, order);
      if (order.adopt_protocol) protocolAdoptions.set(reg.id, order.adopt_protocol);
      if (order.change_uniform) uniformChanges.set(reg.id, order.change_uniform);
      if (order.ration !== undefined) {
        reg.ration = order.ration;
      }
      if (order.accept_from && order.accept_from.length > 0) {
        const normalized = new Set<string>();
        for (const rawU of order.accept_from) {
          const parsed = parseUniformLiteral(rawU);
          if (parsed) normalized.add(formatUniform(parsed));
        }
        acceptFromByRegiment.set(reg.id, normalized);
      }
    }
  }

  state.deliveredTelegraphs = deliveredTelegraphs;
  state.deliveredDispatches = deliveredDispatches;

  // --- Phase 1b: TRANSFERS ---
  // Validate all deliveries before changing any regiment, then settle all debits before credits.
  interface PendingTransfer {
    sender: Regiment;
    target: Regiment;
    soldiers: number;
    senderStrength: number;
    woolCost: number;
    resources: Inventory;
    merge: boolean;
  }

  const rejectTransfer = (senderId: string, reason: string, targetId?: string) => {
    emit("phase1b", "transfer_rejected", { senderId, ...(targetId ? { targetId } : {}), reason });
  };
  const approvedTransfers: PendingTransfer[] = [];

  for (const [regId, order] of transfersByRegiment) {
    const sender = state.regiments[regId]!;
    const soldiers = order.soldiers ?? 0;
    const ownTargetId = order.target_regiment_id;
    const uniformTarget = order.target_uniform;
    if (Boolean(ownTargetId) === Boolean(uniformTarget)) {
      rejectTransfer(regId, "invalid_target");
      continue;
    }

    let target: Regiment | undefined;
    if (ownTargetId) {
      const candidate = state.regiments[ownTargetId];
      if (candidate?.owner === sender.owner && candidate.id !== regId) {
        target = candidate;
      }
    } else if (uniformTarget) {
      const uniform = parseUniformLiteral(uniformTarget);
      const coord = order.target_coord ?? sender;
      const senderUniform = formatUniform(sender.uniform);
      if (uniform) {
        let largest = 0;
        let tied: Regiment[] = [];
        for (const candidate of Object.values(state.regiments)) {
          if (candidate.owner === sender.owner ||
              candidate.x !== coord.x || candidate.y !== coord.y ||
              !uniformsEqual(candidate.uniform, uniform) ||
              !acceptFromByRegiment.get(candidate.id)?.has(senderUniform)) continue;

          if (candidate.soldiers > largest) {
            largest = candidate.soldiers;
            tied = [candidate];
          } else if (candidate.soldiers === largest) {
            tied.push(candidate);
          }
        }
        if (tied.length) target = tied.length === 1 ? tied[0] : rng.pick(tied);
      }
    }

    if (!target || (order.target_coord &&
        (order.target_coord.x !== target.x || order.target_coord.y !== target.y))) {
      rejectTransfer(regId, "no_eligible_recipient", target?.id);
      continue;
    }

    const distance = Math.abs(sender.x - target.x) + Math.abs(sender.y - target.y);
    if (distance > 1 || (distance !== 0 && soldiers > 0)) {
      rejectTransfer(regId, soldiers > 0 ? "troops_require_same_tile" : "recipient_out_of_range", target.id);
      continue;
    }
    if (distance === 1 && isMoveBlocked(state, sender, target, sender.uniform.trim)) {
      rejectTransfer(regId, "active_wall", target.id);
      continue;
    }

    const merge = target.owner === sender.owner && soldiers === sender.soldiers;
    if (soldiers > sender.soldiers || (!merge && soldiers === sender.soldiers)) {
      rejectTransfer(regId, "sender_below_1_soldier", target.id);
      continue;
    }

    const woolCost = UNIFORM_WOOL_PER_COMPONENT * uniformDiffCount(sender.uniform, target.uniform) * soldiers;
    const resources: Inventory = merge
      ? { ...sender.inventory, wool: sender.inventory.wool - woolCost }
      : {
          stone: order.resources?.stone ?? 0,
          gold: order.resources?.gold ?? 0,
          grain: order.resources?.grain ?? 0,
          wool: order.resources?.wool ?? 0,
        };
    if (woolCost > sender.inventory.wool ||
        RESOURCE_TYPES.some(resource => resources[resource] > sender.inventory[resource] - (resource === "wool" ? woolCost : 0))) {
      rejectTransfer(regId, "insufficient_resources", target.id);
      continue;
    }

    approvedTransfers.push({ sender, target, soldiers, senderStrength: sender.strength, woolCost, resources, merge });
  }

  // A regiment committed to departing by merge is not an incoming destination this turn.
  // This also rejects merge chains and cycles without routing any resources or soldiers through them.
  const mergingDonors = new Set(approvedTransfers.filter(t => t.merge).map(t => t.sender.id));
  const deliveries = approvedTransfers.filter(t => {
    if (!mergingDonors.has(t.target.id)) return true;
    rejectTransfer(t.sender.id, "recipient_is_merging", t.target.id);
    return false;
  });

  const incoming = new Map<string, { soldiers: number; strengthTotal: number; resources: Inventory }>();
  for (const { sender, target, soldiers, senderStrength, woolCost, resources, merge } of deliveries) {
    sender.soldiers -= soldiers;
    for (const resource of RESOURCE_TYPES) sender.inventory[resource] -= resources[resource];
    sender.inventory.wool -= woolCost;

    const credit = incoming.get(target.id) ?? { soldiers: 0, strengthTotal: 0, resources: emptyInventory() };
    credit.soldiers += soldiers;
    credit.strengthTotal += soldiers * senderStrength;
    for (const resource of RESOURCE_TYPES) credit.resources[resource] += resources[resource];
    incoming.set(target.id, credit);

    if (merge) {
      delete state.regiments[sender.id];
      ordersByRegiment.delete(sender.id);
    }
    emit("phase1b", "transfer", {
      senderId: sender.id,
      targetId: target.id,
      soldiers,
      resources,
      woolCost,
      ...(merge ? { merged: true } : {}),
    });
  }

  // Only stock retained after outgoing transfers can pay for the day's remaining orders.
  const spendingStock = new Map(Object.values(state.regiments).map(reg => [reg.id, cloneInventory(reg.inventory)]));
  const spend = (reg: Regiment, resource: keyof Inventory, amount: number) => {
    reg.inventory[resource] -= amount;
    spendingStock.get(reg.id)![resource] -= amount;
  };

  for (const [id, credit] of incoming) {
    const target = state.regiments[id]!;
    if (credit.soldiers > 0) {
      target.strength = Math.floor(
        (target.soldiers * target.strength + credit.strengthTotal) / (target.soldiers + credit.soldiers),
      );
      target.soldiers += credit.soldiers;
    }
    addInventoryClamped(target.inventory, credit.resources, target.soldiers);
  }

  // Track action drain (applied in Phase 6) and last_actions (for Phase 7 Fog of War)
  const actionDrain = new Map<string, number>();
  const lastTurnActions: Record<string, string> = {};
  for (const [regId, order] of ordersByRegiment) {
    lastTurnActions[regId] = order.action;
    if (
      (order.action === "MOBILIZE" && order.dir !== "stay") ||
      order.action === "BREACH_WALL"
    ) {
      actionDrain.set(regId, -2);
    } else {
      actionDrain.set(regId, -1);
    }
  }

  // --- Phase 1c: Equip protocols for this turn's combat ---
  for (const [regId, order] of protocolAdoptions) {
    const reg = state.regiments[regId];
    if (!reg) continue;
    const player = state.players[reg.owner]!;
    const deduped = [...new Set(order.protocol_ids)];
    if (!deduped.every(id => player.knownProtocolIds.includes(id) && getLibraryProtocol(state, id))) {
      continue;
    }
    const fixedProtocols: Record<string, Protocol> = {};
    try {
      for (const { protocol_id: id, version } of order.fixed_versions ?? []) {
        if (!deduped.includes(id) || Object.hasOwn(fixedProtocols, id)) {
          throw new Error(`Fixed versions must identify distinct protocols in the loadout: ${id}`);
        }
        const pinned = reg.fixedProtocols?.[id];
        const available = pinned?.version === version ? pinned : getLibraryProtocol(prevState, id);
        if (!prevState.players[player.id]?.knownProtocolIds.includes(id) || available?.version !== version) {
          throw new Error(`Protocol ${id} version ${version} is not available to fix`);
        }
        fixedProtocols[id] = { ...available };
      }
      const protos = deduped.map(id => fixedProtocols[id] ?? getLibraryProtocol(state, id)!);
      validateCombinedLoadout(protos);
    } catch (err) {
      emit("phase1c", "adopt_protocol_rejected", { regimentId: reg.id, error: (err as Error).message });
      continue;
    }
    reg.protocolIds = deduped;
    if (Object.keys(fixedProtocols).length) reg.fixedProtocols = fixedProtocols;
    else delete reg.fixedProtocols;
    emit("phase1c", "adopt_protocol", {
      regimentId: reg.id,
      protocolIds: deduped,
      ...(order.fixed_versions?.length ? { fixedVersions: order.fixed_versions } : {}),
    });
  }

  // --- Phase 2: MOBILIZE -> BUILD_WALL -> BREACH_WALL ---
  const originSquares = new Map<string, Coord>();
  const triggeredCombatKeys = new Set<string>();

  // 2a. MOBILIZE (seeded random order + head-on edge-crossing interception)
  interface PendingMove {
    regId: string;
    from: Coord;
    to: Coord;
  }
  const pendingMoves: PendingMove[] = [];

  for (const [regId, order] of ordersByRegiment) {
    if (order.action !== "MOBILIZE") continue;
    const reg = state.regiments[regId];
    if (!reg) continue;
    if (order.dir === "stay") {
      triggeredCombatKeys.add(coordKey(reg.x, reg.y));
      emit("phase2a", "mobilize_stay", { regimentId: reg.id, coord: { x: reg.x, y: reg.y } });
      continue;
    }
    const dest = stepCoord(reg.x, reg.y, order.dir);
    if (!dest) continue;
    if (isMoveBlocked(state, { x: reg.x, y: reg.y }, dest, reg.uniform.trim)) {
      emit("phase2a", "mobilize_blocked", { regimentId: reg.id, dir: order.dir, reason: "active_wall" });
      continue;
    }
    pendingMoves.push({ regId: reg.id, from: { x: reg.x, y: reg.y }, to: dest });
  }

  rng.shuffle(pendingMoves);
  const cancelledMoves = new Set<string>();
  const processedMoves = new Set<string>();

  for (const move of pendingMoves) {
    if (cancelledMoves.has(move.regId)) continue;
    const reg = state.regiments[move.regId];
    if (!reg) continue;

    // Check head-on edge crossing with any unprocessed mover
    for (const other of pendingMoves) {
      if (other.regId === move.regId || processedMoves.has(other.regId) || cancelledMoves.has(other.regId)) {
        continue;
      }
      if (
        other.from.x === move.to.x &&
        other.from.y === move.to.y &&
        other.to.x === move.from.x &&
        other.to.y === move.from.y
      ) {
        cancelledMoves.add(other.regId);
        emit("phase2a", "head_on_interception", {
          interceptor: move.regId,
          intercepted: other.regId,
          coord: move.to,
        });
      }
    }

    originSquares.set(reg.id, { x: reg.x, y: reg.y });
    reg.x = move.to.x;
    reg.y = move.to.y;
    processedMoves.add(move.regId);
    triggeredCombatKeys.add(coordKey(reg.x, reg.y));
    emit("phase2a", "mobilize", { regimentId: reg.id, from: move.from, to: move.to });
  }

  // 2b. BUILD_WALL (directional rampart on current tile, keyed to the builder’s trim)
  for (const [regId, order] of ordersByRegiment) {
    if (order.action !== "BUILD_WALL") continue;
    const reg = state.regiments[regId];
    if (!reg) continue;
    const adj = stepCoord(reg.x, reg.y, order.edge);
    if (!adj) continue;
    const wk = wallKey({ x: reg.x, y: reg.y }, order.edge);
    const existing = state.walls[wk];
    if (existing?.hp && existing.owner !== reg.owner &&
        Object.values(state.regiments).some(other => other.owner !== reg.owner && other.x === reg.x && other.y === reg.y)) {
      emit("phase2b", "build_wall_rejected", { regimentId: reg.id, wall: wk, reason: "contested_wall" });
      continue;
    }
    const wall = existing && existing.hp > 0
      ? existing
      : { hp: 0, active: false, trimKey: reg.uniform.trim, owner: reg.owner };
    const mass = Math.max(1, Math.floor(reg.soldiers * WALL_MASS_MULTIPLIER * strMult(reg.strength)));
    const needed = Math.max(0, WALL_MAX_HP - wall.hp);
    const affordable = Math.floor(spendingStock.get(reg.id)!.stone / WALL_STONE_PER_HP);
    const capacity = wall.hp === 0 && affordable >= WALL_ACTIVE_HP
      ? Math.max(mass, WALL_ACTIVE_HP)
      : mass;
    const added = Math.min(capacity, needed, affordable);
    const rekeyed = wall.hp > 0 && (wall.trimKey !== reg.uniform.trim || wall.owner !== reg.owner);
    if (added > 0 || rekeyed) {
      spend(reg, "stone", added * WALL_STONE_PER_HP);
      wall.hp += added;
      wall.trimKey = reg.uniform.trim;
      wall.owner = reg.owner;
      if (wall.hp >= WALL_ACTIVE_HP) wall.active = true;
      state.walls[wk] = wall;
      emit("phase2b", "build_wall", {
        regimentId: reg.id,
        wall: wk,
        edge: order.edge,
        addedHp: added,
        hp: wall.hp,
        active: wall.active,
        trimKey: wall.trimKey,
        ...(rekeyed ? { rekeyed: true, owner: wall.owner } : {}),
      });
    }
  }

  // 2c. BREACH_WALL (defaults to opposing facing wall on neighbor's side, falling back to own wall; or explicit side: "own")
  for (const [regId, order] of ordersByRegiment) {
    if (order.action !== "BREACH_WALL") continue;
    const reg = state.regiments[regId];
    if (!reg) continue;
    const adj = stepCoord(reg.x, reg.y, order.edge);
    if (!adj) continue;
    const facingKey = wallKey(adj, oppositeDir(order.edge));
    const ownKey = wallKey({ x: reg.x, y: reg.y }, order.edge);
    let targetKey: string;
    if (order.side === "own") {
      targetKey = ownKey;
    } else if (state.walls[facingKey] && state.walls[facingKey]!.hp > 0) {
      targetKey = facingKey;
    } else {
      targetKey = ownKey;
    }
    const wall = state.walls[targetKey];
    if (!wall || wall.hp <= 0) continue;
    const dmg = Math.max(1, Math.floor(reg.soldiers * WALL_MASS_MULTIPLIER * strMult(reg.strength)));
    wall.hp = Math.max(0, wall.hp - dmg);
    if (wall.hp === 0) {
      wall.active = false;
      delete state.walls[targetKey];
    }
    emit("phase2c", "breach_wall", {
      regimentId: reg.id,
      wall: targetKey,
      edge: order.edge,
      damage: dmg,
      hp: wall.hp,
      active: wall.active,
    });
  }

  // --- Phase 4: COMBAT & Phase 4b Follow-Up Combats ---
  const combatReceipts: CombatReceipt[] = [];
  const harvestBlockedRegimentIds = new Set<string>();
  const visitedRetreats = new Map<string, Set<string>>();

  const parseSortedCoords = (keys: Iterable<string>): Coord[] => {
    const unique = [...new Set(keys)];
    const coords = unique.map(k => {
      const [xs, ys] = k.split(",");
      return { x: Number(xs), y: Number(ys) };
    });
    coords.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
    return coords;
  };

  const recordCombat = (result: NonNullable<ReturnType<typeof resolveCombatSquare>>) => {
    combatReceipts.push(result.receipt);
    for (const id of result.harvestBlockedRegimentIds) harvestBlockedRegimentIds.add(id);
    for (const [id, lost] of result.resourcesLost) {
      const stock = spendingStock.get(id)!;
      for (const resource of RESOURCE_TYPES) stock[resource] = Math.max(0, stock[resource] - lost[resource]);
    }
  };

  let followUpKeys = new Set<string>();
  for (const coord of parseSortedCoords(triggeredCombatKeys)) {
    const res = resolveCombatSquare(state, coord, false, rng, originSquares, visitedRetreats);
    if (res) {
      recordCombat(res);
      emit("phase4", "combat", { coord, isFollowUp: false, rounds: res.receipt.rounds.length });
      for (const fc of res.followUpCoords) {
        followUpKeys.add(coordKey(fc.x, fc.y));
      }
    }
  }

  // Phase 4b follow-up pass
  let safetyCounter = 0;
  while (followUpKeys.size > 0 && safetyCounter < 100) {
    safetyCounter++;
    const currentBatch = parseSortedCoords(followUpKeys);
    followUpKeys = new Set<string>();
    for (const coord of currentBatch) {
      const res = resolveCombatSquare(state, coord, true, rng, originSquares, visitedRetreats);
      if (res) {
        recordCombat(res);
        emit("phase4b", "combat_followup", { coord, isFollowUp: true, rounds: res.receipt.rounds.length });
        for (const fc of res.followUpCoords) {
          followUpKeys.add(coordKey(fc.x, fc.y));
        }
      }
    }
  }

  // Evaluate siege control after all combat, before Phase 5 actions and upkeep.
  for (const tile of state.board) {
    if (!tile.capitalOwner) continue;
    const regsHere = Object.values(state.regiments).filter(
      r => r.soldiers > 0 && r.x === tile.x && r.y === tile.y,
    );
    const ownerPresent = regsHere.some(r => r.owner === tile.capitalOwner);
    if (ownerPresent && tile.capitalCaptured) {
      tile.capitalController = tile.capitalOwner;
      tile.capitalCaptured = false;
      emit("phase4", "capital_reclaimed", {
        coord: { x: tile.x, y: tile.y },
        capitalOwner: tile.capitalOwner,
      });
    }
    if (ownerPresent || regsHere.length === 0 || regsHere.some(r => r.owner === tile.capitalController)) {
      tile.capitalSiegeDays = 0;
      delete tile.capitalSiegeAttacker;
      continue;
    }

    // Tally non-owner soldiers by player
    const soldiersByPlayer = new Map<string, number>();
    for (const r of regsHere) {
      soldiersByPlayer.set(r.owner, (soldiersByPlayer.get(r.owner) ?? 0) + r.soldiers);
    }

    let maxSoldiers = -1;
    let tied: string[] = [];
    for (const [pid, count] of soldiersByPlayer) {
      if (count > maxSoldiers) {
        maxSoldiers = count;
        tied = [pid];
      } else if (count === maxSoldiers) {
        tied.push(pid);
      }
    }
    const incumbent = tile.capitalSiegeAttacker;
    const attacker = incumbent && tied.includes(incumbent)
      ? incumbent
      : tied.length === 1 ? tied[0]! : rng.pick(tied);
    const siegeDays = attacker === incumbent ? (tile.capitalSiegeDays ?? 0) + 1 : 1;
    tile.capitalSiegeAttacker = attacker;
    tile.capitalSiegeDays = siegeDays;
    if (siegeDays < CAPITAL_SIEGE_DAYS) {
      emit("phase4", "capital_siege", {
        coord: { x: tile.x, y: tile.y },
        capitalOwner: tile.capitalOwner,
        attacker,
        siegeDays,
        requiredDays: CAPITAL_SIEGE_DAYS,
      });
      continue;
    }
    tile.capitalCaptured = true;
    tile.capitalController = attacker;
    tile.capitalSiegeDays = 0;
    delete tile.capitalSiegeAttacker;
    state.players[attacker]!.capitalsCaptured += 1;
    emit("phase4", "capital_captured", {
      coord: { x: tile.x, y: tile.y },
      capitalOwner: tile.capitalOwner,
      capturedBy: attacker,
    });
  }

  // --- Phase 5: ECONOMY & PROTOCOLS ---
  // Redye survivors before recruiting or splitting. Movement, transfers, and combat used the old uniform.
  for (const [regId, nextUniform] of uniformChanges) {
    const reg = state.regiments[regId];
    if (!reg) continue;
    const diff = uniformDiffCount(reg.uniform, nextUniform);
    const cost = diff * UNIFORM_WOOL_PER_COMPONENT * reg.soldiers;
    if (diff === 0 || spendingStock.get(regId)!.wool < cost) continue;
    spend(reg, "wool", cost);
    reg.uniform = { ...nextUniform };
    emit("phase5", "change_uniform", { regimentId: reg.id, uniform: formatUniform(reg.uniform), cost });
  }

  const sortedOrderIds = [...ordersByRegiment.keys()].sort();
  for (const regId of sortedOrderIds) {
    const reg = state.regiments[regId];
    if (!reg || reg.soldiers <= 0) continue;
    const order = ordersByRegiment.get(regId)!;
    const player = state.players[reg.owner]!;
    const stock = spendingStock.get(regId)!;

    switch (order.action) {
      case "RECRUIT": {
        const tile = getTile(state, reg.x, reg.y);
        if (!tile.capitalOwner) {
          emit("phase5", "recruit_rejected", { regimentId: reg.id, reason: "not_on_capital" });
          break;
        }
        if ((tile.capitalController ?? tile.capitalOwner) !== reg.owner) {
          emit("phase5", "recruit_rejected", { regimentId: reg.id, reason: "capital_not_controlled" });
          break;
        }
        const count = Math.min(order.count, RECRUIT_MAX_PER_TURN);
        if (count < 1) break;
        const cost = count * RECRUIT_GOLD_COST;
        if (stock.gold < cost) {
          emit("phase5", "recruit_rejected", { regimentId: reg.id, reason: "insufficient_spending_stock" });
          break;
        }
        spend(reg, "gold", cost);
        reg.strength = weightedAverageStrength(reg.soldiers, reg.strength, count, 10);
        reg.soldiers += count;
        emit("phase5", "recruit", { regimentId: reg.id, count, cost, soldiers: reg.soldiers, strength: reg.strength });
        break;
      }

      case "SPLIT": {
        const ownCount = Object.values(state.regiments).filter(r => r.owner === reg.owner && r.soldiers > 0).length;
        if (
          ownCount < MAX_REGIMENTS &&
          stock.gold >= SPLIT_GOLD_COST &&
          order.soldiers >= 1 &&
          reg.soldiers - order.soldiers >= 1
        ) {
          spend(reg, "gold", SPLIT_GOLD_COST);
          const moveRes = emptyInventory();
          for (const r of RESOURCE_TYPES) {
            const req = order.resources?.[r] ?? 0;
            const amt = Math.min(req, stock[r]);
            moveRes[r] = amt;
            spend(reg, r, amt);
          }
          reg.soldiers -= order.soldiers;

          const seq = state.nextRegimentSeq[reg.owner] ?? 2;
          state.nextRegimentSeq[reg.owner] = seq + 1;
          const newId = `${reg.owner}_reg_${seq}`;
          const newInv = emptyInventory();
          addInventoryClamped(newInv, moveRes, order.soldiers);

          state.regiments[newId] = {
            id: newId,
            owner: reg.owner,
            x: reg.x,
            y: reg.y,
            soldiers: order.soldiers,
            strength: reg.strength,
            ration: reg.ration,
            uniform: { ...reg.uniform },
            inventory: newInv,
            protocolIds: [...reg.protocolIds],
            ...(reg.fixedProtocols ? { fixedProtocols: { ...reg.fixedProtocols } } : {}),
          };
          if (harvestBlockedRegimentIds.has(reg.id)) harvestBlockedRegimentIds.add(newId);
          emit("phase5", "split", { parentId: reg.id, childId: newId, soldiers: order.soldiers });
        }
        break;
      }

      case "DRAFT_PROTOCOL": {
        if (stock.gold < DRAFT_PROTOCOL_GOLD || stock.wool < DRAFT_PROTOCOL_WOOL) break;
        const tiers = normalizeTiers(order.tiers);
        try {
          validateSingleProtocolTiers(tiers);
        } catch (err) {
          emit("phase5", "draft_protocol_rejected", { regimentId: reg.id, error: (err as Error).message });
          break;
        }
        spend(reg, "gold", DRAFT_PROTOCOL_GOLD);
        spend(reg, "wool", DRAFT_PROTOCOL_WOOL);
        const protoId = `proto_${state.nextProtocolSeq++}`;
        const proto: Protocol = {
          id: protoId,
          name: order.name,
          author: player.id,
          version: 1,
          ...tiers,
        };
        state.protocols[protoId] = proto;
        player.knownProtocolIds.push(protoId);
        emit("phase5", "draft_protocol", { regimentId: reg.id, protocolId: protoId, name: proto.name });
        break;
      }

      case "PATCH_PROTOCOL": {
        const existing = state.protocols[order.protocol_id];
        if (!existing || existing.author !== player.id) break;
        if (stock.gold < PATCH_PROTOCOL_GOLD || stock.wool < PATCH_PROTOCOL_WOOL) break;
        const tiers = normalizeTiers(order.tiers);
        try {
          validateSingleProtocolTiers(tiers);
        } catch (err) {
          emit("phase5", "patch_protocol_rejected", { regimentId: reg.id, error: (err as Error).message });
          break;
        }
        spend(reg, "gold", PATCH_PROTOCOL_GOLD);
        spend(reg, "wool", PATCH_PROTOCOL_WOOL);
        existing.version += 1;
        existing.retreat = tiers.retreat;
        existing.stand_down = tiers.stand_down;
        existing.focus = tiers.focus;
        existing.attack = tiers.attack;
        emit("phase5", "patch_protocol", { regimentId: reg.id, protocolId: existing.id, version: existing.version });
        break;
      }

      default:
        break;
    }
  }

  // Phase 6a: Passive harvest on end-of-turn squares, before upkeep.
  const harvestersByTile = new Map<string, { coord: Coord; regiments: Regiment[] }>();
  for (const reg of Object.values(state.regiments)) {
    if (reg.soldiers <= 0 || harvestBlockedRegimentIds.has(reg.id)) continue;
    const key = coordKey(reg.x, reg.y);
    const group = harvestersByTile.get(key) ?? { coord: { x: reg.x, y: reg.y }, regiments: [] };
    group.regiments.push(reg);
    harvestersByTile.set(key, group);
  }

  for (const { coord, regiments } of harvestersByTile.values()) {
    const tile = getTile(state, coord.x, coord.y);
    const resource = TERRAIN_TO_RESOURCE[tile.terrain];
    if (tile.capitalOwner || !resource || tile.supply <= 0) continue;

    const rawGains = regiments.map(reg => ({
      reg,
      gain: Math.min(
        tile.supply,
        Math.floor(reg.soldiers * BASE_HARVEST_YIELD * strMult(reg.strength) * (tile.supply / tile.maxSupply)),
      ),
    }));
    const totalRaw = rawGains.reduce((s, g) => s + g.gain, 0);
    if (totalRaw <= 0) continue;

    const scale = totalRaw > tile.supply ? tile.supply / totalRaw : 1;
    let totalTaken = 0;
    for (const { reg, gain } of rawGains) {
      const actual = Math.floor(gain * scale);
      if (actual <= 0) continue;
      totalTaken += actual;
      const incoming = emptyInventory();
      incoming[resource] = actual;
      const added = addInventoryClamped(reg.inventory, incoming, reg.soldiers);
      emit("phase6", "harvest", { regimentId: reg.id, coord: { x: tile.x, y: tile.y }, resource, extracted: actual, stored: added[resource] });
    }
    tile.supply = Math.max(0, tile.supply - totalTaken);
  }

  // Phase 6b: Rations, recovery, action drain, and starvation desertion.
  for (const reg of Object.values(state.regiments)) {
    if (reg.soldiers <= 0) continue;
    const drain = actionDrain.get(reg.id) ?? 0;
    const order = ordersByRegiment.get(reg.id);

    let paidTier = 0;
    for (let tier = reg.ration; tier >= 1; tier--) {
      if (reg.inventory.grain >= tier * reg.soldiers) {
        paidTier = tier;
        break;
      }
    }

    if (paidTier >= 1) {
      reg.inventory.grain -= paidTier * reg.soldiers;
      const recovery = order?.action === "RECOVER" ? paidTier * 2 : paidTier;
      reg.strength = clamp(reg.strength + drain + recovery, 0, 10);
    } else {
      const wasZero = reg.strength === 0;
      reg.strength = clamp(reg.strength + drain - 1, 0, 10);
      if (wasZero) {
        const deserted = Math.max(1, Math.floor(reg.soldiers * STARVATION_DESERTION_RATE));
        reg.soldiers = Math.max(0, reg.soldiers - deserted);
        emit("phase6", "starvation_desertion", { regimentId: reg.id, deserted, remaining: reg.soldiers });
      } else {
        emit("phase6", "starvation", { regimentId: reg.id, strength: reg.strength });
      }
    }
  }

  for (const [id, reg] of Object.entries(state.regiments)) {
    if (reg.soldiers <= 0) delete state.regiments[id];
  }
  checkEliminations(state);

  // --- Phase 7: End-of-Turn Intel ---
  state.lastTurnCombatReceipts = combatReceipts;
  state.lastTurnActions = lastTurnActions;

  // --- Phase 8: Campaign End Check (<= 2 Survivors or Day 25) ---
  const alivePlayers = Object.values(state.players).filter(p => p.alive);
  if (alivePlayers.length <= MAX_SURVIVORS_TO_ADVANCE || state.day >= MAX_DAYS) {
    state.finished = true;
    state.endedReason = alivePlayers.length <= MAX_SURVIVORS_TO_ADVANCE ? "survivors" : "day_limit";
    state.finalRankings = computeFinalRankings(state, rng);
    emit("phase8", "campaign_ended", {
      reason: state.endedReason,
      rankings: state.finalRankings,
    });
  } else {
    state.day += 1;
  }

  state.rng = rng.snapshot();
  return { nextState: state, events };
}

export function computeFinalRankings(state: GameState, rng: Rng): PlayerRanking[] {
  const tieOrder = new Map<string, number>();
  for (const id of state.playerOrder) {
    tieOrder.set(id, rng.next());
  }

  const rows = state.playerOrder.map(id => {
    const p = state.players[id]!;
    const regs = Object.values(state.regiments).filter(r => r.owner === id && r.soldiers > 0);
    const survivingSoldiers = regs.reduce((s, r) => s + r.soldiers, 0);
    const carriedResources = regs.reduce((s, r) => s + totalInventory(r.inventory), 0);
    const caps = p.capitalsCaptured ?? 0;
    const score = p.kills;
    return {
      playerId: p.id,
      name: p.name,
      color: p.color,
      alive: p.alive,
      score,
      kills: p.kills,
      capitalsCaptured: caps,
      survivingSoldiers,
      carriedResources,
      activeRegiments: regs.length,
      tie: tieOrder.get(id) ?? 0,
    };
  });

  rows.sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.score !== b.score) return b.score - a.score;
    if (a.survivingSoldiers !== b.survivingSoldiers) return b.survivingSoldiers - a.survivingSoldiers;
    if (a.carriedResources !== b.carriedResources) return b.carriedResources - a.carriedResources;
    if (a.activeRegiments !== b.activeRegiments) return b.activeRegiments - a.activeRegiments;
    return b.tie - a.tie;
  });

  // Endgame Shot Clock: if <= 2 players remain alive, up to 2 advance;
  // if 3+ players survive to Day 25, only Rank #1 advances.
  const aliveTotal = rows.filter(r => r.alive).length;
  const slotsAvailable = aliveTotal <= MAX_SURVIVORS_TO_ADVANCE ? MAX_SURVIVORS_TO_ADVANCE : 1;

  let advancedCount = 0;
  return rows.map((row, idx) => {
    const advances = row.alive && advancedCount < slotsAvailable;
    if (advances) advancedCount++;
    return {
      rank: idx + 1,
      playerId: row.playerId,
      name: row.name,
      color: row.color,
      alive: row.alive,
      score: row.score,
      kills: row.kills,
      capitalsCaptured: row.capitalsCaptured,
      survivingSoldiers: row.survivingSoldiers,
      carriedResources: row.carriedResources,
      activeRegiments: row.activeRegiments,
      advances,
    };
  });
}

// Keep unused-import lint clean if GRID_SIZE is referenced elsewhere
export { GRID_SIZE, cloneInventory };
