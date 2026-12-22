# Turncoat

Turncoat is an LLM-driven, 6-player industrial war-room social-deduction strategy game built for serialized YouTube storytelling.

Players command up to 3 autonomous regiments across a $6 \times 6$ grid of depleting resources over 25-day campaigns. Regiments wear 36-color coat-and-trim uniforms (`Crimson`, `Navy`, `Olive`, `Khaki`, `Ivory`, `Charcoal`) and evaluate live boolean **Combat Protocols** over the field telegraph—allowing commanders to share coalition protocols, disguise regiments, and push silent mid-campaign protocol patches. Up to the Top 2 surviving commanders advance to the next campaign with their identities, memories, and grudges intact.

## Documentation

* **[Game Rules & Mechanics](engine/rules/current/RULES.md)** — Core player-facing ruleset (board, resources, walls, regiments, fog of war, telegraphs, protocols, combat, and turn resolution).
* **[Engine & Technical Spec](engine/ENGINE.md)** — Determinism, seeded RNG, resolution snapshots, expression parser, and end-of-turn state payloads.
* **[LLM & Broadcast Spec](engine/LLM_BROADCAST.md)** — JSON turn submission schema, Commander's Log (`private_thought`), prompting ergonomics, and character casting guidelines.

## Repository layout

```text
engine/   Simulation engine, versioned rulesets, LLM/broadcast specs, and tests
videos/   Documentary style guide, assets, and episode scripts/notes
local/    Local simulation database and other working data (ignored by Git)
```
