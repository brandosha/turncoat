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
  it("harvests the destination at full yield and feeds troops that evening", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    clara.x = 2; clara.y = 2;
    clara.inventory.grain = 20;
    const recipient = { ...structuredClone(clara), id: "clara_reg_2" };
    recipient.inventory.grain = 0;
    state.regiments[recipient.id] = recipient;
    const field = getTile(state, 2, 2);
    const destination = getTile(state, 3, 2);
    field.terrain = "Field";
    field.supply = field.maxSupply = 1000;
    destination.terrain = "Field";
    destination.supply = destination.maxSupply = 600;

    const { nextState, events } = resolveTurn(state, {
      clara: {
        private_thought: "Send the current grain and move the detachment.",
        transfers: [{ regiment_id: clara.id, target_regiment_id: recipient.id, resources: { grain: 20 } }],
        orders: [{ regiment_id: recipient.id, action: "MOBILIZE", dir: "E", ration: 3 }],
      },
    });

    const transferIndex = events.findIndex(e => e.type === "transfer");
    assert.ok(transferIndex >= 0 && transferIndex < events.findIndex(e => e.type === "mobilize"));
    assert.equal(events.find(e => e.type === "harvest" && e.data.regimentId === recipient.id)?.data.stored, 100);
    assert.equal(getTile(nextState, 3, 2).supply, 500);
    assert.equal(getTile(nextState, 2, 2).supply, 900);
    assert.equal(nextState.regiments[clara.id]!.inventory.grain, 90);
    assert.equal(nextState.regiments[recipient.id]!.inventory.grain, 90);

    const tooMuch = resolveTurn(state, {
      clara: { ...emptySub(), transfers: [
        { regiment_id: clara.id, target_regiment_id: recipient.id, resources: { grain: 50 } },
      ] },
    });
    assert.ok(tooMuch.events.some(e => e.type === "transfer_rejected" && e.data.reason === "insufficient_resources"));
  });

  it("generates barren capitals and a seeded board-wide mix with fixed supply", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const normal = state.board.filter(tile => !tile.capitalOwner && !tile.isCentralDepot);
    const capitals = state.board.filter(tile => tile.capitalOwner);
    const depots = state.board.filter(tile => tile.isCentralDepot);
    assert.equal(capitals.length, 6);
    assert.ok(capitals.every(tile => tile.terrain === "Capital" && tile.supply === 0 && tile.maxSupply === 0));
    assert.ok(Object.values(state.regiments).every(reg => reg.inventory.gold === 75));
    assert.ok(normal.every(tile => tile.supply === 200 && tile.maxSupply === 200));
    for (const [terrain, count] of [["Mine", 6], ["Field", 8], ["Quarry", 6], ["Pasture", 6]] as const) {
      assert.equal(normal.filter(tile => tile.terrain === terrain).length, count);
    }
    assert.deepEqual(depots.map(tile => [tile.terrain, tile.supply, tile.maxSupply]).sort(), [
      ["Field", 500, 500], ["Field", 500, 500], ["Mine", 300, 300], ["Pasture", 300, 300],
    ]);
    assert.deepEqual(state.board, createInitialState(42, TEST_ROSTER).board);
    assert.notDeepEqual(state.board, createInitialState(43, TEST_ROSTER).board);
  });

  it("can spend delivered gold and stone only on the following day", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    clara.inventory.gold = 30;
    clara.inventory.stone = 0;
    const donor = { ...structuredClone(clara), id: "clara_reg_2", inventory: { stone: 50, gold: 45, grain: 20, wool: 0 } };
    state.regiments[donor.id] = donor;
    const wallEdge = clara.x === 5 ? "W" : "E";
    const delivery = { regiment_id: donor.id, target_regiment_id: clara.id, resources: { gold: 45, stone: 50 } };
    const recruit = { regiment_id: clara.id, action: "RECRUIT", count: 5 } as const;
    const build = { regiment_id: clara.id, action: "BUILD_WALL", edge: wallEdge } as const;

    const day1 = resolveTurn(state, { clara: { ...emptySub(), transfers: [delivery], orders: [recruit] } });
    assert.equal(day1.nextState.regiments[clara.id]?.soldiers, 10);
    assert.equal(day1.nextState.regiments[clara.id]?.inventory.gold, 75);
    assert.ok(day1.events.some(event => event.type === "recruit_rejected" && event.data.reason === "insufficient_spending_stock"));
    const day2 = resolveTurn(day1.nextState, { clara: { ...emptySub(), orders: [recruit] } });
    assert.equal(day2.nextState.regiments[clara.id]?.soldiers, 15);
    assert.equal(day2.nextState.regiments[clara.id]?.inventory.gold, 0);

    const wallDay1 = resolveTurn(state, { clara: { ...emptySub(), transfers: [delivery], orders: [build] } });
    assert.ok(!wallDay1.events.some(event => event.type === "build_wall"));
    const wallDay2 = resolveTurn(wallDay1.nextState, { clara: { ...emptySub(), orders: [build] } });
    assert.ok(wallDay2.events.some(event => event.type === "build_wall"));
  });

  it("deducts battle losses from spending stock even when the regiment received gold", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    clara.x = 2; clara.y = 2;
    vance.x = 3; vance.y = 2;
    clara.inventory.gold = 60;
    const capital = getTile(state, 2, 2);
    capital.capitalOwner = "clara";
    const donor = { ...structuredClone(clara), id: "clara_reg_2", y: 3 };
    donor.inventory.gold = 100;
    state.regiments[donor.id] = donor;
    state.protocols.peace = { id: "peace", name: "Peace", author: "clara", version: 1, retreat: "", stand_down: "TRUE", focus: "", attack: "" };
    state.protocols.raid = { id: "raid", name: "Raid", author: "vance", version: 1, retreat: "", stand_down: "", focus: "", attack: "round IS 1" };
    clara.protocolIds = ["peace"];
    vance.protocolIds = ["raid"];

    const { nextState, events } = resolveTurn(state, {
      clara: { ...emptySub(),
        transfers: [{ regiment_id: donor.id, target_regiment_id: clara.id, resources: { gold: 100 } }],
        orders: [{ regiment_id: clara.id, action: "RECRUIT", count: 4 }],
      },
      vance: { ...emptySub(), orders: [{ regiment_id: vance.id, action: "MOBILIZE", dir: "W" }] },
    });
    assert.ok(nextState.regiments[clara.id]!.inventory.gold > 60);
    assert.ok(nextState.regiments[clara.id]!.soldiers < 10);
    assert.ok(events.some(event => event.type === "recruit_rejected" && event.data.reason === "insufficient_spending_stock"));
  });

  it("sends adjacent cargo through gates with consent, without forwarding incoming stock", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    clara.x = 1; clara.y = 2;
    vance.x = 2; vance.y = 2;
    vance.inventory.gold = 0;
    const depot = { ...structuredClone(vance), id: "vance_reg_2", x: 3 };
    state.regiments[depot.id] = depot;
    getTile(state, 3, 2).supply = 0;
    state.walls["2,2:W"] = { hp: 25, active: true, trimKey: "Navy" };
    const cargo = { stone: 4, gold: 6, grain: 12, wool: 3 };
    const turns: Record<string, TurnSubmission> = {
      clara: {
        ...emptySub(),
        transfers: [{ regiment_id: clara.id, target_uniform: "Navy/Navy", target_coord: { x: 2, y: 2 }, resources: cargo }],
      },
      vance: {
        ...emptySub(),
        orders: [{ regiment_id: vance.id, action: "RECOVER", accept_from: ["Crimson/Crimson"] }],
        transfers: [{ regiment_id: vance.id, target_regiment_id: depot.id, resources: { gold: 6 } }],
      },
    };

    const blocked = resolveTurn(state, turns);
    assert.ok(blocked.events.some(e => e.type === "transfer_rejected" && e.data.reason === "active_wall"));
    state.walls["2,2:W"].trimKey = "Crimson";
    const delivered = resolveTurn(state, turns);
    assert.deepEqual(delivered.events.find(e => e.type === "transfer")?.data.resources, cargo);
    assert.ok(delivered.events.some(e => e.type === "transfer_rejected" && e.data.senderId === vance.id && e.data.reason === "insufficient_resources"));
    assert.equal(delivered.nextState.regiments[depot.id]?.inventory.gold, 0);

    const military = resolveTurn(state, {
      ...turns,
      clara: { ...turns.clara!, transfers: [{ ...turns.clara!.transfers![0]!, soldiers: 1 }] },
    });
    assert.ok(military.events.some(e => e.type === "transfer_rejected" && e.data.reason === "troops_require_same_tile"));

    const refused = resolveTurn(state, {
      ...turns,
      vance: { ...turns.vance!, orders: [] },
    });
    assert.ok(refused.events.some(e => e.type === "transfer_rejected" && e.data.reason === "no_eligible_recipient"));
  });

  it("lets opposing regiments exchange cargo by consent and still fight afterward", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    clara.x = vance.x = 2;
    clara.y = vance.y = 2;
    const { events, nextState } = resolveTurn(state, {
      clara: {
        ...emptySub(),
        transfers: [{ regiment_id: clara.id, target_uniform: "Navy/Navy", resources: { grain: 10 } }],
        orders: [{ regiment_id: clara.id, action: "MOBILIZE", dir: "stay" }],
      },
      vance: {
        ...emptySub(),
        orders: [{ regiment_id: vance.id, action: "RECOVER", accept_from: ["Crimson/Crimson"] }],
      },
    });
    const shipment = events.findIndex(e => e.type === "transfer");
    assert.ok(shipment >= 0 && shipment < events.findIndex(e => e.type === "combat"));
    const actions = nextState.lastTurnCombatReceipts[0]?.rounds[0]?.actions;
    assert.equal(actions?.filter(action => action.tier === "ATTACK").length, 2);
  });

  it("merges a same-tile donor and its cargo before the receiver moves", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const receiver = state.regiments.clara_reg_1!;
    receiver.x = 2; receiver.y = 2;
    getTile(state, 2, 2).supply = 0;
    getTile(state, 3, 2).supply = 0;
    const donor = { ...structuredClone(receiver), id: "clara_reg_2", soldiers: 4, strength: 3 };
    donor.uniform = { coat: "Crimson", trim: "Navy" };
    donor.inventory = { grain: 15, gold: 7, stone: 2, wool: 23 };
    state.regiments[donor.id] = donor;
    const { nextState, events } = resolveTurn(state, {
      clara: { ...emptySub(), transfers: [
        { regiment_id: donor.id, target_regiment_id: receiver.id, soldiers: 4 },
      ], orders: [
        { regiment_id: donor.id, action: "MOBILIZE", dir: "W" },
        { regiment_id: receiver.id, action: "MOBILIZE", dir: "E" },
      ] },
    });
    const merged = nextState.regiments[receiver.id]!;
    assert.equal(nextState.regiments[donor.id], undefined);
    assert.deepEqual([merged.x, merged.y, merged.soldiers, merged.strength], [3, 2, 14, 7]);
    assert.deepEqual(merged.inventory, { stone: 52, gold: 82, grain: 81, wool: 55 });
    assert.deepEqual(merged.uniform, receiver.uniform);
    assert.deepEqual(merged.protocolIds, receiver.protocolIds);
    assert.ok(events.some(e => e.type === "transfer" && e.data.merged === true));
    assert.ok(!events.some(e => e.data.regimentId === donor.id && ["mobilize", "harvest"].includes(e.type)));

    receiver.inventory.wool = 60;
    const cycle = resolveTurn(state, {
      clara: { ...emptySub(), transfers: [
        { regiment_id: donor.id, target_regiment_id: receiver.id, soldiers: 4 },
        { regiment_id: receiver.id, target_regiment_id: donor.id, soldiers: 10 },
      ] },
    });
    assert.equal(cycle.events.filter(e => e.type === "transfer_rejected" && e.data.reason === "recipient_is_merging").length, 2);
    assert.ok(cycle.nextState.regiments[donor.id]);
    assert.ok(cycle.nextState.regiments[receiver.id]);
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

  it("allows a disguised spy to intercept a transfer by uniform", () => {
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
        transfers: [{ regiment_id: "clara_reg_1", target_uniform: "Navy/Navy", resources: { gold: 80 } }],
        orders: [],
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
    clara.inventory.gold = 0;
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
    assert.equal(t1.nextState.regiments[clara.id]!.inventory.gold, 0);
    assert.equal(t1.nextState.regiments[clara.id]!.inventory.wool, 60);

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
        orders: [{ regiment_id: "vance_reg_1", adopt_protocol: { protocol_ids: [protoId] } }],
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
        orders: [{
          regiment_id: "dax_reg_1",
          adopt_protocol: { protocol_ids: [protoId], fixed_versions: [{ protocol_id: protoId, version: 1 }] },
        }],
      },
    });

    assert.equal(t3.nextState.protocols[protoId]!.version, 2);
    assert.equal(t3.nextState.regiments[clara.id]!.inventory.gold, 0);
    assert.equal(t3.nextState.regiments[clara.id]!.inventory.wool, 40);
    assert.equal(t3.nextState.lastTurnActions[vance.id], undefined);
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

  it("equips a side-order protocol before a regiment moves into combat", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    clara.x = 2; clara.y = 2;
    vance.x = 3; vance.y = 2;
    state.protocols.peace = {
      id: "peace", name: "Peace", author: "clara", version: 1,
      retreat: "", stand_down: "TRUE", focus: "", attack: "",
    };
    state.players.clara!.knownProtocolIds.push("peace");
    const { nextState, events } = resolveTurn(state, {
      clara: { ...emptySub(), orders: [{
        regiment_id: clara.id, action: "MOBILIZE", dir: "E", adopt_protocol: { protocol_ids: ["peace"] },
      }] },
      vance: { ...emptySub(), params: { $ALLY: { ...clara.uniform } } },
    });
    assert.equal(events.find(event => event.type === "adopt_protocol")?.phase, "phase1c");
    assert.equal(nextState.regiments[clara.id]?.x, 3);
    assert.equal(nextState.regiments[clara.id]?.strength, 9);
    assert.equal(nextState.lastTurnActions[clara.id], "MOBILIZE");
    assert.deepEqual(nextState.lastTurnCombatReceipts[0]?.rounds[0]?.actions.map(action => action.tier), [
      "STAND_DOWN", "STAND_DOWN",
    ]);
  });

  it("changes uniform after movement without exposing a separate action", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    clara.x = 2; clara.y = 2;
    getTile(state, 2, 2).supply = 0;
    state.walls["3,2:W"] = { hp: 30, active: true, trimKey: "Navy", owner: "vance" };
    const change_uniform = { coat: "Crimson", trim: "Navy" } as const;
    const { nextState, events } = resolveTurn(state, { clara: { ...emptySub(), orders: [{
      regiment_id: clara.id, action: "MOBILIZE", dir: "E", change_uniform,
    }] } });
    assert.ok(events.some(event => event.type === "mobilize_blocked"));
    assert.equal(nextState.regiments[clara.id]?.x, 2);
    assert.deepEqual(nextState.regiments[clara.id]?.uniform, change_uniform);
    assert.equal(nextState.regiments[clara.id]?.inventory.wool, 20);
    assert.equal(nextState.lastTurnActions[clara.id], "MOBILIZE");

    const idle = resolveTurn(state, { clara: { ...emptySub(), orders: [{ regiment_id: clara.id, change_uniform }] } });
    assert.equal(idle.nextState.lastTurnActions[clara.id], undefined);
    assert.equal(idle.nextState.regiments[clara.id]?.strength, 10);
  });

  it("hides foreign gate keys and only allows uncontested capture of another owner's wall", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    clara.x = vance.x = 2;
    clara.y = vance.y = 2;
    clara.inventory.stone = vance.inventory.stone = 0;
    getTile(state, 2, 2).supply = 0;
    const edge = "2,2:N";
    state.walls[edge] = { hp: 50, active: true, trimKey: "Olive", owner: "clara" };
    assert.equal(buildPlayerSnapshot(state, "clara").walls[edge]?.trimKey, "Olive");
    assert.deepEqual(buildPlayerSnapshot(state, "vance").walls[edge], { hp: 50, active: true });

    const rekey = (regiment_id: string): TurnSubmission => ({
      ...emptySub(), orders: [{ regiment_id, action: "BUILD_WALL", edge: "N" }],
    });
    const contested = resolveTurn(state, { clara: rekey(clara.id), vance: rekey(vance.id) });
    assert.deepEqual(contested.nextState.walls[edge], { hp: 50, active: true, trimKey: "Crimson", owner: "clara" });
    assert.ok(contested.events.some(event => event.type === "build_wall_rejected" && event.data.reason === "contested_wall"));

    clara.y = 3;
    const claimed = resolveTurn(state, { vance: rekey(vance.id) });
    assert.deepEqual(claimed.nextState.walls[edge], { hp: 50, active: true, trimKey: "Navy", owner: "vance" });
    assert.equal(claimed.events.find(event => event.type === "build_wall")?.data.addedHp, 0);
    assert.equal(claimed.nextState.regiments[vance.id]?.inventory.stone, 0);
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

  it("limits recruitment to the controller and transfers access on capture day without awarding points", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    const capital = { x: clara.x, y: clara.y };

    Object.assign(clara, { x: 2, y: 2 });
    clara.inventory.gold = 100;
    Object.assign(vance, capital);
    vance.inventory.gold = 100;

    const day1 = resolveTurn(state, {
      clara: { private_thought: "Recruit in the field", orders: [{ regiment_id: clara.id, action: "RECRUIT", count: 2 }] },
      vance: { private_thought: "Recruit at the capital", orders: [{ regiment_id: vance.id, action: "RECRUIT", count: 3 }] },
    });
    assert.equal(day1.nextState.regiments[clara.id]!.soldiers, 10);
    assert.ok(day1.events.some(e => e.type === "recruit_rejected"));
    assert.equal(day1.nextState.regiments[vance.id]!.soldiers, 10);
    assert.equal(day1.nextState.regiments[vance.id]!.inventory.gold, 100);
    assert.ok(day1.events.some(e => e.type === "recruit_rejected" && e.data.reason === "capital_not_controlled"));

    const day2 = resolveTurn(day1.nextState, {});
    for (const [index, result] of [day1, day2].entries()) {
      const snapshot = buildPlayerSnapshot(result.nextState, "clara");
      const tile = snapshot.globalBoard.find(t => t.x === capital.x && t.y === capital.y)!;
      assert.equal(tile.capitalSiegeDays, index + 1);
      assert.equal(tile.capitalCaptured, false);
      assert.equal("capitalSiegeAttacker" in tile, false);
      assert.equal(result.nextState.players.vance!.capitalsCaptured, 0);
      assert.ok(result.events.some(e => e.type === "capital_siege" && e.data.siegeDays === index + 1));
    }

    const day3 = resolveTurn(day2.nextState, {
      vance: { ...emptySub(), orders: [{ regiment_id: vance.id, action: "RECRUIT", count: 3 }] },
    });
    assert.equal(day3.nextState.regiments[vance.id]!.soldiers, 13);
    assert.equal(getTile(day3.nextState, capital.x, capital.y).capitalCaptured, true);
    assert.ok(day3.events.some(e => e.type === "capital_captured" && e.data.capturedBy === "vance"));
    assert.equal(day3.nextState.players.clara!.alive, true);
    assert.ok(day3.nextState.regiments[clara.id]);

    const snapshot = buildPlayerSnapshot(day3.nextState, "clara");
    const leader = snapshot.killLeaderboard.find(row => row.playerId === "vance")!;
    assert.equal(leader.score, 0);
    assert.equal(leader.capitalsCaptured, 1);
    assert.equal(snapshot.globalBoard.find(t => t.capitalOwner === "clara")!.capitalController, "vance");

    const vacant = structuredClone(day3.nextState);
    Object.assign(vacant.regiments[vance.id]!, { x: 3, y: 3 });
    const day4 = resolveTurn(vacant, {});
    assert.equal(getTile(day4.nextState, capital.x, capital.y).capitalController, "vance");

    const rival = structuredClone(day4.nextState);
    Object.assign(rival.regiments.orla_reg_1!, capital);
    const day5 = resolveTurn(rival, {});
    const day6 = resolveTurn(day5.nextState, {});
    assert.equal(getTile(day6.nextState, capital.x, capital.y).capitalController, "vance");
    const day7 = resolveTurn(day6.nextState, {});
    assert.equal(getTile(day7.nextState, capital.x, capital.y).capitalController, "orla");

    Object.assign(day4.nextState.regiments[clara.id]!, capital);
    const reclaimed = resolveTurn(day4.nextState, {
      clara: { ...emptySub(), orders: [{ regiment_id: clara.id, action: "RECRUIT", count: 1 }] },
    });
    assert.equal(getTile(reclaimed.nextState, capital.x, capital.y).capitalController, "clara");
    assert.equal(reclaimed.nextState.regiments[clara.id]!.soldiers, 11);
    assert.ok(reclaimed.events.some(e => e.type === "capital_reclaimed"));
  });

  it("resets a siege when the capital is empty or defended and starts a new count when control switches", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    const capital = { x: clara.x, y: clara.y };
    const vanceHome = { x: vance.x, y: vance.y };

    Object.assign(clara, { x: 2, y: 2 });
    Object.assign(vance, capital);
    const day1 = resolveTurn(state, {});
    const day2 = resolveTurn(day1.nextState, {});
    const siege = (result: typeof day2) => getTile(result.nextState, capital.x, capital.y);
    assert.equal(siege(day2).capitalSiegeDays, 2);

    const vacant = structuredClone(day2.nextState);
    Object.assign(vacant.regiments.vance_reg_1!, vanceHome);
    const emptyDay = resolveTurn(vacant, {});
    assert.equal(siege(emptyDay).capitalSiegeDays, 0);
    assert.equal(siege(emptyDay).capitalSiegeAttacker, undefined);

    const defended = structuredClone(day2.nextState);
    Object.assign(defended.regiments.clara_reg_1!, capital);
    const defendedDay = resolveTurn(defended, {});
    assert.equal(siege(defendedDay).capitalSiegeDays, 0);
    assert.equal(siege(defendedDay).capitalSiegeAttacker, undefined);

    const contested = structuredClone(day2.nextState);
    Object.assign(contested.regiments.orla_reg_1!, capital);
    assert.equal(siege(resolveTurn(contested, {})).capitalController, "vance");

    contested.regiments.orla_reg_1!.soldiers += 1;
    const switchDay = resolveTurn(contested, {});
    assert.equal(siege(switchDay).capitalSiegeAttacker, "orla");
    assert.equal(siege(switchDay).capitalSiegeDays, 1);
    assert.equal(switchDay.nextState.players.vance!.capitalsCaptured, 0);
    const day5 = resolveTurn(resolveTurn(switchDay.nextState, {}).nextState, {});
    assert.equal(day5.nextState.players.orla!.capitalsCaptured, 1);
    assert.equal(day5.nextState.players.vance!.capitalsCaptured, 0);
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

  it("allows free SPLIT up to 4 regiments", () => {
    let state = createInitialState(42, TEST_ROSTER);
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

  it("lets scouts activate a new gate for 25 stone while repairs and breaches scale with mass", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const scout = state.regiments.orla_reg_1!;
    scout.x = 2;
    scout.y = 3;
    scout.soldiers = 2;
    scout.inventory.stone = 25;
    const build = { regiment_id: scout.id, action: "BUILD_WALL", edge: "N" } as const;
    const orders = { orla: { ...emptySub(), orders: [build] } };
    const gate = resolveTurn(state, orders).nextState;
    assert.equal(gate.walls["2,3:N"]!.hp, 25);
    assert.equal(gate.walls["2,3:N"]!.active, true);
    assert.equal(gate.regiments[scout.id]!.inventory.stone, 0);

    const builder = gate.regiments[scout.id]!;
    builder.inventory.stone = 50;
    builder.strength = 10;
    const repaired = resolveTurn(gate, orders).nextState;
    assert.equal(repaired.walls["2,3:N"]!.hp, 31);
    assert.equal(repaired.regiments[scout.id]!.inventory.stone, 44);

    scout.inventory.stone = 24;
    const partial = resolveTurn(state, orders).nextState;
    assert.equal(partial.walls["2,3:N"]!.hp, 6);
    assert.equal(partial.walls["2,3:N"]!.active, false);

    const breached = resolveTurn(gate, {
      orla: { ...emptySub(), orders: [{ ...build, action: "BREACH_WALL", side: "own" }] },
    }).nextState;
    assert.equal(breached.walls["2,3:N"]!.hp, 19);
    assert.equal(breached.walls["2,3:N"]!.active, true);
  });

  it("supports directional Trim-keyed walls, opposite-side dual walls, and BREACH_WALL side targeting", () => {
    const state = createInitialState(42, TEST_ROSTER);
    const orla = state.regiments["orla_reg_1"]!;
    const vance = state.regiments["vance_reg_1"]!;
    const ines = state.regiments["ines_reg_1"]!;
    orla.x = 2; orla.y = 3; orla.inventory.stone = 100;
    vance.x = 2; vance.y = 2; vance.soldiers = 15; vance.inventory.stone = 30;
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
