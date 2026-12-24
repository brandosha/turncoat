# Turncoat — Engine & Technical Specification

Implementation details for the Turncoat simulation engine, deterministic resolution, expression parsing, and state payloads. For the core game rules and formulas, see [RULES.md](rules/current/RULES.md).

## 1. Determinism & Seeded RNG

Every campaign is initialized with a deterministic master seed so entire matches can be replayed identically for debugging, regression testing, and YouTube rendering.

Seeded RNG is used for:
* Map generation (semi-balanced quadrant distribution of Quarries, Fields, and Pastures; outer-ring Mine spacing with minimum Manhattan distance `3`).
* Phase 2a `MOBILIZE` processing order (which decides head-on edge-crossing interceptions).
* Combat `chance(pct)` rolls, triangular tactical rolls $R = U_1 + U_2$ where $U_1, U_2 \sim \text{Uniform}(0.25, 0.75)$, stochastic kill rounding, and target tie-breaks.
* Retreat destination selection among tied priority squares.
* Cross-player transfer tie-breaks when multiple consenting regiments of the same uniform share the largest soldier count.
* Final campaign scoring tie-breaker (#5).

## 2. Core Data Model Notes

* **Regiment Private Identifiers:** `owner` (commander name ID, e.g., `clara`, `vance`—never a uniform color, preserving identity across campaigns and keeping person separate from uniform) and `regiment_id` are stored internally on each regiment and stripped from all enemy-facing views, combat receipts, and protocol evaluation contexts.
* **Movement & Retreat Tracking:**
  * `originSquare`: Recorded per regiment during Phase 2a `MOBILIZE(dir)` for Retreat Destination Priority #1.
  * `visited_retreat_squares`: A per-turn set tracked per regiment during Phase 4 `COMBAT`. Whenever a regiment successfully retreats from a square, that square is added to `visited_retreat_squares` so the regiment cannot ping-pong infinitely across follow-up combats. Cleared at the end of each turn.
* **Protocol Loadouts:** Each regiment stores protocol IDs and copies of any versions fixed at adoption. Live entries read the global registry. All entries resolve player `params` dynamically during Phase 4 `COMBAT`.

## 3. Resolution Ordering & Snapshots

* **Phase 1b Transfers:** Separate logistics orders validate after parameter updates against starting positions, soldiers, and stock. Cross-player handoffs check the recipient’s `accept_from` list independently of combat protocols. The engine applies all accepted debits before pooling incoming resources and troops per recipient. It calculates weighted strength and applies capacity once per recipient. A full same-owner troop transfer removes the donor and its main order before movement. After outgoing debits and before incoming credits, the engine records each regiment’s spendable stock. Order costs and combat losses reduce that stock. Incoming resources never increase it during the turn.
* **Phase 4 Primary vs. Follow-Up Combat:**
  1. Resolve all primary triggered squares in deterministic coordinate order from `(0,0)` to `(5,5)`.
  2. Any retreat landing on an occupied square enqueues that destination square into a **Phase 4b** follow-up combat queue, resolved in FIFO / deterministic coordinate order until no follow-up checks remain.
* **Capital Sieges:** Resolve control after combat and before recruitment. Only the controller can recruit. Three consecutive days of siege transfer control. The original owner reclaims it immediately on surviving there. Publish control and siege progress while keeping the pending attacker private. Captures are informational and score zero.
* **Phase 6 Harvest and Upkeep:** Surviving regiments that did not attack, get targeted, or attempt a retreat harvest at full yield on the tile where they finish. Split detachments inherit the parent’s combat restriction. Rations can draw from all available grain immediately after harvest.
* **Auto-Clamp Overflow:** To avoid brittle exact-arithmetic rejections, any incoming resource gain (passive harvest, `RECRUIT`, `SPLIT`, transfers, or loot) that exceeds $\text{soldiers} \times 50$ automatically drops **only the incoming excess** proportionally across the incoming resource types, preserving existing stockpiles.

## 4. Protocol Expression Parser

* **Safe AST Evaluation:** Protocols are parsed into a restricted boolean/arithmetic AST (no arbitrary code execution).
* **Supported Grammar:**
  * Boolean/Comparison: `IS`, `IS NOT`, `IN (...)`, `NOT IN (...)`, `>`, `>=`, `<`, `<=`, `AND`, `OR`, `NOT`, `(...)`.
  * Arithmetic: `+`, `-`, `*`, `/` over numeric variables and numeric literals.
  * **Parser Ergonomics (SQL Aliases):** Silently accept `=` as an alias for `IS`, and `!=` / `<>` as aliases for `IS NOT` to prevent unnecessary syntax rejections.
* **Null Safety:** If a referenced `$PARAM` (or `.coat` / `.trim`) is `null` or unbound at evaluation time, any comparison involving it evaluates to `FALSE` rather than throwing an error.
* **Operator Caps:**
  * Single protocol (`DRAFT_PROTOCOL` / `PATCH_PROTOCOL`): max **8 `AND`/`OR` operators per tier**.
  * Combined regiment loadout (`adopt_protocol`): max **16 `AND`/`OR` operators per tier** (including the implicit `OR` connectors merging `protocol_ids[]`).

## 5. End-of-Turn State & Intel Receipts

At the end of Phase 7, the engine emits a per-player state payload containing:
* **Global Board State:** Terrain types, wall `HP` and `active` status (only the owner sees its gate key), and coarse `supply` tier (`Full` / `High` / `Med` / `Low` / `Empty`) for all 36 squares.
* **Fog-of-War Vision:** For every square within Manhattan distance 2 of an own regiment (distance 1 unblocked, straight distance 2 unblocked, and diagonal distance 2 **only if both 2-step orthogonal paths are unblocked**): exact numeric `supply` and non-own uniform aggregates formatted as:
  `"(2,3): { 'Crimson/Khaki': { soldiers: 18, last_actions: ['RECOVER', 'RECRUIT'] }, 'Navy/Charcoal': { soldiers: 7, last_actions: ['BREACH_WALL'] } }"`
* **Own Regiment Telemetry:** Full state for each own regiment plus a precomputed **`grain_turns_remaining`** helper field (based on current `soldiers * ration`) to reduce arithmetic mistakes.
* **Public Leaderboard:** `Campaign Score` (`kills`), `kills`, `capitalsCaptured`, live projected `rank`, and `advancing` status by commander name (only `#1` projected to advance while 3+ players are alive; Top 2 when $\le 2$ survive—never revealing uniforms or exact enemy soldier/resource counts).
* **Combat Receipts:** Participating uniforms, triggered protocol tiers, per-round tactical rolls, per-regiment kill counts, casualties, retreats, strength drains, and loot payouts.
* **Communications & Synced Protocols:** Delivered Telegraphs, public Dispatches, and the player's current `protocols` library (silently reflecting any `PATCH_PROTOCOL` version/formula updates).
