import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Rng, type ParamName, type PartialUniform, type Protocol } from "../src/rules/current/model.js";
import {
  type EvalContext,
  evaluateTier,
  parseProtocolExpression,
  validateCombinedLoadout,
  validateSingleProtocolTiers,
} from "../src/rules/current/protocol.js";

function makeCtx(overrides: Partial<EvalContext> = {}): EvalContext {
  const params: Record<ParamName, PartialUniform | null> = {
    $SELF: { coat: "Navy", trim: "Navy" },
    $ALLY: { coat: "Crimson", trim: "Khaki" },
    $ENEMY: { coat: "Charcoal", trim: "Charcoal" },
    $DECOY: null,
  };
  return {
    round: 1,
    my_soldiers: 10,
    my_strength: 10,
    my_loss_pct: 0,
    uniform: { coat: "Charcoal", trim: "Charcoal" },
    soldiers: 12,
    kills_taken: 0,
    params,
    rng: Rng.fromSeed(42),
    ...overrides,
  };
}

function makeProto(id: string, overrides: Partial<Protocol> = {}): Protocol {
  return {
    id,
    name: id,
    author: "clara",
    version: 1,
    retreat: "",
    stand_down: "",
    focus: "",
    attack: "",
    ...overrides,
  };
}

describe("Protocol expression parser & evaluator", () => {
  it("supports IS, IS NOT, SQL aliases (=, !=, <>), and IN / NOT IN", () => {
    const p1 = makeProto("p1", {
      focus: "uniform = $ENEMY AND uniform.coat != 'Navy' AND uniform.trim <> 'Ivory'",
      stand_down: "uniform IN ($SELF, $ALLY)",
      attack: "uniform NOT IN ($SELF, 'Crimson/Khaki')",
    });
    const ctx = makeCtx();
    assert.equal(evaluateTier([p1], "focus", ctx), true);
    assert.equal(evaluateTier([p1], "stand_down", ctx), false);
    assert.equal(evaluateTier([p1], "attack", ctx), true);

    const allyCtx = makeCtx({ uniform: { coat: "Crimson", trim: "Khaki" } });
    assert.equal(evaluateTier([p1], "stand_down", allyCtx), true);
    assert.equal(evaluateTier([p1], "attack", allyCtx), false);
  });

  it("supports variable-to-variable comparisons and arithmetic", () => {
    const p = makeProto("p", {
      retreat: "soldiers >= my_soldiers * 1.5 OR my_loss_pct >= 40",
    });
    assert.equal(evaluateTier([p], "retreat", makeCtx({ my_soldiers: 10, soldiers: 14 })), false);
    assert.equal(evaluateTier([p], "retreat", makeCtx({ my_soldiers: 10, soldiers: 15 })), true);
    assert.equal(evaluateTier([p], "retreat", makeCtx({ my_soldiers: 10, soldiers: 5, my_loss_pct: 40 })), true);
  });

  it("evaluates comparisons against unbound/null $PARAMS safely to FALSE", () => {
    const p = makeProto("p", {
      stand_down: "uniform IS $DECOY",
      attack: "uniform IS NOT $DECOY",
    });
    const ctx = makeCtx(); // $DECOY is null
    assert.equal(evaluateTier([p], "stand_down", ctx), false);
    assert.equal(evaluateTier([p], "attack", ctx), false);
  });

  it("enforces 8-operator single protocol cap and 16-operator combined loadout cap", () => {
    const ok8 = "round >= 1 OR round >= 2 OR round >= 3 OR round >= 4 OR round >= 5 OR soldiers > 1 OR soldiers > 2 OR soldiers > 3 OR soldiers > 4";
    assert.equal(parseProtocolExpression(ok8).logicalOpCount, 8);
    assert.doesNotThrow(() => validateSingleProtocolTiers({ retreat: ok8, stand_down: "", focus: "", attack: "" }));

    const bad9 = `${ok8} OR soldiers > 5`;
    assert.throws(() => validateSingleProtocolTiers({ retreat: bad9, stand_down: "", focus: "", attack: "" }), /max 8/);

    const pA = makeProto("a", { attack: ok8 });
    const pB = makeProto("b", { attack: ok8 });
    // 8 + 8 + 1 OR connector = 17 > 16
    assert.throws(() => validateCombinedLoadout([pA, pB]), /max 16/);
  });

  it("merges multiple protocols per tier with logical OR", () => {
    const p1 = makeProto("p1", { stand_down: "uniform IS $SELF" });
    const p2 = makeProto("p2", { stand_down: "uniform IS $ALLY" });
    assert.equal(evaluateTier([p1, p2], "stand_down", makeCtx({ uniform: { coat: "Crimson", trim: "Khaki" } })), true);
    assert.equal(evaluateTier([p1, p2], "stand_down", makeCtx({ uniform: { coat: "Navy", trim: "Navy" } })), true);
    assert.equal(evaluateTier([p1, p2], "stand_down", makeCtx({ uniform: { coat: "Olive", trim: "Olive" } })), false);
  });
});
