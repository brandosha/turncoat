import assert from "node:assert/strict";
import { it } from "node:test";
import { codexOutputSchema, decodeCodexSubmission } from "../src/collector-codex.js";
import { rulesets } from "../src/rules/index.js";
import { TurnSubmissionSchema } from "../src/rules/current/model.js";

it("creates a strict Codex schema for every campaign ruleset", () => {
  type Schema = ReturnType<typeof codexOutputSchema>;
  function check(schema: Schema) {
    assert.equal(schema.oneOf, undefined);
    if (schema.properties) {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(schema.required, Object.keys(schema.properties));
      Object.values(schema.properties).forEach(check);
    }
    schema.anyOf?.forEach(check);
    if (schema.items) check(schema.items);
  }

  for (const ruleset of Object.values(rulesets)) {
    const schema = codexOutputSchema(ruleset.TurnSubmissionSchema);
    assert.equal(schema.type, "object");
    check(schema);
  }
});

it("decodes omitted fields without clearing commander parameters or dropping explicit nulls", () => {
  const omit = { $omit: true };
  const submission = JSON.parse(decodeCodexSubmission(JSON.stringify({
    private_thought: "Hold the mine.",
    dispatch: omit,
    telegraphs: omit,
    params: { $SELF: omit, $ALLY: null, $ENEMY: { coat: "Navy", trim: null }, $DECOY: omit },
    orders: [
      { regiment_id: "clara_reg_1", action: "RECOVER", ration: omit, accept_from: [] },
      {
        regiment_id: "clara_reg_2", ration: omit, accept_from: omit,
        adopt_protocol: { protocol_ids: ["proto_starter"], fixed_versions: omit },
        change_uniform: { coat: "Crimson", trim: "Navy" },
      },
    ],
    transfers: [{
      regiment_id: "clara_reg_1",
      target_regiment_id: omit,
      target_uniform: "Navy/Navy",
      target_coord: { x: 2, y: 3 },
      soldiers: omit,
      resources: { stone: omit, gold: omit, grain: 10, wool: omit },
    }],
  })));
  assert.deepEqual(TurnSubmissionSchema.parse(submission), {
    private_thought: "Hold the mine.",
    params: { $ALLY: null, $ENEMY: { coat: "Navy", trim: null } },
    orders: [
      { regiment_id: "clara_reg_1", action: "RECOVER", accept_from: [] },
      {
        regiment_id: "clara_reg_2",
        adopt_protocol: { protocol_ids: ["proto_starter"] },
        change_uniform: { coat: "Crimson", trim: "Navy" },
      },
    ],
    transfers: [{ regiment_id: "clara_reg_1", target_uniform: "Navy/Navy", target_coord: { x: 2, y: 3 }, resources: { grain: 10 } }],
  });
});
