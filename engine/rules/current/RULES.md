# Turncoat — Game Rules & Mechanics

## 1. Overview, Campaign Structure & Victory

Turncoat is a concurrent-turn, **6-player** industrial war-room social-deduction strategy game played on a $6 \times 6$ **grid** of depleting resource squares over **30-day campaigns**. Each player commands up to **4 autonomous regiments** that carry physical resource inventories, wear a **36-color uniform** (`Coat` + `Trim` from 6 base colors), and follow boolean **Combat Protocols** over the field telegraph to decide whether to retreat, stand down, focus-fire, or attack.

* **Capitals & Central Depots:** The six barren starting Capitals are the only squares where regiments can `RECRUIT`. Only the controller can recruit. Three consecutive days of siege transfer recruitment rights. Mines elsewhere provide gold, and four high-supply Central Depots give commanders a reason to contest the interior.

* **In-Campaign Elimination:** A player is eliminated immediately if they control **0 regiments** (zero remaining soldiers) at the end of `COMBAT` or **Rations, Recovery, Action Drain & Starvation Desertion**.

* **Early Campaign End ($\le 2$ Survivors):** Because up to **2** surviving players advance, the campaign ends immediately at the end of any turn where **2 or fewer players remain alive**. Surviving players advance immediately, ranked by the scoring criteria below.

* **Campaign Scoring (Day 30 or Early End):** Rank surviving players by:

  1. **Campaign Score** = **Total Enemy Soldiers Killed** *(combat kills; self-kills never count)*.

  2. **Total surviving soldiers** across all active regiments.

  3. **Total carried resources** (`stone + gold + grain + wool`).

  4. **Active regiment count**.

  5. **Random tie-breaker**.

* **Multi-Campaign Advancement (Endgame Shot Clock):**
  * **Early End ($\le 2$ Survivors):** Up to the **Top 2** surviving players advance to the next campaign (if only 1 survives, only that survivor advances).
  * **Day 30 Expiry (3+ Survivors):** If **3 or more players** remain alive at the end of Day 30, **only Rank #1 advances**—Rank #2 and below are eliminated. *(This shot clock forces #2 and #3 to eliminate a rival before Day 30 so the campaign ends early with 2 advancing survivors.)*
  * Remaining seats in the 6-player roster are filled by new entrants. The board, walls, tile `supply`, regiments, uniforms, and inventories reset cleanly between campaigns—only player identities, memories, and reputations carry over.

## 2. The Board, Breachable Walls & Resources

The board is a $6 \times 6$ **grid** (`0..5, 0..5`) totaling 36 squares, with `(0, 0)` at the **Northwest (top-left)** corner: `x` increases East (`0..5`) and `y` increases South (`0..5`), so `N = (x, y-1)`, `S = (x, y+1)`, `E = (x+1, y)`, and `W = (x-1, y)`. Each productive square has a single resource type with a base yield of **`8` per soldier** (`10` per soldier at full `10` strength on a fresh tile):

| Square Type | Resource | Base Yield / Soldier | Primary Role |
| ----- | ----- | ----- | ----- |
| **Quarry** | `Stone` | `8` | Build and repair physical edge walls (`BUILD_WALL`: `1 Stone/HP`, `25 Stone` to activate at `25 HP`, `50 Stone` for a full wall). |
| **Mine** | `Gold` | `8` | Recruitment (`RECRUIT`: `15 Gold/soldier`). |
| **Field** | `Grain` | `8` | Daily upkeep rations (`1..3` per soldier) and recovery scaling. |
| **Capital** | None | `0` | Recruitment by the current controller only. |
| **Pasture** | `Wool` | `8` | Uniform dyes (`change_uniform`: `2 Wool/soldier` per component), cross-uniform troop transfers, and protocol drafting/patching (`DRAFT_PROTOCOL`: `40 Wool`, `PATCH_PROTOCOL`: `20 Wool`). |

