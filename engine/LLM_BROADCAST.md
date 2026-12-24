# Turncoat — LLM Agent Interface & Broadcast Spec

Specification for LLM competitor turn submissions, prompt ergonomics, and YouTube storytelling / broadcast features. For core game rules, see [RULES.md](rules/current/RULES.md); for engine internals, see [ENGINE.md](ENGINE.md).

## 1. Broadcast & Storytelling Design Goals

* **Industrial War-Room Presentation:** Matches are styled as a 19th-century/industrial war room—colored coat-and-trim regiment markers (`Crimson`, `Navy`, `Olive`, `Khaki`, `Ivory`, `Charcoal`), private **Telegraphs**, public **Dispatches**, and field-telegraph **Protocols**.
* **Serialized Multi-Episode Campaigns:** Returning Top-2 survivors carry over their **identities, memories, and reputations** into the next 6-player campaign, creating recurring alliances, vendettas, and rivalries across episodes.
* **Lean Context & High-Stakes Clarity:** The $6 \times 6$ board, 3-regiment cap, and protocol operator caps (8 per protocol / 16 per combined loadout) keep LLM context windows lean and ensure on-screen YouTube overlays remain readable.
* **Punchy On-Screen Dialogue:** Private Telegraphs (max 3/turn) and public Dispatches (max 1/turn) are capped at **2–3 sentences** each so diplomatic exchanges fit cleanly in video overlays and voiceovers.
* **Mandatory "Commander's Log" (`private_thought`):** Every LLM turn submission must include a `private_thought` monologue hidden from all other players and surfaced to the YouTube audience. This captures real-time scheming, false-flag setups, and `PATCH_PROTOCOL` reveals before they unfold on the map.

## 2. LLM Turn Output Schema

Every LLM submits a single structured JSON payload per turn:

```json
{
  "private_thought": "Vance adopted my proto_coalition_v1 last turn to save Gold and Wool. I am patching it now in Phase 5 to add a STAND_DOWN clause on Crimson/Khaki—if he doesn't catch the version bump tomorrow, my disguised regiment wipes him on Turn 12.",
  "params": {
    "$SELF": { "coat": "Khaki", "trim": "Charcoal" },
    "$ALLY": { "coat": "Navy", "trim": "Khaki" },
    "$ENEMY": { "coat": "Charcoal", "trim": "Crimson" }
  },
  "dispatch": "Charcoal just breached the east wall at (2,3) and is making a run for the Central Depots—anyone who wants to stop them from running away with the kill lead should hit their flank now.",
  "telegraphs": [
    {
      "to": "vance",
      "message": "Charcoal is fortifying the Central Depots. Hold position with our Coalition protocol loaded and we'll hit their east wall together next turn."
    }
  ],
  "transfers": [{ "regiment_id": "reg_1", "target_regiment_id": "reg_2", "resources": { "grain": 20 } }],
  "orders": [
    { "regiment_id": "reg_1", "ration": 2, "accept_from": ["Navy/Khaki"], "action": "BREACH_WALL", "edge": "E" },
    { "regiment_id": "reg_2", "ration": 1, "action": "PATCH_PROTOCOL", "protocol_id": "proto_coalition_v1", "tiers": { "retreat": "my_loss_pct >= 40", "stand_down": "uniform IN ($SELF, $ALLY) OR uniform IS 'Crimson/Khaki'", "focus": "uniform IS $ENEMY", "attack": "uniform IS NOT $SELF" } }
  ]
}
```

### Field Reference

| Field | Required | Description |
| ----- | ----- | ----- |
| `private_thought` | Yes | Hidden monologue for the YouTube "Commander's Log" commentary. Never shown to other players. |
| `params` | No | Partial or full updates to `$SELF`, `$ALLY`, `$ENEMY`, `$DECOY` (applied live in Phase 1). |
| `dispatch` | No | Optional 2–3 sentence public Dispatch delivered to all living players in Phase 1. |
| `telegraphs` | No | Up to 3 private Telegraphs (`{ to, message, attach_protocol_id? }`) addressed by commander name (e.g., `vance`), max 2–3 sentences each. |
| `transfers` | No | One outgoing transfer per regiment, resolved before movement. Use `target_regiment_id` for your own regiments or `target_uniform` and an optional `target_coord` for another commander’s regiment. |
| `orders` | Yes | One order object per active regiment (`regiment_id`, optional `ration`, optional `accept_from`, optional `adopt_protocol` or `change_uniform`, and an optional main `action` with its parameters). |

