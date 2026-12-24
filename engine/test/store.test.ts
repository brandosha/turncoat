import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Store } from "../src/store.js";
import type { CommanderConfig } from "../src/rules/current/model.js";

const ROSTER: CommanderConfig[] = [
  { id: "clara", name: "Clara Mercer", color: "Crimson", profile: "Saboteur", initial_log: "Season 1 memory: never trust Vance." },
  { id: "vance", name: "Vance Thorne", color: "Navy", profile: "Warhawk" },
  { id: "orla", name: "Orla Finch", color: "Olive", profile: "Engineer" },
  { id: "bram", name: "Bram Hale", color: "Khaki", profile: "Broker" },
  { id: "ines", name: "Ines Vale", color: "Ivory", profile: "Ghost" },
  { id: "dax", name: "Dax Rook", color: "Charcoal", profile: "Loyalist" },
];

describe("SQLite Store & deterministic verify-replay", () => {
  it("replays the transition from manual harvesting to automatic harvesting and the latest Starter", () => {
    const store = new Store(":memory:");
    try {
      store.init("upgrade", 42, ROSTER, "r_5bbc707dc89fff5c");
      const starting = store.snapshot("upgrade", "clara");
      assert.equal(starting.protocols[0]?.version, 1);
      assert.equal(store.submit("upgrade", 1, "clara", JSON.stringify({
        private_thought: "Mine gold.",
        orders: [{ regiment_id: "clara_reg_1", action: "HARVEST" }],
      }), "manual").valid, true);
      store.advance("upgrade", true);
      assert.equal(store.snapshot("upgrade", "clara").protocols[0]?.version, 3);
      store.advance("upgrade", true);
      assert.equal(store.verifyReplay("upgrade").matched, true);
    } finally {
      store.close();
    }
  });

  it("initializes, exposes Day 1 initial_log, advances multiple days, and passes verify-replay", () => {
    const store = new Store(":memory:");
    try {
      const status1 = store.init("camp-01", 42, ROSTER);
      assert.equal(status1.day, 1);
      assert.equal(status1.outstanding.length, 6);

      // Day 1 snapshot should include Clara's initial_log
      const claraSnap = store.snapshot("camp-01", "clara");
      assert.equal(claraSnap.previousLog, "Season 1 memory: never trust Vance.");

      // Submit Day 1 turns for all 6 commanders
      for (const c of ROSTER) {
        const receipt = store.submit(
          "camp-01",
          1,
          c.id,
          JSON.stringify({
            private_thought: `${c.name} harvests gold on Day 1.`,
            orders: [],
          }),
        );
        assert.equal(receipt.valid, true);
      }

      const adv1 = store.advance("camp-01");
      assert.equal(adv1.resolvedDay, 1);
      assert.equal(adv1.nextDay, 2);

      // Day 2 snapshot should now show Clara's Day 1 private_thought as previousLog
      const claraSnapDay2 = store.snapshot("camp-01", "clara");
      assert.equal(claraSnapDay2.previousLog, "Clara Mercer harvests gold on Day 1.");

      // Test closeCollection on Day 2 with only 2 submissions
      store.submit(
        "camp-01",
        2,
        "clara",
        JSON.stringify({
          private_thought: "Day 2 recruit.",
          orders: [{ regiment_id: "clara_reg_1", action: "RECRUIT", count: 5 }],
        }),
      );
      store.submit(
        "camp-01",
        2,
        "vance",
        JSON.stringify({
          private_thought: "Day 2 recover.",
          orders: [{ regiment_id: "vance_reg_1", action: "RECOVER" }],
        }),
      );

      assert.throws(() => store.advance("camp-01"), /Missing submissions/);
      const adv2 = store.advance("camp-01", true);
      assert.equal(adv2.resolvedDay, 2);
      assert.equal(adv2.nextDay, 3);

      // Verify deterministic replay matches byte-for-byte
      const replay = store.verifyReplay("camp-01");
      assert.equal(replay.matched, true);
      assert.equal(replay.daysReplayed, 2);
      assert.ok(replay.eventCount > 0);
    } finally {
      store.close();
    }
  });

  it("isolates private Telegraph history per commander and exposes full history via MCP bundle", () => {
    const store = new Store(":memory:");
    try {
      store.init("camp-hist", 99, ROSTER);
      store.submit(
        "camp-hist",
        1,
        "clara",
        JSON.stringify({
          private_thought: "Secret plan for Vance.",
          dispatch: "Public warning from Clara.",
          telegraphs: [{ to: "vance", message: "Ally with me against Orla." }],
          orders: [],
        }),
      );
      store.submit(
        "camp-hist",
        1,
        "vance",
        JSON.stringify({
          private_thought: "Messaging Orla behind Clara's back.",
          telegraphs: [{ to: "orla", message: "Clara is targeting you." }],
          orders: [],
        }),
      );
      store.advance("camp-hist", true);

      const claraBundle = store.buildMcpBundle("camp-hist", "clara");
      assert.equal(claraBundle.telegraphs.length, 1);
      assert.equal(claraBundle.telegraphs[0]!.to, "vance");
      // Clara must NOT see Vance's private telegraph to Orla
      assert.equal(claraBundle.telegraphs.some(t => t.to === "orla"), false);
      // Clara sees her Day 0 initial_log + Day 1 Commander's Log
      assert.equal(claraBundle.logs.length, 2);
      assert.equal(claraBundle.logs[0]!.day, 0);
      assert.equal(claraBundle.logs[1]!.day, 1);
      // Clara sees public dispatches
      assert.equal(claraBundle.dispatches.length, 1);

      const orlaBundle = store.buildMcpBundle("camp-hist", "orla");
      assert.equal(orlaBundle.telegraphs.length, 1);
      assert.equal(orlaBundle.telegraphs[0]!.from, "vance");
      assert.equal(orlaBundle.telegraphs.some(t => t.from === "clara"), false);
    } finally {
      store.close();
    }
  });
});