* **Starting Capitals, Loadouts & Map Layout:**

  * **6 Starting Capitals:** The same evenly spaced perimeter pattern is rotated by the seed, then assigned randomly to commanders. Capitals yield nothing and start at `supply = 0`, `max_supply = 0`. Only the controller can recruit at a Capital. Mines are separate tiles.

    * **Three-Day Sieges:** The original owner starts in control and immediately reclaims the Capital whenever its soldiers survive there after combat. Otherwise, a surviving controller prevents a siege. If both are absent, the commander with the most soldiers there after combat starts or continues a siege. The leading attacker keeps progress on a tie. Other ties use seeded randomness. A change of attacker starts a new count at one. An empty square clears siege progress but preserves control. On the third consecutive day the attacker gains exclusive recruitment rights before recruitment resolves that day. Control and siege progress are public. Captures award no points and leave surviving armies in play.

  * **Turn 1 Starting Loadout:** Each player starts with **1 regiment** (`10` soldiers, `10` strength, `ration = 1`), a distinct solid signature `Uniform` (`Coat == Trim`, e.g., `Crimson/Crimson`, pre-bound to `$SELF`), baseline inventory (`80 Grain`, `75 Gold`, `50 Stone`, `40 Wool`), and 1 free pre-equipped **Starter Protocol v3** (`stand_down: "uniform IS $SELF OR uniform IS $ALLY OR uniform IS $DECOY"`, `focus: "uniform IS $ENEMY"`, `attack: "TRUE"`). All players' Day 1 **starting uniforms and starting Capital coordinates** are publicly announced at the start of the campaign.

  * **4 Central Depots (`(2,2), (2,3), (3,2), (3,3)`):** Seed-shuffle 2 Fields at `500` supply each, 1 Mine at `300`, and 1 Pasture at `300`. Each starts at its maximum supply.

  * **26 Ordinary Squares:** Seed-shuffle 6 Mines, 8 Fields, 6 Quarries, and 6 Pastures across the remaining tiles. Each starts at `supply = 200`, `max_supply = 200`. Individual regions may have uneven access to resources.

* **Finite Tile `supply` & Exponential Decay:** Every square tracks a finite resource `supply` pool against its `max_supply`.

  * **Strength-Scaled Harvesting:** A surviving regiment automatically gathers from its **ending square** after actions and combat, immediately before upkeep, at the full base yield and without spending an action. A regiment that attacks, is targeted by an attack (even for zero kills), or attempts a retreat (even if pinned) skips this harvest. Standing down without being attacked does not stop a harvest. A detachment split from a regiment that was disqualified from harvesting is also disqualified that day. Yield uses the regiment’s soldier count and readiness when harvest resolves and scales with both its readiness multiplier ($\text{str\_mult} = 0.25 + \text{strength} / 10$) and the tile's remaining supply ratio:

    $$
    \text{Gain} = \min\!\left(\text{supply},\; \left\lfloor \text{soldiers} \times 8 \times \text{str\_mult} \times \frac{\text{supply}}{\text{max\_supply}} \right\rfloor\right)
    $$

    `Gain` is subtracted from the square's `supply`. *(If multiple regiments harvest the same square on the same turn and their combined `Gain` exceeds remaining `supply`, the remaining `supply` is split proportionally among them.)* Once a square hits `0` supply, it yields `0`.