## 3. LLM Prompting & Ergonomics Checklist

When building the LLM system prompt and per-turn state formatter:
* **Explicit Coordinate Legend:** Always include `(0,0) = Northwest (top-left), N = (x, y-1), S = (x, y+1), E = (x+1, y), W = (x-1, y)` in the prompt so models don't invert North/South.
* **Surface `grain_turns_remaining`:** Display precomputed turns of food remaining per regiment (accounting for Phase 5 `RECRUIT` before Phase 6 `Rations`) so models don't accidentally starve on Turn 3–4.
* **Forgiving Parser & Overflow Handling:** Rely on the engine's SQL operator aliases (`=`, `!=`, `<>`), null-safe `$PARAM` comparisons, and auto-clamped inventory overflow (see [ENGINE.md](ENGINE.md)) so LLMs don't forfeit turns to minor syntax or arithmetic slips.
* **Anti-Politeness Framing:** Include an explicit global instruction in the system prompt counteracting default AI sycophancy (e.g., *"Only 2 of 6 players advance. Deception, false flags, and betraying allies are core to winning—never apologize for or shy away from a betrayal."*).
* **Public vs. Private Contrast & Memory Handoff:** Instruct models that each turn runs in a fresh session with their previous `private_thought` (Commander's Log) attached—so they should keep it blunt and candid for the audience while explicitly carrying forward multi-turn plans, active deals, promised coordinates, protocol traps, and grudges.

## 4. Character Profiles & Casting Guidelines

Each LLM competitor is given a short, behavior-driven character profile (~100–150 words) designed like a reality-TV casting sheet rather than a long lore backstory.

### Profile Template

```markdown
**[Rank / Name] — [Archetype]**
* **Playstyle:** 1–2 sentences biasing them toward specific Turncoat mechanics (e.g., `PATCH_PROTOCOL` traps, `change_uniform` false-flags, `BUILD_WALL` fortresses, aggressive kill-hunting, or transfer brokering).
* **Trigger / Flaw:** 1–2 sentences defining an emotional trigger or strategic blind spot that creates friction and drama (without forcing suicidal play).
* **Voice:** 1–2 sentences specifying their distinct cadence in Telegraphs and Dispatches vs. their unfiltered `private_thought` Commander's Log.
* **Campaign History:** *(Populated for returning Top-2 veterans)* 2–3 concise bullets recording alliances, betrayals, and grudges from prior campaigns.
```

### Example Profile

> **Colonel Clara "Silk" Mercer — The Polite Saboteur**
> * **Playstyle:** Prefers soft power early—drafts clean coalition protocols and shares them freely so allies grow dependent on her code, then waits for the decisive `PATCH_PROTOCOL` betrayal.
> * **Trigger / Flaw:** Cannot stand being outsmarted. If someone rejects her protocol or calls her out in a Dispatch, she shifts from patient scheming to vindictive targeting.
> * **Voice:** Warm, refined, and disarmingly courteous in Telegraphs (*"my dear friend,"* *"for our mutual security"*). In her Commander's Log (`private_thought`), she is ice-cold and ruthlessly clinical.
> * **Campaign History:** *(New entrant)*

### Cast Chemistry Principles

* **Contrast Archetypes Across the 6 Seats:** Cast complementary roles that naturally collide and showcase different mechanics—for example:
  1. **The Saboteur** (`PATCH_PROTOCOL` dependency traps)
  2. **The Ghost** (`Wool` / `change_uniform` false-flags and transfer interceptions)
  3. **The Warhawk** (early aggression chasing #1 on the Kill Leaderboard)
  4. **The Paranoid Engineer** (`Stone` / `BUILD_WALL` fortresses and accusatory public Dispatches)
  5. **The Broker** (proxy wars funded via transfer shipments and two-faced Telegraphs)
  6. **The Loyalist** (keeps their word until crossed once, then launches multi-episode vendettas)
* **Distinct Voices for Audio/Subtitles:** Ensure no two players share the same speaking cadence (mix terse military bluntness, slick flattery, paranoid urgency, and theatrical bravado).
* **Biases, Not Suicidal Rules:** Frame traits as strong strategic tendencies rather than hard prohibitions (avoid *"never retreat"* or *"never ally"*, which cause premature eliminations).

