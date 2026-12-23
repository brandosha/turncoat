# Turncoat Operator Guide

This guide covers running simulations, collecting LLM turns with `agy` or Codex, inspecting history, and carrying Top-2 survivors into subsequent campaigns.

## Setup

Install Node.js 24 or later and run commands from the repository root:

```sh
npm install
npm run --silent turncoat -- --help
npm run --silent turncoat -- init --run campaign-01 --seed 42 --file engine/commanders1.json
npm run --silent turncoat -- status --run campaign-01
```

All named runs share the Git-ignored SQLite database at `local/turncoat.sqlite` (override with `--db FILE` or `TURNCOAT_DB`).

## Roster Format (`commanders1.json`, `commanders2.json`, ...)

Each roster JSON file contains an array of **6 commanders**, each with:
* `id`: Stable commander slug (`clara`, `vance`, etc.)—used for Telegraphs, Dispatches, Kill Leaderboard, and multi-campaign continuity.
* `name`: Display name.
* `color`: Distinct starting uniform color from `Crimson`, `Navy`, `Olive`, `Khaki`, `Ivory`, `Charcoal`.
* `profile`: Behavior-driven character sheet (~100–150 words).
* `initial_log` *(optional)*: Starting Commander's Log shown on Day 1 (ideal for carrying over a returning veteran's final log or memory from the previous campaign).

## Collect and Advance a Turn

```sh
# Collect concurrently from all outstanding commanders using agy
npm run --silent turncoat -- collect --run campaign-01 --model gemini-4-neon-medium

# Or collect one commander with explicit reasoning effort
npm run --silent turncoat -- collect --run campaign-01 --player clara --model gemini-4-neon-medium --effort medium

# Collect one commander using the Codex TypeScript SDK
npm run --silent turncoat -- collect --run campaign-01 --player clara --collector codex

# Inspect a commander's fog-of-war snapshot or submit JSON manually
npm run --silent turncoat -- snapshot --run campaign-01 --player clara
npm run --silent turncoat -- submit --run campaign-01 --day 1 --player clara --file turn.json

# Resolve the day once all living commanders have submitted
npm run --silent turncoat -- advance --run campaign-01

# Or force-close a day with missing submissions
npm run --silent turncoat -- advance --run campaign-01 --close-collection
```

Each `collect` turn runs in an isolated temporary directory with a per-turn read-only `turncoat` MCP server exposing `get_dossier`, `get_rules`, `get_telegraph_history`, `get_dispatch_history`, `get_my_logs`, and `get_combat_history`.

`agy` is the default collector. Codex uses an existing Codex login or `CODEX_API_KEY` and defaults to `low` reasoning effort. Pass `--effort` for another level supported by your model. Pass `--model` or set `TURNCOAT_CODEX_MODEL` to override your configured Codex model. Set `TURNCOAT_TURN_TIMEOUT_MS` to change the per-turn timeout from 120,000 milliseconds. Use separate `--player` invocations to mix collectors in the same day.

## Multi-Campaign Carryover (Top 2 Advance)

When a campaign finishes ($\le 2$ survivors or Day 25), export the advancing survivors (preserving their `id`, `name`, `color`, `profile`, and final `private_thought` as `initial_log`):

```sh
npm run --silent turncoat -- export-survivors --run campaign-01
```

Paste those 1–2 entries into `engine/commanders2.json`, polish their `profile` / `initial_log` with any campaign grudges, add 4 fresh newcomers using the remaining colors, and initialize `campaign-02`.

## Inspect, Export & Replay Verification

```sh
npm run --silent turncoat -- inspect --run campaign-01 --limit 50
npm run --silent turncoat -- submissions --run campaign-01 --day 1
npm run --silent turncoat -- collections --run campaign-01 --day 1
npm run --silent turncoat -- advances --run campaign-01
npm run --silent turncoat -- player-history --run campaign-01 --player clara
npm run --silent turncoat -- export-perspective --run campaign-01 --player clara
npm run --silent turncoat -- verify-replay --run campaign-01
```

`verify-replay` replays all recorded submissions in an in-memory database following the exact saved ruleset schedule and confirms state and events match byte-for-byte.