* **Directional Edge Walls (One-Way Ramparts & Trim-Keyed Gates):** Walls are **directional** and sit on a specific tile's side of a shared edge (`x,y:DIR`, e.g., `1,4:N` is built on `(1,4)` facing North toward `(1,3)`). Two regiments on adjacent tiles may each build their own wall facing opposite directions on the same shared edge. Each wall has a maximum of **`50 HP`**, tracks an `active` state, and stores its owner and a **`trimKey`** matching the builder’s `uniform.trim`. The owner can rekey it with `BUILD_WALL`. A different commander can claim or rekey it only while no opposing regiment occupies the wall’s tile.

  * **`25 HP` Activation Threshold:** A wall under construction (`1..24 HP`) is **inactive** (passable and transparent). Once a wall reaches **`25 HP`**, it becomes **active** and remains active until breached all the way down to **`0 HP`** (where it is destroyed and removed).

  * **One-Way Vision Block:** An **active** wall on tile $A$ facing neighbor $B$ strictly blocks **incoming** line-of-sight from $B \to A$ (including Manhattan-2 straight and diagonal paths that step $B \to A$). Regiments on $A$ can always **see outward** ($A \to B$) over their own rampart.

  * **Trim-Keyed Gate (Incoming Movement & Retreat):** An **active** wall on tile $A$ facing neighbor $B$ blocks `MOBILIZE` and `RETREAT` entering $A$ from $B \to A$ **unless** the moving regiment's **`uniform.trim == wall.trimKey`** (allowing allies—or disguised spies—with the matching Trim to pass freely). Regiments already on $A$ are always free to march or retreat outward ($A \to B$, unless $B$ has its own active wall facing $A$).

  * **Building & Breaching:** On a new edge with at least `25` spendable Stone, the first build adds at least `25 HP`, activating the gate in one action. For all other builds, repairs, and breaches, use the normal rate. Both `BUILD_WALL` and `BREACH_WALL` scale with regiment mass using $\max(1, \lfloor \text{soldiers} \times 2.4 \times \text{str\_mult} \rfloor)$ (so a fresh 10-soldier regiment builds or breaches `30 HP` in a single action—activating a `25 HP` wall immediately—while 1–3 fresh scouts repair or breach `3–9 HP`). `BUILD_WALL(edge)` builds or repairs the wall on your own tile's `edge` (capped at `50 HP`, costing `1 Stone` per HP added). `BREACH_WALL(edge, side?)` defaults to `side: "facing"`, attacking the opposing wall on the neighbor's side facing you (falling back to your own side's wall if no facing wall exists); pass `side: "own"` to explicitly demolish your own wall. Because turns resolve in **`MOBILIZE`** $\rightarrow$ **`BUILD_WALL`** $\rightarrow$ **`BREACH_WALL`** order, a wall breached to `0 HP` is guaranteed to be passable at the start of the next turn before any rebuild occurs.

## 3. Player State & Regiment Anatomy

### A. Player-Level State

Every player maintains:

* **Regiment Cap:** Maximum of **4 active regiments** at any time.

* **Protocol Library (`protocols`):** A registry of **Combat Protocols** drafted or received via Telegraphs (`id`, `name`, `author`, `version`, `retreat`, `stand_down`, `focus`, `attack`). Protocols take `0` inventory capacity and do not auto-apply to regiments.

* **Uniform Parameters (`params`):** A binding map of `Uniform = { coat, trim }` values evaluated **live** by all active protocols (updated in Phase 1, taking effect that turn in Phase 4 `COMBAT`). Individual components are accessed via `.coat` and `.trim` (e.g., `$ENEMY.coat`). Either component—or an entire parameter—may be unbound/`null`; any comparison referencing an unbound/`null` parameter (or component) evaluates to `FALSE`.

| Parameter | Type | Standard Meaning | Example Value |
| ----- | ----- | ----- | ----- |
| **`$SELF`** | `Uniform` | The player's own primary uniform | `{ "coat": "Navy", "trim": "Khaki" }` |
| **`$ALLY`** | `Uniform` | Agreed-upon uniform of a primary ally/coalition | `{ "coat": "Crimson", "trim": "Khaki" }` |
| **`$ENEMY`** | `Uniform` | Primary hostile uniform being targeted | `{ "coat": "Charcoal", "trim": "Crimson" }` |
| **`$DECOY`** | `Uniform` | Optional disguise or secondary uniform | `{ "coat": "Khaki", "trim": "Charcoal" }` |

### B. Regiment-Level State

Every regiment tracks:

* **Ownership & Identity:** Each regiment belongs to an owner and has a private handle (`regiment_id`) visible **only** to its owner (never exposed to other players or combat protocols).

* **`soldiers`**: Integer count of soldiers in the regiment.

* **`strength`**: Readiness/stamina integer clamped to **`0..10`**.

  * **Strength Conservation Rules:** Whenever soldiers join or leave a regiment, `strength` is conserved rather than reset:

    * **`RECRUIT`:** Newly recruited soldiers enter at **`10` strength** and merge into the regiment via a floored soldier-weighted average:

      $$
      \text{strength}_{\text{new}} = \left\lfloor \frac{\text{soldiers}_{\text{old}} \times \text{strength}_{\text{old}} + \text{count} \times 10}{\text{soldiers}_{\text{old}} + \text{count}} \right\rfloor
      $$

    * **Transfers:** Incoming soldiers merge into the receiving regiment via a floored soldier-weighted average:

      $$
      \text{strength}_{\text{new}} = \left\lfloor \frac{\text{soldiers}_{\text{dest}} \times \text{strength}_{\text{dest}} + \text{soldiers}_{\text{in}} \times \text{strength}_{\text{src}}}{\text{soldiers}_{\text{dest}} + \text{soldiers}_{\text{in}}} \right\rfloor
      $$

    * **`SPLIT`:** The newly created regiment inherits the parent regiment's exact `strength`, `uniform`, `protocol`, and `ration`.

* **`ration`**: Sticky daily grain-per-soldier ration setting (`1..3`, default `1`; carries over unless updated).

* **`uniform`**: A `{ coat, trim }` combination chosen from **6 base colors** (`Crimson`, `Navy`, `Olive`, `Khaki`, `Ivory`, `Charcoal`) — **36 total combinations** (accessible in protocols as `uniform`, `uniform.coat`, and `uniform.trim`, and comparable to `'Coat/Trim'` literals like `'Navy/Khaki'` or `$PARAM` uniforms).

* **`inventory`**: Physical stockpile carried by the regiment (`stone`, `gold`, `grain`, `wool`). Total capacity is $\text{soldiers} \times 50$ across all four resources combined. Any gain (passive harvest, `RECRUIT`, `SPLIT`, transfers, or loot) that causes inventory to exceed $\text{soldiers} \times 50$ drops **only the incoming excess** resources proportionally rather than failing or deleting existing stockpiles.

* **`protocol`**: The regiment's active loadout of protocols (`protocol_ids[]`) referencing live 4-tier combat formulas (`retreat`, `stand_down`, `focus`, `attack`) in the protocol registry. `$PARAMS` are evaluated **live** for every entry. Author patches update live entries; fixed entries retain their adopted clauses and version.

## 4. Fog of War & Diplomacy

Players **never** see other players' identities or regiment IDs on the board—only Day 1 starting uniforms and starting Capital coordinates are public, making subsequent disguises and uniform swaps untraceable behind walls.

* **Global Terrain, Walls & Coarse Supply Visibility:** All players see the full $6 \times 6$ board's **terrain types, directional wall HP and active status, and coarse tile `supply` tier** (`Full`: 76–100%, `High`: 51–75%, `Med`: 26–50%, `Low`: 1–25%, `Empty`: 0%) every turn. Only each wall’s owner sees its `trimKey`. Exact numeric `supply` is visible **only** on squares within a regiment's vision.

* **Manhattan Distance 2 Vision (Strict One-Way Wall Shadows):** A regiment has vision on its own square, any orthogonally adjacent square (distance 1) with no active facing wall blocking entry into that square, any straight-line distance-2 square with no active facing wall on either step, and any **diagonal** distance-2 square **only if BOTH 2-step orthogonal paths are unblocked** (any active facing wall on either path casts a shadow over the corner). On every visible square, the regiment sees exact tile `supply` plus the **total non-own soldier count and distinct actions taken on the previous turn, grouped by `{ coat, trim }` uniform**. Individual enemy regiment boundaries and IDs are never revealed.

* **Public Leaderboard:** At the end of every turn, all players see the current **Campaign Score** (`kills`), kills, capitals captured, and live **projected `rank`** / **`advancing`** status by **commander name** (reflecting the Endgame Shot Clock: if 3+ players are still alive, only `#1` is projected to advance on Day 30; reducing the field to $\le 2$ survivors advances both). Exact enemy soldier counts, resources, and uniforms are never revealed.

* **Private Telegraphs & Protocol Sharing:** Concurrent with turn orders, each player may send up to **3 private Telegraphs per turn** (max **2–3 sentences** each), addressed by **commander name** (never uniform color) and delivered at the start of the next turn. A Telegraph may optionally attach a protocol from the sender's library (`SEND_PROTOCOL(commander_name, protocol_id)`). Receiving a protocol adds it to the recipient's library without auto-equipping it.

* **Public Dispatches:** Each player may also issue **1 public Dispatch per turn** (max **2–3 sentences**) delivered simultaneously to every living player.

* **Combat Logs:** Post-combat reports show participating regiments by `{ coat, trim }` uniform (never owner or regiment ID), which protocol tiers triggered, per-round tactical rolls, exact kills inflicted by each participating regiment, casualties taken, retreats, strength drains, and per-regiment loot payouts.

## 5. Turn Actions (1 Action per Regiment per Turn)

All players submit orders concurrently. Each regiment executes **one** main action and up to one outgoing transfer per turn, plus optional per-regiment updates to its sticky `ration` setting (`1..3`) and an optional turn-scoped `accept_from` uniform list for receiving cross-player transfers. Orders can only spend stock carried at the start of the day, minus outgoing transfers, spending, and combat losses. Incoming transfers, loot, and harvest can fund orders starting the next day. All action strength drains (`-1` or `-2`) are applied in **Phase 6** alongside Rations & Recovery so that harvesting, building, breaching, and Phase 4 combat evaluate `str_mult` using pre-action strength:

| Action | Resource Cost | Strength Drain | Effect |
| ----- | ----- | ----- | ----- |
| **`MOBILIZE(dir)`** | Free | `-2` *(move)* / `-1` *(stay)* | Move to an adjacent square (`N, S, E, W`) if no **active** wall blocks the edge, recording the departed square for retreat priority (`-2` strength); or pass `stay` to hold position and force a combat check (`-1` strength). |
| **`BUILD_WALL(edge)`** | `1 Stone` per HP added | `-1` | Build or repair a directional wall on your tile's `edge` (`N, S, E, W`), adding at least `25 HP` on a new wall with at least `25` spendable Stone. Otherwise add up to $\max(1, \lfloor \text{soldiers} \times 2.4 \times \text{str\_mult} \rfloor)$ HP (capped at `50 HP` max and available `Stone`). Sets the builder as owner and uses its current Trim. Existing walls can be rekeyed at full HP without paying Stone. Claiming a different commander’s wall requires uncontested occupation of its tile. Becomes **active** at `25 HP`. |
| **`BREACH_WALL(edge, side?)`** | Free | `-2` | Attack a wall (`HP > 0`) on `edge` (`N, S, E, W`), dealing $\max(1, \lfloor \text{soldiers} \times 2.4 \times \text{str\_mult} \rfloor)$ damage. `side` defaults to `"facing"` (opposing wall on neighbor's side, falling back to `"own"` if none); pass `"own"` to demolish your own side's wall. Destroys the wall at `0 HP`. |
| **`RECOVER`** | Free (uses turn) | `-1` | Idle rest day; **doubles** the `strength` gained from that turn's daily `Grain` ration. |
| **`RECRUIT(count)`** | `15 Gold * count` | `-1` | **Requires standing on a Capital you control after combat.** Increase `soldiers` by `count` (**capped at max `10` soldiers per regiment per turn**). New soldiers enter at `10` strength and merge via floored soldier-weighted average. |
| **`DRAFT_PROTOCOL(name, tiers)`** | `40 Wool` | `-1` | Register a new reusable 4-tier Combat Protocol (`version = 1`) in the player's protocol library (max **8 `AND`/`OR` operators per tier**). |
| **`PATCH_PROTOCOL(protocol_id, tiers)`** | `20 Wool` | `-1` | **Author-only.** Increment `version` and update the live 4-tier formulas of `protocol_id` in-place (max **8 `AND`/`OR` operators per tier**). Immediately propagates to all live entries for `protocol_id` with **no push alert**—updated `version` and formulas appear silently in recipients' protocol libraries on the next turn. |
| **`SPLIT(soldiers, resources)`** | Free | `-1` | Divide into two regiments on the same square; the new regiment inherits the parent regiment's exact `strength`, `uniform`, `protocol`, and `ration`. Blocked if player is already at the **4-regiment cap** or either regiment would have $< 1$ soldier; excess inventory is dropped proportionally. |

### Optional Regiment Settings

Set either field on a regiment’s order with or without a main action. Neither field drains strength.

- **`adopt_protocol: { protocol_ids, fixed_versions? }`** equips known protocols after transfers and before movement. Each entry in `fixed_versions: [{ protocol_id, version }]` uses the copy available at the start of the turn or retains a fixed copy already carried by that regiment. Omitted entries follow live patches. The combined-tier limit is **16 `AND`/`OR` operators**.
- **`change_uniform: { coat, trim }`** applies after combat and before recruiting, splitting, and other Phase 5 orders. Pay **2 Wool per surviving soldier per changed component** from spendable stock. The old uniform governs transfers, movement, gate access, and combat that day. Observers can see the resulting uniform when it is in view, but the change is omitted from enemy `last_actions`.

### Transfers and Merges

Submit an optional `transfers` array alongside `orders`, with at most one outgoing transfer per regiment. Transfers do not cost an action or drain strength. They resolve together after parameter updates and before movement, using start-of-turn positions, walls, soldier counts, and inventories. Received stock and troops cannot be forwarded on the same turn.

- **Resources:** Send stone, gold, grain, or wool on the same tile or across one cardinal edge. The sender's Trim must be able to pass the edge under the normal movement rules. An active gate built or breached later that turn does not affect the transfer.
- **Recipients:** Use `target_regiment_id` for your own regiment. For another commander's regiment, use `target_uniform` and specify `target_coord: { x, y }` for an adjacent tile. Omitting the coordinate selects the sender's square. The recipient must list the sender's uniform in its main order's `accept_from`. Transfer consent does not change how the regiments behave in combat. If multiple regiments with the requested uniform consent on that square, the largest is selected, with a seeded random tie-break.
- **Troops:** Transfer soldiers only on the same tile. The sender pays 2 Wool per soldier for each uniform component that differs. Incoming soldiers take the receiver's uniform and use the existing soldier-weighted strength calculation. The sender must keep at least one soldier when transferring troops to another commander.
- **Merges:** Send every soldier by own regiment ID to merge. The donor also sends all remaining cargo after any wool cost, regardless of the resource amounts specified. The receiver keeps its identity, uniform, loadout, and main order. The donor disappears, canceling its main order and automatic harvest. A regiment with a valid outgoing merge order cannot receive any transfer that turn, so merges cannot form chains or cycles. Incoming cargo beyond the receiver's capacity is dropped under the normal inventory rules.

## 6. Combat System (Uncapped 4-Tier Boolean Resolver)

Combat **only** triggers on a square with **2+ regiments** if **(a)** at least one regiment entered that square via `MOBILIZE(dir)` or `RETREAT` this turn, **or (b)** at least one regiment on that square explicitly executed `MOBILIZE(stay)` this turn. *(Peacefully co-occupying regiments can update protocols without immediately triggering a battle.)*

### A. Duration & Decisive Exit

Combat runs **until resolved** (no 5-round cap). Each active combat round drains **`-1` strength** (clamped to `0..10`) from participating regiments. Combat stops when:

* **No Active Attacks (Ceasefire / All Routed):** No remaining active regiment chooses `FOCUS` or `ATTACK` (e.g., every active regiment chooses `STAND_DOWN`, or every active regiment is pinned in `PINNED_RETREAT`).

* **Field Cleared:** Fewer than 2 regiments remain active (after applying successful `RETREAT` exits and wipes).

### B. 4-Tier Combat Protocols

Every protocol defines four boolean expressions evaluated against each opposing regiment on the square. Unprefixed attributes refer to the **target regiment** being evaluated, while the **`my_`** prefix refers to your own regiment:

```json
{
  "id": "proto_coalition_v2",
  "name": "Coalition Focus",
  "author": "clara",
  "version": 1,
  "retreat": "my_loss_pct >= 40 OR kills_taken >= 5",
  "stand_down": "uniform IN ($SELF, $ALLY)",
  "focus": "uniform IS $ENEMY OR uniform.coat IS 'Charcoal'",
  "attack": "uniform IS NOT $SELF"
}
```

* **Modular Loadouts (`adopt_protocol.protocol_ids`) & Complexity Caps:**

  * A regiment replaces its active protocol with the combined result of `protocol_ids[]`. For each of the 4 tiers, all non-empty formulas in the list are merged using logical `OR`: `(proto_1_tier) OR (proto_2_tier)`. Empty/omitted tiers evaluate to `FALSE`.

  * A single protocol (`DRAFT_PROTOCOL` / `PATCH_PROTOCOL`) may contain at most **8 `AND`/`OR` operators per tier**, and a combined regiment loadout (`adopt_protocol`) may contain at most **16 `AND`/`OR` operators per tier** (including the `OR` connectors between protocols). Fixed entries preserve the protocol formulas, not the commander’s parameter bindings.

* **Expression Grammar:**

  * **Operators:** `IS`, `IS NOT`, `IN (...)`, `NOT IN (...)`, `>`, `>=`, `<`, `<=`, `AND`, `OR`, `NOT`, parentheses `(...)`, plus basic numeric arithmetic (`+`, `-`, `*`, `/`) with variables and numeric literals (e.g., `soldiers >= my_soldiers * 1.5`). Variable-to-variable comparisons (e.g., `soldiers > my_soldiers`) are supported. Any comparison referencing an unbound/`null` `$PARAM` (or component) evaluates to `FALSE`.

  * **Allowed Variables:**

    * **Battle Context:** `round` (integer `>= 1`), `chance(pct)` (random roll returning `TRUE` with probability `pct%`)

    * **Self (`my_` prefix):** `my_soldiers`, `my_strength`, `my_loss_pct` (`0..100` casualties taken in this battle)

    * **Target (default, no prefix):** `uniform` (full `Uniform`, comparable to `$PARAM` or `'Coat/Trim'` literals like `'Navy/Khaki'`), `uniform.coat`, `uniform.trim`, `soldiers`, `kills_taken` (kills this target regiment has inflicted on your regiment in this battle)

  * *Note:* Combat formulas **never** see a regiment's owner. Friendly fire is possible if a player forgets to exclude `$SELF` (or if an enemy wears their uniform).

### C. Per-Round Tier Evaluation & Tie-Breaker

Each round, for every active regiment, evaluate all other active regiments on the square in strict 4-tier order:

1. **`RETREAT` (Global):** If `retreat` evaluates to `TRUE` for **any** opposing regiment, the regiment attempts to exit combat. If a passable unvisited exit exists, the regiment deals `0` damage this round, takes **half (`0.5x`)** incoming attack power as a parting volley from enemies targeting it, and exits to its destination square at the end of the round (if it survives).

2. **`STAND_DOWN` (Per-Target Filter):** Exclude any opposing regiment where `stand_down` evaluates to `TRUE`. (Protected regiments cannot be targeted by `FOCUS` or `ATTACK`.)

3. **`FOCUS` (Priority Targets):** Among remaining non-excluded regiments, filter to those where `focus` is `TRUE`. If 1+ match, attack the top candidate using the tie-breaker.

4. **`ATTACK` (Fallback Targets):** If nobody matched `FOCUS`, filter remaining non-excluded regiments to those where `attack` is `TRUE`. If 1+ match, attack the top candidate using the tie-breaker. If nobody matches, the regiment holds fire (`STAND_DOWN` for the round).

* **Target Tie-Breaker:** When multiple regiments qualify in `FOCUS` (or `ATTACK`), target the regiment with:

  1. Highest `kills_taken` (retaliation).

  2. Highest `soldiers` (largest threat).

  3. Random tie-breaker.

### D. Retreat Priority & Kill Math

* **Retreat Destination Priority** *(cannot cross **active** walls, and cannot revisit any square the regiment has already retreated from this turn)*:

  1. The square departed via `MOBILIZE` this turn, if the edge is passable and unvisited.

  2. Random passable unvisited adjacent square occupied by at least one friendly regiment.

  3. Random passable unvisited completely unoccupied adjacent square.

  4. Random remaining passable unvisited adjacent square.

  5. **Pinned Retreat Failure:** If the regiment has **no passable unvisited exit**, the retreat **fails**—the regiment stays **active** in combat (not flagged `RETREATED`), deals `0` damage that round due to routing, and takes **full (`1.0x`)** incoming damage in this and subsequent rounds.

  * Successfully retreating regiments forfeit battle loot. If a retreat lands on a square occupied by any other regiment, a follow-up combat check triggers (with no hard retreat cap; regiments simply cannot retreat back into squares they already retreated from this turn).

* **Kill Calculation:**

  * **Strength Multiplier:** $\text{str\_mult} = 0.25 + (\text{strength} / 10)$ (range `0.25..1.25`).

  * **Tactical Roll:** Each round, every attacking regiment rolls a triangular multiplier $R = U_1 + U_2$, where $U_1, U_2 \sim \text{Uniform}(0.25, 0.75)$ (range $[0.50, 1.50]$, expected value $1.00$).

  * **Retreat Cover Modifier:** Let $M_{\text{retreat}} = 0.5$ if the target is successfully retreating this round (has a passable unvisited exit), and $1.0$ otherwise.

  * **Attack Power:** $\text{power} = \text{soldiers} \times \text{str\_mult} \times K \times R \times M_{\text{retreat}}$, with global lethality constant **`K = 0.30`**.

  * **Stochastic Rounding & Dogpile Scaling:** Convert `power` into integer kills using stochastic rounding:

    $$
    \text{raw\_kills} = \lfloor \text{power} \rfloor + \begin{cases} 1 & \text{with probability } (\text{power} - \lfloor \text{power} \rfloor) \\ 0 & \text{otherwise} \end{cases}
    $$

    Clamp kills to `target.soldiers`. If combined `raw_kills` against a single `target` in a round exceed `target.soldiers`, scale credited kills proportionally so credited kills never exceed actual casualties taken.

### E. Per-Regiment Loot Redistribution

Each regiment's dropped loot is resolved individually based on casualties suffered and who inflicted them:

1. **Loss Drop:** If a regiment enters combat with $S_{\text{start}}$ soldiers and ends with $S_{\text{end}}$ soldiers ($\text{lost} = S_{\text{start}} - S_{\text{end}} > 0$), it drops $\lfloor \text{inv} \times (\text{lost} / S_{\text{start}}) \rfloor$ of each resource and retains the rest.

2. **Hold-the-Field Eligibility:** Only regiments that survive **and** do not retreat ($S_{\text{end}} > 0$ and not `RETREATED`) can receive loot.

3. **Attributed Payout:** Each victim's dropped resources are divided among eligible killers proportional to $\text{kills\_on}[\text{victim}][\text{killer}] / \text{eligible\_kills\_on\_victim}$. Unclaimed drops are lost to attrition; incoming overflow above $\text{soldiers} \times 50$ is dropped proportionally.

## 7. Concurrent Turn Resolution Order

1. **`TELEGRAPHS`, `DISPATCHES` & `PARAMS`** — Deliver up to 3 private Telegraphs per player (with any attached `SEND_PROTOCOL` blueprints), deliver all optional public Dispatches to every living player, and apply live player-level `params` updates (active that turn in Phase 4 `COMBAT`).

   * **1b. Transfers** — Resolve the separate transfer orders using starting positions and stocks, then remove merged donors before movement.
   * **1c. Adoption** — Equip submitted protocol loadouts for this day’s combat.

2. **`MOBILIZE`** $\rightarrow$ **`BUILD_WALL`** $\rightarrow$ **`BREACH_WALL`** — Resolve in three strict sub-phases:

   * **2a. `MOBILIZE`:** Resolve movements in random order across currently passable edges (no **active** wall), recording each moved regiment's departed square, and flag any `MOBILIZE(stay)` combat checks. For head-on edge crossings (`A: X -> Y` and `B: Y -> X`), whichever regiment is processed first completes its move and **intercepts** the other on the destination tile (cancelling the second regiment's move and triggering combat).

   * **2b. `BUILD_WALL`:** Apply the first-build minimum to new walls with at least `25` spendable Stone and use mass-based repairs (up to `50 HP`, consuming `1 Stone` per HP added). Any inactive wall that reaches **`25 HP`** immediately becomes **active**.

   * **2c. `BREACH_WALL`:** Apply mass-based breach damage to walls (`HP > 0`), destroying and deactivating walls at `0 HP`. Because `MOBILIZE` runs first on Turn $T+1$, any wall breached to `0 HP` on Turn $T$—even if repaired during sub-phase 2b—is guaranteed to be passable at the start of Turn $T+1$.

4. **`COMBAT`** — Resolve all primary triggered squares first, then resolve any enqueued retreat follow-up combats in a **Phase 4b** pass. Run the uncapped 4-tier boolean resolver, prune `0`-soldier regiments, distribute per-regiment loot, record combat kills (excluding self-kills), evaluate **Capital Sieges** (three consecutive days of control by the same attacker, with the original owner absent, transfer recruitment rights if the current controller is also absent), and check **in-campaign elimination**.

5. **`ECONOMY & PROTOCOLS`** — Apply uniform changes to surviving regiments, then resolve `RECRUIT`, `SPLIT`, `DRAFT_PROTOCOL`, and `PATCH_PROTOCOL`.

6. **Harvest, Rations, Recovery, Action Drain & Starvation Desertion** — First harvest eligible regiments’ ending squares. Then deduct $\text{soldiers} \times \text{ration}$ from `inventory.grain`. If a regiment cannot afford its configured `ration`, it pays the highest affordable integer tier (`1..2`). Upkeep can draw on any grain currently carried, including same-day deliveries, loot, and harvest. Apply each regiment's Phase 2–5 action strength drain (`-1` or `-2`) together with upkeep:

   * **Covered:** Apply `action_drain + paid_ration` to `strength` (`paid_ration` is $\times 2$ if `RECOVER`).

   * **Starvation:** If a regiment cannot pay minimum upkeep (`1 Grain * soldiers`), apply `action_drain - 1` (`0` recovery and `-1` starvation drain) to `strength`. If the regiment was **already at `0` strength** before starvation, it also suffers **starvation desertion**, losing $\max(1, \lfloor \text{soldiers} \times 0.15 \rfloor)$ soldiers.

   * Clamp `strength` to `0..10`, prune `0`-soldier regiments, and check **in-campaign elimination**.

7. **End-of-Turn Intel** — Deliver updated map state (terrain, walls, coarse global `supply`), fog-of-war uniform totals / `last_actions` / exact `supply` on visible tiles, the **Public Kill Leaderboard**, combat logs, loot payouts, public Dispatches, and synced protocol libraries (silently reflecting any `PATCH_PROTOCOL` updates).

8. **Campaign End Check ($\le 2$ Survivors or Day 25)** — If **2 or fewer players** remain alive, end the campaign immediately and advance all surviving players (up to 2). If Day 25 concludes with **3 or more players** still alive, end the campaign and advance **only Rank #1** (all remaining seats in the next 6-player campaign are filled by new entrants).
