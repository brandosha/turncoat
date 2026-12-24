import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isMutualStandDown, resolveCombatSquare } from "../src/rules/current/combat.js";
import {
  type CommanderConfig,
  Rng,
  createInitialState,
  wallKey,
} from "../src/rules/current/model.js";

export const TEST_ROSTER: CommanderConfig[] = [
  { id: "clara", name: "Clara Mercer", color: "Crimson", profile: "Saboteur" },
  { id: "vance", name: "Vance Thorne", color: "Navy", profile: "Warhawk" },
  { id: "orla", name: "Orla Finch", color: "Olive", profile: "Engineer" },
  { id: "bram", name: "Bram Hale", color: "Khaki", profile: "Broker" },
  { id: "ines", name: "Ines Vale", color: "Ivory", profile: "Ghost" },
  { id: "dax", name: "Dax Rook", color: "Charcoal", profile: "Loyalist" },
];

describe("Combat resolver", () => {
  it("uses Starter to stand down to bound decoys while retaining friendly fire", () => {
    const state = createInitialState(101, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    clara.x = clara.y = 2;
    const detachment = {
      ...structuredClone(clara),
      id: "clara_reg_2",
      uniform: { coat: "Crimson", trim: "Navy" } as const,
    };
    state.regiments[detachment.id] = detachment;
    state.players.clara!.params.$DECOY = { ...detachment.uniform };
    const ceasefire = resolveCombatSquare(state, { x: 2, y: 2 }, false, Rng.fromSeed(1), new Map(), new Map());
    assert.ok(ceasefire?.receipt.rounds[0]?.actions.every(action => action.tier === "STAND_DOWN"));

    state.players.clara!.params.$DECOY = null;
    const clash = resolveCombatSquare(state, { x: 2, y: 2 }, false, Rng.fromSeed(1), new Map(), new Map());
    const action = clash?.receipt.rounds[0]?.actions.find(action => action.uniform === "Crimson/Crimson");
    assert.equal(action?.targetUniform, "Crimson/Navy");
    assert.equal(action?.tier, "ATTACK");
    assert.equal(state.players.clara!.kills, 0);
  });

  it("uses Starter ally stand-down before focusing on the designated enemy", () => {
    const state = createInitialState(101, TEST_ROSTER);
    const clara = state.regiments.clara_reg_1!;
    const vance = state.regiments.vance_reg_1!;
    const orla = state.regiments.orla_reg_1!;
    const bram = state.regiments.bram_reg_1!;
    const rng = Rng.fromSeed(1);
    for (const reg of [clara, vance, orla, bram]) {
      reg.x = 2;
      reg.y = 2;
    }
    state.players.clara!.params.$ALLY = { ...vance.uniform };
    state.players.vance!.params.$ALLY = { ...clara.uniform };
    state.players.clara!.params.$ENEMY = { ...vance.uniform };
    assert.ok(isMutualStandDown(state, clara, vance, rng));

    state.players.clara!.params.$ENEMY = { ...orla.uniform };
    bram.soldiers = 15;
    const result = resolveCombatSquare(state, { x: 2, y: 2 }, false, rng, new Map(), new Map());
    const action = result?.receipt.rounds[0]?.actions.find(entry => entry.uniform === "Crimson/Crimson");
    assert.equal(action?.tier, "FOCUS");
    assert.equal(action?.targetUniform, "Olive/Olive");
  });

  it("resolves lethal K=0.30 combat and credits non-self kills + loot", () => {
    const state = createInitialState(101, TEST_ROSTER);
    const claraReg = state.regiments["clara_reg_1"]!;
    const vanceReg = state.regiments["vance_reg_1"]!;
    // Place Clara (18 soldiers) vs Vance (10 soldiers) on (2,2)
    claraReg.x = 2; claraReg.y = 2; claraReg.soldiers = 18;
    vanceReg.x = 2; vanceReg.y = 2; vanceReg.soldiers = 10; vanceReg.inventory.gold = 100;
    const startGold = claraReg.inventory.gold;

    const rng = Rng.fromSeed(7);
    const res = resolveCombatSquare(state, { x: 2, y: 2 }, false, rng, new Map(), new Map());
    assert.ok(res);
    // With 18 vs 10 and K=0.30, Vance should be wiped within 5 rounds
    assert.equal(state.regiments["vance_reg_1"], undefined);
    assert.equal(state.players["vance"]!.alive, false);
    assert.equal(state.players["clara"]!.kills, 10);
    // Clara loots Vance's full 100 gold, minus her own casualty attrition drop
    const claraEnd = state.regiments["clara_reg_1"]!;
    const claraLost = 18 - claraEnd.soldiers;
    const expectedGold = startGold - Math.floor(startGold * (claraLost / 18)) + 100;
    assert.equal(claraEnd.inventory.gold, expectedGold);
  });

  it("stops immediately on mutual ceasefire (STAND_DOWN)", () => {
    const state = createInitialState(101, TEST_ROSTER);
    const claraReg = state.regiments["clara_reg_1"]!;
    const vanceReg = state.regiments["vance_reg_1"]!;
    claraReg.x = 2; claraReg.y = 2;
    vanceReg.x = 2; vanceReg.y = 2;

    state.protocols["p_peace"] = {
      id: "p_peace",
      name: "Peace",
      author: "clara",
      version: 1,
      retreat: "",
      stand_down: "TRUE",
      focus: "",
      attack: "",
    };
    claraReg.protocolIds = ["p_peace"];
    vanceReg.protocolIds = ["p_peace"];

    const res = resolveCombatSquare(state, { x: 2, y: 2 }, false, Rng.fromSeed(1), new Map(), new Map());
    assert.ok(res);
    assert.equal(res.receipt.rounds.length, 1);
    assert.equal(claraReg.soldiers, 10);
    assert.equal(vanceReg.soldiers, 10);
    // No strength drain on mutual ceasefire
    assert.equal(claraReg.strength, 10);
    assert.equal(vanceReg.strength, 10);
    assert.equal(res.harvestBlockedRegimentIds.size, 0);
  });

  it("handles pinned retreat failure when walled in and prevents retreat ping-pong via visited_retreat_squares", () => {
    const state = createInitialState(101, TEST_ROSTER);
    const claraReg = state.regiments["clara_reg_1"]!;
    const vanceReg = state.regiments["vance_reg_1"]!;
    claraReg.x = 0; claraReg.y = 0;
    vanceReg.x = 0; vanceReg.y = 0;

    // Wall off both exits from (0,0): opposing walls on (1,0):W and (0,1):N keyed to Olive (blocking Crimson retreat)
    state.walls[wallKey({ x: 1, y: 0 }, "W")] = { hp: 30, active: true, trimKey: "Olive" };
    state.walls[wallKey({ x: 0, y: 1 }, "N")] = { hp: 30, active: true, trimKey: "Olive" };

    state.protocols["p_flee"] = {
      id: "p_flee",
      name: "Flee",
      author: "clara",
      version: 1,
      retreat: "round >= 1",
      stand_down: "",
      focus: "",
      attack: "",
    };
    claraReg.protocolIds = ["p_flee"];

    const res = resolveCombatSquare(state, { x: 0, y: 0 }, false, Rng.fromSeed(5), new Map(), new Map());
    assert.ok(res);
    assert.equal(res.receipt.rounds[0]!.actions.find(a => a.uniform === "Crimson/Crimson")?.tier, "PINNED_RETREAT");
    assert.ok(res.harvestBlockedRegimentIds.has(claraReg.id));
    // Pinned Clara deals 0 damage -> Vance still has 10 soldiers
    assert.equal(vanceReg.soldiers, 10);
  });

  it("runs uncapped combat rounds until one side is wiped when neither retreats or stands down", () => {
    const state = createInitialState(101, TEST_ROSTER);
    const claraReg = state.regiments["clara_reg_1"]!;
    const vanceReg = state.regiments["vance_reg_1"]!;
    claraReg.x = 2; claraReg.y = 2; claraReg.soldiers = 10; claraReg.strength = 5;
    vanceReg.x = 2; vanceReg.y = 2; vanceReg.soldiers = 10; vanceReg.strength = 5;

    const res = resolveCombatSquare(state, { x: 2, y: 2 }, false, Rng.fromSeed(9), new Map(), new Map());
    assert.ok(res);
    // Low-strength 10v10 takes more than 5 rounds to finish, and must end with exactly 1 survivor
    assert.ok(res.receipt.rounds.length > 5);
    const survivors = res.receipt.participants.filter(p => p.endSoldiers > 0);
    assert.equal(survivors.length, 1);
  });
});
