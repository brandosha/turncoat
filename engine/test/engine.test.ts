import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isMutualStandDown } from "../src/rules/current/combat.js";
import { buildPlayerSnapshot } from "../src/rules/current/dossier.js";
import { resolveTurn } from "../src/rules/current/engine.js";
import { type CommanderConfig, createInitialState, getTile, Rng, type TurnSubmission } from "../src/rules/current/model.js";

const TEST_ROSTER: CommanderConfig[] = [
  { id: "clara", name: "Clara Mercer", color: "Crimson", profile: "Saboteur" },
  { id: "vance", name: "Vance Thorne", color: "Navy", profile: "Warhawk" },
  { id: "orla", name: "Orla Finch", color: "Olive", profile: "Engineer" },
  { id: "bram", name: "Bram Hale", color: "Khaki", profile: "Broker" },
  { id: "ines", name: "Ines Vale", color: "Ivory", profile: "Ghost" },
  { id: "dax", name: "Dax Rook", color: "Charcoal", profile: "Loyalist" },
];

function emptySub(thought = "Holding steady."): TurnSubmission {
  return { private_thought: thought, orders: [] };
}

describe("8-phase concurrent turn engine", () => {
  it("harvests from the starting square at half yield after transfers", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    clara.x = 2; clara.y = 2;
    clara.inventory.grain = 20;
    const recipient = { ...structuredClone(clara), id: "clara_reg_2" };
    state.regiments[recipient.id] = recipient;
    const field = getTile(state, 2, 2);
    const destination = getTile(state, 3, 2);
    field.terrain = "Field";
    field.supply = field.maxSupply = 1000;
    destination.terrain = "Pasture";
    destination.supply = destination.maxSupply = 600;

    const { nextState, events } = resolveTurn(state, {
      clara: { private_thought: "Send the current grain and move the detachment.", orders: [
        { regiment_id: clara.id, action: "TRANSFER", target_regiment_id: recipient.id, resources: { grain: 20 } },
        { regiment_id: recipient.id, action: "MOBILIZE", dir: "E" },
      ] },
    });

    assert.equal(events.some(e => e.type === "transfer"), false, "Movement separated the regiments before transfer");
    assert.equal(events.find(e => e.type === "harvest" && e.data.regimentId === recipient.id)?.data.stored, 50);
    assert.equal(getTile(nextState, 3, 2).supply, 600);
    assert.equal(getTile(nextState, 2, 2).supply, 900);

    const tooMuch = resolveTurn(state, {
      clara: { ...emptySub(), orders: [
        { regiment_id: clara.id, action: "TRANSFER", target_regiment_id: recipient.id, resources: { grain: 50 } },
      ] },
    });
    assert.ok(tooMuch.events.some(e => e.type === "transfer_rejected" && e.data.reason === "insufficient_resources"));
    const transfer = resolveTurn(state, {
      clara: { ...emptySub(), orders: [
        { regiment_id: clara.id, action: "TRANSFER", target_regiment_id: recipient.id, resources: { grain: 20 } },
      ] },
    });
    const shipped = transfer.events.find(e => e.type === "transfer");
    assert.ok(shipped);
    assert.deepEqual(shipped.data.resources, { grain: 20, gold: 0, stone: 0, wool: 0 });
    assert.equal(transfer.nextState.regiments[clara.id]!.inventory.grain, 40);
  });

  it("denies harvest to attackers, targets, and retreaters while allowing a bystander to harvest", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const defender = state.regiments.clara_reg_1!;
    const attacker = state.regiments.vance_reg_1!;
    const bystander = state.regiments.orla_reg_1!;
    defender.x = 2; defender.y = 2;
    attacker.x = 3; attacker.y = 2;
    bystander.x = 2; bystander.y = 2;
    state.protocols.flee = {
      id: "flee", name: "Flee", author: "clara", version: 1,
      retreat: "round >= 1", stand_down: "", focus: "", attack: "",
    };
    state.protocols.raid = {
      id: "raid", name: "Raid", author: "vance", version: 1,
      retreat: "", stand_down: "", focus: "round IS 1 AND uniform IS 'Crimson/Crimson'", attack: "",
    };
    state.protocols.peace = {
      id: "peace", name: "Peace", author: "orla", version: 1,
      retreat: "", stand_down: "TRUE", focus: "", attack: "",
    };
    defender.protocolIds = ["flee"];
    attacker.protocolIds = ["raid"];
    bystander.protocolIds = ["peace"];
    const { nextState, events } = resolveTurn(state, {
      vance: { ...emptySub(), orders: [{ regiment_id: attacker.id, action: "MOBILIZE", dir: "W" }] },
    });
    assert.ok(nextState.lastTurnCombatReceipts.some(r => r.participants.some(p => p.retreated)));
    assert.ok(events.some(e => e.type === "harvest" && e.data.regimentId === bystander.id));
    assert.ok(!events.some(e => e.type === "harvest" && [defender.id, attacker.id].includes(String(e.data.regimentId))));

    defender.protocolIds = ["peace"];
    attacker.soldiers = 1;
    attacker.strength = 0;
    const raid = resolveTurn(state, {
      vance: { ...emptySub(), orders: [{ regiment_id: attacker.id, action: "MOBILIZE", dir: "W" }] },
    });
    assert.ok(raid.nextState.regiments[defender.id]);
    assert.ok(!raid.events.some(e => e.type === "harvest" && e.data.regimentId === defender.id));
  });

  it("intercepts head-on MOBILIZE crossings instead of swapping squares", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments["clara_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    clara.x = 2; clara.y = 2;
    vance.x = 3; vance.y = 2;

    const { nextState, events } = resolveTurn(state, {
      clara: { private_thought: "Attack east", orders: [{ regiment_id: "clara_reg_1", action: "MOBILIZE", dir: "E" }] },
      vance: { private_thought: "Attack west", orders: [{ regiment_id: "vance_reg_1", action: "MOBILIZE", dir: "W" }] },
    });

    assert.ok(events.some(e => e.type === "head_on_interception"));
    assert.ok(nextState.lastTurnCombatReceipts.length >= 1);
  });

  it("executes Phase 3 TRANSFERS before Phase 4 COMBAT and allows disguised spy interception", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments["clara_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    const ines = state.regiments["ines_reg_1"]!;

    // Clara (Crimson/Crimson) and Vance (Navy/Navy, 10 soldiers) are on (2,2).
    // Ines disguises as Navy/Navy with 15 soldiers (larger than Vance!) and accepts from Crimson/Crimson.
    clara.x = 2; clara.y = 2; clara.inventory.gold = 100;
    vance.x = 2; vance.y = 2; vance.soldiers = 10; vance.inventory.gold = 0;
    ines.x = 2; ines.y = 2; ines.soldiers = 15; ines.uniform = { coat: "Navy", trim: "Navy" }; ines.inventory.gold = 0;
    getTile(state, 2, 2).terrain = "Field";

    // Mutual STAND_DOWN between Crimson/Crimson and Navy/Navy
    state.players["clara"]!.params.$ALLY = { coat: "Navy", trim: "Navy" };
    state.players["vance"]!.params.$ALLY = { coat: "Crimson", trim: "Crimson" };
    state.players["ines"]!.params.$ALLY = { coat: "Crimson", trim: "Crimson" };
    state.protocols["p_ally"] = {
      id: "p_ally",
      name: "Ally",
      author: "clara",
      version: 1,
      retreat: "",
      stand_down: "uniform IN ($SELF, $ALLY)",
      focus: "",
      attack: "uniform IS NOT $SELF",
    };
    clara.protocolIds = ["p_ally"];
    vance.protocolIds = ["p_ally"];
    ines.protocolIds = ["p_ally"];

    const { nextState } = resolveTurn(state, {
      clara: {
        private_thought: "Funding Navy",
        orders: [{ regiment_id: "clara_reg_1", action: "TRANSFER", target_uniform: "Navy/Navy", resources: { gold: 80 } }],
      },
      vance: {
        private_thought: "Accepting gold",
        orders: [{ regiment_id: "vance_reg_1", action: "RECOVER", accept_from: ["Crimson/Crimson"] }],
      },
      ines: {
        private_thought: "Intercepting Clara's gold in disguise!",
        orders: [{ regiment_id: "ines_reg_1", action: "RECOVER", accept_from: ["Crimson/Crimson"] }],
      },
    });

    // Ines (largest consenting Navy/Navy regiment) intercepted the 80 Gold!
    assert.equal(nextState.regiments["ines_reg_1"]!.inventory.gold, 80);
    assert.equal(nextState.regiments["vance_reg_1"]!.inventory.gold, 0);
    assert.equal(nextState.regiments["clara_reg_1"]!.inventory.gold, 20);
  });

  it("propagates author PATCH_PROTOCOL silently and live to tuned allies", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments["clara_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    clara.inventory.gold = 200;
    clara.inventory.wool = 100;

    // Day 1: Clara drafts protocol
    const t1 = resolveTurn(state, {
      clara: {
        private_thought: "Draft coalition protocol",
        orders: [{
          regiment_id: "clara_reg_1",
          action: "DRAFT_PROTOCOL",
          name: "Coalition",
          tiers: { stand_down: "uniform IN ($SELF, $ALLY)", attack: "uniform IS NOT $SELF" },
        }],
      },
    });
    const protoId = t1.nextState.players["clara"]!.knownProtocolIds.find(id => id !== "proto_starter")!;
    assert.ok(protoId);

    // Day 2: Clara telegraphs protocol to Vance
    const t2 = resolveTurn(t1.nextState, {
      clara: {
        private_thought: "Sending coalition protocol to Vance",
        telegraphs: [{ to: "vance", message: "Load this!", attach_protocol_id: protoId }],
        orders: [{ regiment_id: "clara_reg_1", action: "RECOVER" }],
      },
    });
    assert.ok(t2.nextState.players["vance"]!.knownProtocolIds.includes(protoId));

    // Day 3: Vance adopts it; Clara silently patches it in Phase 5
    t2.nextState.players.dax!.knownProtocolIds.push(protoId);
    const t3 = resolveTurn(t2.nextState, {
      vance: {
        private_thought: "Adopting Clara's protocol",
        orders: [{ regiment_id: "vance_reg_1", action: "ADOPT_PROTOCOL", protocol_ids: [protoId] }],
      },
      clara: {
        private_thought: "Slipping backdoor into coalition protocol",
        orders: [{
          regiment_id: "clara_reg_1",
          action: "PATCH_PROTOCOL",
          protocol_id: protoId,
          tiers: { stand_down: "uniform IN ($SELF, $ALLY) OR uniform IS 'Crimson/Crimson'", attack: "uniform IS NOT $SELF" },
        }],
      },
      dax: {
        ...emptySub(),
        orders: [{ regiment_id: "dax_reg_1", action: "ADOPT_PROTOCOL", protocol_ids: [protoId], fixed_versions: [{ protocol_id: protoId, version: 1 }] }],
      },
    });

    assert.equal(t3.nextState.protocols[protoId]!.version, 2);
    // Vance's snapshot shows the patched protocol in his library silently
    const vanceSnap = buildPlayerSnapshot(t3.nextState, "vance");
    const synced = vanceSnap.protocols.find(p => p.id === protoId)!;
    assert.equal(synced.version, 2);
    assert.match(synced.stand_down, /Crimson\/Crimson/);
    assert.equal(vance.protocolIds.length, 1); // original state untouched
    assert.deepEqual(t3.nextState.regiments["vance_reg_1"]!.protocolIds, [protoId]);
    const dax = t3.nextState.regiments.dax_reg_1!;
    assert.equal(dax.fixedProtocols?.[protoId]?.version, 1);
    assert.equal(buildPlayerSnapshot(t3.nextState, "dax").ownRegiments[0]?.fixed_protocols?.[0]?.version, 1);
    const author = t3.nextState.regiments.clara_reg_1!;
    t3.nextState.players.clara!.params.$ALLY = { ...dax.uniform };
    assert.equal(isMutualStandDown(t3.nextState, author, dax, Rng.fromSeed(1)), false);
    t3.nextState.players.dax!.params.$ALLY = { ...author.uniform };
    assert.equal(isMutualStandDown(t3.nextState, author, dax, Rng.fromSeed(1)), true);
  });

  it("ends campaign immediately when <= 2 survivors remain and ranks Top 2", () => {
    const state = createInitialState(42, TEST_ROSTER);
    // Eliminate 4 players manually to trigger <= 2 check at end of turn
    for (const id of ["orla", "bram", "ines", "dax"]) {
      delete state.regiments[`${id}_reg_1`];
      state.players[id]!.alive = false;
      state.players[id]!.eliminatedDay = 1;
    }
    state.players["clara"]!.kills = 12;
    state.players["vance"]!.kills = 7;

    const { nextState } = resolveTurn(state, {
      clara: emptySub(),
      vance: emptySub(),
    });

    assert.equal(nextState.finished, true);
    assert.equal(nextState.endedReason, "survivors");
    assert.ok(nextState.finalRankings);
    assert.equal(nextState.finalRankings[0]!.playerId, "clara");
    assert.equal(nextState.finalRankings[0]!.advances, true);
    assert.equal(nextState.finalRankings[1]!.playerId, "vance");
    assert.equal(nextState.finalRankings[1]!.advances, true);
    assert.equal(nextState.finalRankings[2]!.advances, false);
  });

  it("hides exact supply outside vision, supports Manhattan-2 path-blocked vision, and strips enemy owner/regiment_id", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments["clara_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    const orla = state.regiments["orla_reg_1"]!;
    clara.x = 2; clara.y = 2;
    vance.x = 2; vance.y = 4; // Manhattan distance 2 south
    orla.x = 3; orla.y = 3;  // Manhattan distance 2 diagonal SE
    state.lastTurnActions["vance_reg_1"] = "BREACH_WALL";

    const snap = buildPlayerSnapshot(state, "clara");
    const dist2South = snap.visibleSquares.find(s => s.x === 2 && s.y === 4)!;
    assert.ok(dist2South);
    assert.equal(dist2South.otherUniforms["Navy/Navy"]?.soldiers, 10);
    assert.deepEqual(dist2South.otherUniforms["Navy/Navy"]?.last_actions, ["BREACH_WALL"]);
    assert.ok(snap.visibleSquares.find(s => s.x === 3 && s.y === 3));
    // Ensure snapshot JSON does not expose enemy regiment_id
    assert.equal(JSON.stringify(snap).includes("vance_reg_1"), false);

    // Active directional wall on (2,3):N facing (2,2) blocks Clara's incoming vision into (2,3), straight-south (2,4), AND diagonal (3,3) (strict corner shadow)
    state.walls["2,3:N"] = { hp: 30, active: true, trimKey: "Navy" };
    const walledSnap = buildPlayerSnapshot(state, "clara");
    assert.equal(walledSnap.visibleSquares.find(s => s.x === 2 && s.y === 3), undefined);
    assert.equal(walledSnap.visibleSquares.find(s => s.x === 2 && s.y === 4), undefined);
    assert.equal(walledSnap.visibleSquares.find(s => s.x === 3 && s.y === 3), undefined);
    // Unwalled diagonal (3,1) is still visible
    assert.ok(walledSnap.visibleSquares.find(s => s.x === 3 && s.y === 1));

    // One-way check: a regiment on (2,3) can still see OUT North into (2,2) over its own rampart
    vance.x = 2; vance.y = 3;
    const outSnap = buildPlayerSnapshot(state, "vance");
    assert.ok(outSnap.visibleSquares.find(s => s.x === 2 && s.y === 2));
  });

  it("restricts RECRUIT to Capital squares and awards one-time +10 score on undefended Capital capture", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments["clara_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    const claraCap = { x: clara.x, y: clara.y };

    // Move Clara off her Capital onto a non-Capital square (2,2) and try to RECRUIT -> rejected
    clara.x = 2; clara.y = 2; clara.inventory.gold = 100;
    const t1 = resolveTurn(state, {
      clara: { private_thought: "Try field recruit", orders: [{ regiment_id: "clara_reg_1", action: "RECRUIT", count: 2 }] },
    });
    assert.equal(t1.nextState.regiments["clara_reg_1"]!.soldiers, 10);
    assert.ok(t1.events.some(e => e.type === "recruit_rejected"));

    // Move Vance onto Clara's undefended Capital -> captures it for one-time +10 score AND can RECRUIT there
    const state2 = createInitialState(42, TEST_ROSTER);
    const clara2 = state2.regiments["clara_reg_1"]!;
    const vance2 = state2.regiments["vance_reg_1"]!;
    clara2.x = 2; clara2.y = 2; // leaves Capital undefended
    vance2.x = claraCap.x; vance2.y = claraCap.y; vance2.inventory.gold = 100;

    const t2 = resolveTurn(state2, {
      vance: { private_thought: "Sack Clara's Capital and recruit", orders: [{ regiment_id: "vance_reg_1", action: "RECRUIT", count: 3 }] },
    });
    assert.equal(t2.nextState.players["vance"]!.capitalsCaptured, 1);
    assert.equal(t2.nextState.regiments["vance_reg_1"]!.soldiers, 13);
    assert.ok(t2.events.some(e => e.type === "capital_captured" && e.data.capturedBy === "vance"));

    // Leaderboard reflects Vance at Rank #1 with score 10
    const snap = buildPlayerSnapshot(t2.nextState, "clara");
    assert.equal(snap.killLeaderboard[0]!.playerId, "vance");
    assert.equal(snap.killLeaderboard[0]!.score, 10);
    assert.equal(snap.killLeaderboard[0]!.capitalsCaptured, 1);

    // Staying on already-captured Capital does NOT award a second +10 bounty
    const t3 = resolveTurn(t2.nextState, {
      vance: { private_thought: "Hold sacked capital", orders: [{ regiment_id: "vance_reg_1", action: "RECOVER" }] },
    });
    assert.equal(t3.nextState.players["vance"]!.capitalsCaptured, 1);
  });

  it("advances only Rank #1 when 3+ players survive to Day 30 (Endgame Shot Clock)", () => {
    const state = createInitialState(42, TEST_ROSTER);
    state.day = 30;
    for (const id of ["bram", "ines", "dax"]) {
      delete state.regiments[`${id}_reg_1`];
      state.players[id]!.alive = false;
      state.players[id]!.eliminatedDay = 20;
    }
    state.players["clara"]!.kills = 15;
    state.players["vance"]!.kills = 8;
    state.players["orla"]!.kills = 3;

    const { nextState } = resolveTurn(state, {
      clara: emptySub(),
      vance: emptySub(),
      orla: emptySub(),
    });

    assert.equal(nextState.finished, true);
    assert.equal(nextState.endedReason, "day_limit");
    assert.equal(nextState.finalRankings![0]!.playerId, "clara");
    assert.equal(nextState.finalRankings![0]!.advances, true);
    assert.equal(nextState.finalRankings![1]!.playerId, "vance");
    assert.equal(nextState.finalRankings![1]!.advances, false);
    assert.equal(nextState.finalRankings![2]!.playerId, "orla");
    assert.equal(nextState.finalRankings![2]!.advances, false);
  });

  it("allows free SPLIT up to 4 regiments and initializes boosted Field Grain", () => {
    let state = createInitialState(42, TEST_ROSTER);
    const stdField = state.board.find(t => t.terrain === "Field" && !t.isCentralDepot)!;
    const depotField = state.board.find(t => t.terrain === "Field" && t.isCentralDepot)!;
    assert.equal(stdField.supply, 450);
    assert.equal(depotField.supply, 1000);

    state.regiments["clara_reg_1"]!.inventory.gold = 0;
    const parent = state.regiments.clara_reg_1!;
    getTile(state, parent.x, parent.y).supply = 0;
    for (let i = 0; i < 3; i++) {
      const r = resolveTurn(state, {
        clara: { private_thought: "split", orders: [{ regiment_id: "clara_reg_1", action: "SPLIT", soldiers: 2 }] },
      });
      state = r.nextState;
    }
    const claraRegs = Object.values(state.regiments).filter(r => r.owner === "clara");
    assert.equal(claraRegs.length, 4);
    assert.equal(state.regiments["clara_reg_1"]!.inventory.gold, 0);

    // 5th split should be blocked by 4-regiment cap
    const r4 = resolveTurn(state, {
      clara: { private_thought: "split 5th", orders: [{ regiment_id: "clara_reg_1", action: "SPLIT", soldiers: 1 }] },
    });
    assert.equal(Object.values(r4.nextState.regiments).filter(r => r.owner === "clara").length, 4);
  });

  it("supports directional Trim-keyed walls, opposite-side dual walls, and BREACH_WALL side targeting", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const orla = state.regiments["orla_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    const ines = state.regiments["ines_reg_1"]!;
    orla.x = 2; orla.y = 3; orla.inventory.stone = 100;
    vance.x = 2; vance.y = 2; vance.soldiers = 15; vance.inventory.stone = 60;
    ines.x = 2; ines.y = 2; ines.uniform = { coat: "Ivory", trim: "Olive" }; // matching Orla's Trim!

    // Both Orla (N) and Vance (S) build opposing walls on the same shared edge
    const t1 = resolveTurn(state, {
      orla: { private_thought: "build N", orders: [{ regiment_id: "orla_reg_1", action: "BUILD_WALL", edge: "N" }] },
      vance: { private_thought: "build S", orders: [{ regiment_id: "vance_reg_1", action: "BUILD_WALL", edge: "S" }] },
    });
    assert.equal(t1.nextState.walls["2,3:N"]?.active, true);
    assert.equal(t1.nextState.walls["2,3:N"]?.trimKey, "Olive");
    assert.equal(t1.nextState.walls["2,2:S"]?.active, true);
    assert.equal(t1.nextState.walls["2,2:S"]?.trimKey, "Navy");

    // Vance (Navy trim) is blocked entering (2,3), while Ines (Olive trim) passes right through Orla's gate!
    // Give Ines peaceful protocol so she doesn't fight Orla
    t1.nextState.protocols["p_peace"] = { id: "p_peace", name: "Peace", author: "ines", version: 1, retreat: "", stand_down: "TRUE", focus: "", attack: "" };
    t1.nextState.regiments["ines_reg_1"]!.protocolIds = ["p_peace"];
    t1.nextState.regiments["orla_reg_1"]!.protocolIds = ["p_peace"];
    const t2 = resolveTurn(t1.nextState, {
      vance: { private_thought: "try S", orders: [{ regiment_id: "vance_reg_1", action: "MOBILIZE", dir: "S" }] },
      ines: { private_thought: "sneak S", orders: [{ regiment_id: "ines_reg_1", action: "MOBILIZE", dir: "S" }] },
    });
    assert.equal(t2.nextState.regiments["vance_reg_1"]!.y, 2);
    assert.ok(t2.events.some(e => e.type === "mobilize_blocked" && e.data["regimentId"] === "vance_reg_1"));
    assert.equal(t2.nextState.regiments["ines_reg_1"]!.y, 3);

    // BREACH_WALL default ("facing") from Vance hits Orla's 2,3:N; side: "own" hits Vance's 2,2:S
    const t3 = resolveTurn(t2.nextState, {
      vance: { private_thought: "breach facing", orders: [{ regiment_id: "vance_reg_1", action: "BREACH_WALL", edge: "S" }] },
    });
    assert.equal(t3.nextState.walls["2,3:N"], undefined);
    assert.equal(t3.nextState.walls["2,2:S"]?.active, true);

    const t4 = resolveTurn(t3.nextState, {
      vance: { private_thought: "demolish own", orders: [{ regiment_id: "vance_reg_1", action: "BREACH_WALL", edge: "S", side: "own" }] },
    });
    assert.equal(t4.nextState.walls["2,2:S"], undefined);
  });
});
