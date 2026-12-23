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
    orders: [{ regiment_id: "clara_reg_1", action: "HARVEST", ration: omit, accept_from: [] }],
  })));
  assert.deepEqual(TurnSubmissionSchema.parse(submission), {
    private_thought: "Hold the mine.",
    params: { $ALLY: null, $ENEMY: { coat: "Navy", trim: null } },
    orders: [{ regiment_id: "clara_reg_1", action: "HARVEST", accept_from: [] }],
  });
});
