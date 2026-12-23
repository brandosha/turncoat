import Database from "better-sqlite3";
import { getRuleset, latestRuleset } from "./rules/index.js";
import type {
  CommanderConfig,
  GameState,
  PlayerRanking,
} from "./rules/current/model.js";
import type { PlayerSnapshot } from "./rules/current/dossier.js";

export interface RunStatus {
  run: string;
  day: number;
  finished: boolean;
  endedReason?: string;
  ruleset: string;
  upcomingRuleset: string;
  alivePlayers: string[];
  submittedPlayers: string[];
  outstanding: string[];
  finalRankings?: PlayerRanking[];
}

export interface SubmissionReceipt {
  submissionId: number;
  run: string;
  day: number;
  player: string;
  valid: boolean;
  error?: string;
  duplicate?: boolean;
}

export class Store {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        seed INTEGER NOT NULL,
        roster_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        finished INTEGER NOT NULL DEFAULT 0,
        current_day INTEGER NOT NULL DEFAULT 1,
        active_ruleset TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ruleset_schedule (
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        ruleset_id TEXT NOT NULL,
        PRIMARY KEY (run_id, day),
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        ruleset_id TEXT NOT NULL,
        state_json TEXT NOT NULL,
        PRIMARY KEY (run_id, day),
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        raw_json TEXT,
        valid INTEGER NOT NULL,
        error TEXT,
        private_thought TEXT,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (run_id, day, player_id),
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        phase TEXT NOT NULL,
        type TEXT NOT NULL,
        data_json TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        model TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        receipt_json TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS advances (
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        ruleset_id TEXT NOT NULL,
        receipt_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, day),
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS telegraphs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        from_player TEXT NOT NULL,
        to_player TEXT NOT NULL,
        message TEXT NOT NULL,
        attached_protocol_id TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS dispatches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        from_player TEXT NOT NULL,
        message TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );

      CREATE TABLE IF NOT EXISTS combat_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        day INTEGER NOT NULL,
        coord_x INTEGER NOT NULL,
        coord_y INTEGER NOT NULL,
        is_followup INTEGER NOT NULL,
        receipt_json TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(run_id)
      );
    `);
  }

  private getRunRow(runId: string): {
    run_id: string;
    seed: number;
    roster_json: string;
    created_at: string;
    finished: number;
    current_day: number;
    active_ruleset: string;
  } {
    const row = this.db.prepare("SELECT * FROM runs WHERE run_id = ?").get(runId) as
      | {
          run_id: string;
          seed: number;
          roster_json: string;
          created_at: string;
          finished: number;
          current_day: number;
          active_ruleset: string;
        }
      | undefined;
    if (!row) throw new Error(`Unknown run: ${runId}`);
    return row;
  }

  rulesetId(runId: string): string {
    return this.getRunRow(runId).active_ruleset;
  }

  getState(runId: string, day?: number): GameState {
    const run = this.getRunRow(runId);
    const targetDay = day ?? run.current_day;
    const row = this.db
      .prepare("SELECT state_json FROM checkpoints WHERE run_id = ? AND day = ?")
      .get(runId, targetDay) as { state_json: string } | undefined;
    if (!row) throw new Error(`Missing checkpoint for run '${runId}' day ${targetDay}`);
    return JSON.parse(row.state_json) as GameState;
  }

  init(runId: string, seed: number, rawRoster: unknown, rulesetOverride?: string): RunStatus {
    const existing = this.db.prepare("SELECT 1 FROM runs WHERE run_id = ?").get(runId);
    if (existing) throw new Error(`Run '${runId}' already exists`);

    const rsId = rulesetOverride ?? latestRuleset;
    const ruleset = getRuleset(rsId);
    const initialState = ruleset.createInitialState(seed, rawRoster);
    const now = new Date().toISOString();

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO runs (run_id, seed, roster_json, created_at, finished, current_day, active_ruleset) VALUES (?, ?, ?, ?, 0, 1, ?)",
        )
        .run(runId, seed, JSON.stringify(rawRoster), now, rsId);
      this.db
        .prepare("INSERT INTO ruleset_schedule (run_id, day, ruleset_id) VALUES (?, 1, ?)")
        .run(runId, rsId);
      this.db
        .prepare("INSERT INTO checkpoints (run_id, day, ruleset_id, state_json) VALUES (?, 1, ?, ?)")
        .run(runId, rsId, JSON.stringify(initialState));
    });
    tx();
    return this.status(runId);
  }

  status(runId: string): RunStatus {
    const run = this.getRunRow(runId);
    const state = this.getState(runId, run.current_day);
    const alivePlayers = state.playerOrder.filter(id => state.players[id]!.alive);
    const subs = this.db
      .prepare("SELECT player_id FROM submissions WHERE run_id = ? AND day = ?")
      .all(runId, run.current_day) as Array<{ player_id: string }>;
    const submittedSet = new Set(subs.map(s => s.player_id));
    const submittedPlayers = alivePlayers.filter(id => submittedSet.has(id));
    const outstanding = state.finished ? [] : alivePlayers.filter(id => !submittedSet.has(id));

    const out: RunStatus = {
      run: runId,
      day: run.current_day,
      finished: state.finished,
      ruleset: run.active_ruleset,
      upcomingRuleset: latestRuleset,
      alivePlayers,
      submittedPlayers,
      outstanding,
    };
    if (state.endedReason) out.endedReason = state.endedReason;
    if (state.finalRankings) out.finalRankings = state.finalRankings;
    return out;
  }

  getLastPrivateThought(runId: string, playerId: string, beforeDay?: number): string | undefined {
    const row =
      beforeDay !== undefined
        ? (this.db
            .prepare(
              "SELECT private_thought FROM submissions WHERE run_id = ? AND player_id = ? AND day < ? AND private_thought IS NOT NULL ORDER BY day DESC LIMIT 1",
            )
            .get(runId, playerId, beforeDay) as { private_thought: string } | undefined)
        : (this.db
            .prepare(
              "SELECT private_thought FROM submissions WHERE run_id = ? AND player_id = ? AND private_thought IS NOT NULL ORDER BY day DESC LIMIT 1",
            )
            .get(runId, playerId) as { private_thought: string } | undefined);
    return row?.private_thought;
  }

  snapshot(runId: string, playerId: string): PlayerSnapshot {
    const run = this.getRunRow(runId);
    const state = this.getState(runId, run.current_day);
    const ruleset = getRuleset(run.active_ruleset);
    const prevLog = this.getLastPrivateThought(runId, playerId, run.current_day);
    return ruleset.buildPlayerSnapshot(state, playerId, prevLog);
  }

  submit(
    runId: string,
    day: number,
    playerId: string,
    rawJson: string,
    source = "manual",
  ): SubmissionReceipt {
    const run = this.getRunRow(runId);
    if (run.finished) throw new Error(`Run '${runId}' is already finished`);
    if (day !== run.current_day) {
      throw new Error(`Submission day ${day} does not match current day ${run.current_day}`);
    }
    const state = this.getState(runId, run.current_day);
    const player = state.players[playerId];
    if (!player || !player.alive) {
      throw new Error(`Player '${playerId}' is not active in run '${runId}'`);
    }

    const existing = this.db
      .prepare("SELECT id, raw_json, valid, error FROM submissions WHERE run_id = ? AND day = ? AND player_id = ?")
      .get(runId, day, playerId) as
      | { id: number; raw_json: string | null; valid: number; error: string | null }
      | undefined;

    if (existing) {
      if (existing.raw_json === rawJson) {
        const rec: SubmissionReceipt = {
          submissionId: existing.id,
          run: runId,
          day,
          player: playerId,
          valid: existing.valid === 1,
          duplicate: true,
        };
        if (existing.error) rec.error = existing.error;
        return rec;
      }
      throw new Error(`Player '${playerId}' already has a different submission for day ${day}`);
    }

    const ruleset = getRuleset(run.active_ruleset);
    let valid = false;
    let error: string | null = null;
    let privateThought: string | null = null;

    try {
      const parsed = JSON.parse(rawJson);
      const result = ruleset.TurnSubmissionSchema.safeParse(parsed);
      if (result.success) {
        valid = true;
        privateThought = result.data.private_thought;
      } else {
        error = result.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ");
      }
    } catch (err) {
      error = `Invalid JSON: ${(err as Error).message}`;
    }

    const now = new Date().toISOString();
    const info = this.db
      .prepare(
        "INSERT INTO submissions (run_id, day, player_id, raw_json, valid, error, private_thought, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(runId, day, playerId, rawJson, valid ? 1 : 0, error, privateThought, source, now);

    const receipt: SubmissionReceipt = {
      submissionId: Number(info.lastInsertRowid),
      run: runId,
      day,
      player: playerId,
      valid,
    };
    if (error) receipt.error = error;
    return receipt;
  }

  advance(runId: string, closeCollection = false, nextRulesetOverride?: string): Record<string, unknown> {
    const run = this.getRunRow(runId);
    if (run.finished) throw new Error(`Run '${runId}' is already finished`);

    const state = this.getState(runId, run.current_day);
    const alivePlayers = state.playerOrder.filter(id => state.players[id]!.alive);
    const rows = this.db
      .prepare("SELECT player_id, raw_json, valid FROM submissions WHERE run_id = ? AND day = ?")
      .all(runId, run.current_day) as Array<{ player_id: string; raw_json: string | null; valid: number }>;

    const byPlayer = new Map(rows.map(r => [r.player_id, r]));
    const missing = alivePlayers.filter(id => !byPlayer.has(id));
    if (missing.length > 0 && !closeCollection) {
      throw new Error(`Missing submissions for day ${run.current_day}: ${missing.join(", ")}`);
    }

    const ruleset = getRuleset(run.active_ruleset);
    const submissions: Record<string, ReturnType<typeof ruleset.TurnSubmissionSchema.parse> | null> = {};
    for (const id of alivePlayers) {
      const row = byPlayer.get(id);
      if (row && row.valid === 1 && row.raw_json) {
        submissions[id] = ruleset.TurnSubmissionSchema.parse(JSON.parse(row.raw_json));
      } else {
        submissions[id] = null;
      }
    }

    const { nextState, events } = ruleset.resolveTurn(state, submissions);
    const now = new Date().toISOString();
    const nextRuleset = nextRulesetOverride ?? latestRuleset;

    const receipt = {
      run: runId,
      resolvedDay: run.current_day,
      nextDay: nextState.day,
      ruleset: run.active_ruleset,
      finished: nextState.finished,
      ...(nextState.endedReason ? { endedReason: nextState.endedReason } : {}),
      missedPlayers: missing,
      eventCount: events.length,
      combatCount: nextState.lastTurnCombatReceipts.length,
      ...(nextState.finalRankings ? { finalRankings: nextState.finalRankings } : {}),
    };

    const tx = this.db.transaction(() => {
      // Record missed turns explicitly if closeCollection was used
      for (const mId of missing) {
        this.db
          .prepare(
            "INSERT OR IGNORE INTO submissions (run_id, day, player_id, raw_json, valid, error, private_thought, source, created_at) VALUES (?, ?, ?, NULL, 0, 'Missed turn (collection closed)', NULL, 'closed', ?)",
          )
          .run(runId, run.current_day, mId, now);
      }

      const insertEvent = this.db.prepare(
        "INSERT INTO events (run_id, day, phase, type, data_json) VALUES (?, ?, ?, ?, ?)",
      );
      for (const ev of events) {
        insertEvent.run(runId, ev.day, ev.phase, ev.type, JSON.stringify(ev.data));
      }

      const insertTelegraph = this.db.prepare(
        "INSERT INTO telegraphs (run_id, day, from_player, to_player, message, attached_protocol_id) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const tel of nextState.deliveredTelegraphs) {
        insertTelegraph.run(runId, tel.day, tel.from, tel.to, tel.message, tel.attachedProtocolId ?? null);
      }

      const insertDispatch = this.db.prepare(
        "INSERT INTO dispatches (run_id, day, from_player, message) VALUES (?, ?, ?, ?)",
      );
      for (const disp of nextState.deliveredDispatches) {
        insertDispatch.run(runId, disp.day, disp.from, disp.message);
      }

      const insertCombat = this.db.prepare(
        "INSERT INTO combat_receipts (run_id, day, coord_x, coord_y, is_followup, receipt_json) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const cr of nextState.lastTurnCombatReceipts) {
        insertCombat.run(runId, cr.day, cr.coord.x, cr.coord.y, cr.isFollowUp ? 1 : 0, JSON.stringify(cr));
      }

      this.db
        .prepare("INSERT INTO advances (run_id, day, ruleset_id, receipt_json, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(runId, run.current_day, run.active_ruleset, JSON.stringify(receipt), now);

      if (nextState.finished) {
        this.db
          .prepare("UPDATE checkpoints SET state_json = ? WHERE run_id = ? AND day = ?")
          .run(JSON.stringify(nextState), runId, run.current_day);
        this.db.prepare("UPDATE runs SET finished = 1 WHERE run_id = ?").run(runId);
      } else {
        this.db
          .prepare("INSERT INTO ruleset_schedule (run_id, day, ruleset_id) VALUES (?, ?, ?)")
          .run(runId, nextState.day, nextRuleset);
        this.db
          .prepare("INSERT INTO checkpoints (run_id, day, ruleset_id, state_json) VALUES (?, ?, ?, ?)")
          .run(runId, nextState.day, nextRuleset, JSON.stringify(nextState));
        this.db
          .prepare("UPDATE runs SET current_day = ?, active_ruleset = ? WHERE run_id = ?")
          .run(nextState.day, nextRuleset, runId);
      }
    });
    tx();
    return receipt;
  }

  startCollection(runId: string, day: number, playerId: string, model: string, batchId: string): number {
    const info = this.db
      .prepare(
        "INSERT INTO collections (run_id, day, player_id, model, batch_id, status, started_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)",
      )
      .run(runId, day, playerId, model, batchId, new Date().toISOString());
    return Number(info.lastInsertRowid);
  }

  finishCollection(attemptId: number, status: "ok" | "error", receipt: Record<string, unknown>): void {
    this.db
      .prepare("UPDATE collections SET status = ?, finished_at = ?, receipt_json = ? WHERE id = ?")
      .run(status, new Date().toISOString(), JSON.stringify(receipt), attemptId);
  }

  commitCollectedSubmission(
    attemptId: number,
    runId: string,
    day: number,
    playerId: string,
    rawJson: string,
    auditReceipt: Record<string, unknown>,
  ): SubmissionReceipt {
    const tx = this.db.transaction(() => {
      const subReceipt = this.submit(runId, day, playerId, rawJson, "collector");
      this.finishCollection(attemptId, "ok", { ...auditReceipt, submission: subReceipt });
      return subReceipt;
    });
    return tx();
  }

  exportSurvivors(runId: string): {
    run: string;
    finished: boolean;
    survivors: Array<CommanderConfig & { stats: PlayerRanking }>;
  } {
    const run = this.getRunRow(runId);
    const state = this.getState(runId, run.current_day);
    if (!state.finished || !state.finalRankings) {
      throw new Error(`Run '${runId}' is not finished yet`);
    }
    const advancing = state.finalRankings.filter(r => r.advances);
    const survivors = advancing.map(ranking => {
      const p = state.players[ranking.playerId]!;
      const lastThought = this.getLastPrivateThought(runId, p.id);
      const entry: CommanderConfig & { stats: PlayerRanking } = {
        id: p.id,
        name: p.name,
        color: p.color,
        profile: p.profile,
        stats: ranking,
      };
      if (lastThought) entry.initial_log = lastThought;
      return entry;
    });
    return { run: runId, finished: true, survivors };
  }

  inspect(runId: string, after = 0, limit = 50): { events: unknown[]; next: number | null } {
    this.getRunRow(runId);
    const rows = this.db
      .prepare("SELECT id, day, phase, type, data_json FROM events WHERE run_id = ? AND id > ? ORDER BY id ASC LIMIT ?")
      .all(runId, after, limit + 1) as Array<{ id: number; day: number; phase: string; type: string; data_json: string }>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      events: page.map(r => ({ id: r.id, day: r.day, phase: r.phase, type: r.type, data: JSON.parse(r.data_json) })),
      next: hasMore ? page[page.length - 1]!.id : null,
    };
  }

  inspectSubmissions(runId: string, day: number): unknown[] {
    this.getRunRow(runId);
    const rows = this.db
      .prepare("SELECT id, player_id, raw_json, valid, error, private_thought, source, created_at FROM submissions WHERE run_id = ? AND day = ? ORDER BY id ASC")
      .all(runId, day) as Array<Record<string, unknown>>;
    return rows.map(r => ({
      ...r,
      valid: r.valid === 1,
      parsed: typeof r.raw_json === "string" ? (() => { try { return JSON.parse(r.raw_json); } catch { return null; } })() : null,
    }));
  }

  inspectCollections(runId: string, day?: number, playerId?: string, after = 0, limit = 50): { collections: unknown[]; next: number | null } {
    this.getRunRow(runId);
    const clauses = ["run_id = ?", "id > ?"];
    const params: unknown[] = [runId, after];
    if (day !== undefined) { clauses.push("day = ?"); params.push(day); }
    if (playerId !== undefined) { clauses.push("player_id = ?"); params.push(playerId); }
    params.push(limit + 1);
    const rows = this.db
      .prepare(`SELECT * FROM collections WHERE ${clauses.join(" AND ")} ORDER BY id ASC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      collections: page.map(r => ({
        ...r,
        receipt: typeof r.receipt_json === "string" ? JSON.parse(r.receipt_json) : null,
      })),
      next: hasMore ? Number(page[page.length - 1]!.id) : null,
    };
  }

  inspectAdvances(runId: string, day?: number): unknown[] {
    this.getRunRow(runId);
    const rows =
      day !== undefined
        ? (this.db.prepare("SELECT * FROM advances WHERE run_id = ? AND day = ? ORDER BY day ASC").all(runId, day) as Array<Record<string, unknown>>)
        : (this.db.prepare("SELECT * FROM advances WHERE run_id = ? ORDER BY day ASC").all(runId) as Array<Record<string, unknown>>);
    return rows.map(r => ({
      day: r.day,
      ruleset: r.ruleset_id,
      created_at: r.created_at,
      receipt: JSON.parse(r.receipt_json as string),
    }));
  }

  getPlayerTelegraphHistory(
    runId: string,
    playerId: string,
    withCommander?: string,
    fromDay?: number,
    toDay?: number,
  ): Array<{ day: number; from: string; to: string; message: string; attachedProtocolId?: string }> {
    this.getRunRow(runId);
    const clauses = ["run_id = ?", "(from_player = ? OR to_player = ?)"];
    const params: unknown[] = [runId, playerId, playerId];
    if (withCommander) {
      clauses.push("(from_player = ? OR to_player = ?)");
      params.push(withCommander, withCommander);
    }
    if (fromDay !== undefined) {
      clauses.push("day >= ?");
      params.push(fromDay);
    }
    if (toDay !== undefined) {
      clauses.push("day <= ?");
      params.push(toDay);
    }
    const rows = this.db
      .prepare(`SELECT day, from_player, to_player, message, attached_protocol_id FROM telegraphs WHERE ${clauses.join(" AND ")} ORDER BY day ASC, id ASC`)
      .all(...params) as Array<{
        day: number;
        from_player: string;
        to_player: string;
        message: string;
        attached_protocol_id: string | null;
      }>;
    return rows.map(r => ({
      day: r.day,
      from: r.from_player,
      to: r.to_player,
      message: r.message,
      ...(r.attached_protocol_id ? { attachedProtocolId: r.attached_protocol_id } : {}),
    }));
  }

  getDispatchHistory(
    runId: string,
    fromDay?: number,
    toDay?: number,
  ): Array<{ day: number; from: string; message: string }> {
    this.getRunRow(runId);
    const clauses = ["run_id = ?"];
    const params: unknown[] = [runId];
    if (fromDay !== undefined) { clauses.push("day >= ?"); params.push(fromDay); }
    if (toDay !== undefined) { clauses.push("day <= ?"); params.push(toDay); }
    const rows = this.db
      .prepare(`SELECT day, from_player, message FROM dispatches WHERE ${clauses.join(" AND ")} ORDER BY day ASC, id ASC`)
      .all(...params) as Array<{ day: number; from_player: string; message: string }>;
    return rows.map(r => ({ day: r.day, from: r.from_player, message: r.message }));
  }

  getPlayerLogs(
    runId: string,
    playerId: string,
    fromDay?: number,
    toDay?: number,
  ): Array<{ day: number; log: string }> {
    const state = this.getState(runId);
    const player = state.players[playerId];
    if (!player) throw new Error(`Unknown commander: ${playerId}`);
    const out: Array<{ day: number; log: string }> = [];
    if (player.initialLog && (fromDay === undefined || fromDay <= 0)) {
      out.push({ day: 0, log: player.initialLog });
    }
    const clauses = ["run_id = ?", "player_id = ?", "private_thought IS NOT NULL"];
    const params: unknown[] = [runId, playerId];
    if (fromDay !== undefined) { clauses.push("day >= ?"); params.push(fromDay); }
    if (toDay !== undefined) { clauses.push("day <= ?"); params.push(toDay); }
    const rows = this.db
      .prepare(`SELECT day, private_thought FROM submissions WHERE ${clauses.join(" AND ")} ORDER BY day ASC`)
      .all(...params) as Array<{ day: number; private_thought: string }>;
    for (const r of rows) {
      out.push({ day: r.day, log: r.private_thought });
    }
    return out;
  }

  getCombatHistory(
    runId: string,
    fromDay?: number,
    toDay?: number,
  ): unknown[] {
    this.getRunRow(runId);
    const clauses = ["run_id = ?"];
    const params: unknown[] = [runId];
    if (fromDay !== undefined) { clauses.push("day >= ?"); params.push(fromDay); }
    if (toDay !== undefined) { clauses.push("day <= ?"); params.push(toDay); }
    const rows = this.db
      .prepare(`SELECT receipt_json FROM combat_receipts WHERE ${clauses.join(" AND ")} ORDER BY day ASC, id ASC`)
      .all(...params) as Array<{ receipt_json: string }>;
    return rows.map(r => JSON.parse(r.receipt_json));
  }

  buildMcpBundle(runId: string, playerId: string): {
    run: string;
    day: number;
    player: string;
    snapshot: PlayerSnapshot;
    rules: string;
    telegraphs: Array<{ day: number; from: string; to: string; message: string; attachedProtocolId?: string }>;
    dispatches: Array<{ day: number; from: string; message: string }>;
    logs: Array<{ day: number; log: string }>;
    combatHistory: unknown[];
  } {
    const run = this.getRunRow(runId);
    const ruleset = getRuleset(run.active_ruleset);
    return {
      run: runId,
      day: run.current_day,
      player: playerId,
      snapshot: this.snapshot(runId, playerId),
      rules: ruleset.loadRulesMarkdown(),
      telegraphs: this.getPlayerTelegraphHistory(runId, playerId),
      dispatches: this.getDispatchHistory(runId),
      logs: this.getPlayerLogs(runId, playerId),
      combatHistory: this.getCombatHistory(runId),
    };
  }

  playerHistory(runId: string, playerId: string): Record<string, unknown> {
    const run = this.getRunRow(runId);
    const state = this.getState(runId, run.current_day);
    const player = state.players[playerId];
    if (!player) throw new Error(`Unknown commander: ${playerId}`);
    const regiments = Object.values(state.regiments).filter(r => r.owner === playerId);
    const authoredProtocols = Object.values(state.protocols).filter(p => p.author === playerId);
    const knownProtocols = player.knownProtocolIds.map(id => state.protocols[id]).filter(Boolean);
    const submissions = this.db
      .prepare("SELECT day, raw_json, valid, error, private_thought, source, created_at FROM submissions WHERE run_id = ? AND player_id = ? ORDER BY day ASC")
      .all(runId, playerId);
    return {
      run: runId,
      currentDay: run.current_day,
      finished: state.finished,
      commander: player,
      regiments,
      authoredProtocols,
      knownProtocols,
      submissions,
      telegraphs: this.getPlayerTelegraphHistory(runId, playerId),
      dispatches: this.getDispatchHistory(runId),
      logs: this.getPlayerLogs(runId, playerId),
      combatHistory: this.getCombatHistory(runId),
    };
  }

  verifyReplay(runId: string): { matched: boolean; daysReplayed: number; eventCount: number } {
    const run = this.getRunRow(runId);
    const schedule = this.db
      .prepare("SELECT day, ruleset_id FROM ruleset_schedule WHERE run_id = ? ORDER BY day ASC")
      .all(runId) as Array<{ day: number; ruleset_id: string }>;
    const advances = this.db
      .prepare("SELECT day FROM advances WHERE run_id = ? ORDER BY day ASC")
      .all(runId) as Array<{ day: number }>;

    const scheduleMap = new Map(schedule.map(s => [s.day, s.ruleset_id]));
    const replayStore = new Store(":memory:");
    try {
      replayStore.init(runId, run.seed, JSON.parse(run.roster_json), scheduleMap.get(1));
      for (const { day } of advances) {
        const subs = this.db
          .prepare("SELECT player_id, raw_json, source FROM submissions WHERE run_id = ? AND day = ?")
          .all(runId, day) as Array<{ player_id: string; raw_json: string | null; source: string }>;
        let hadClosed = false;
        for (const sub of subs) {
          if (sub.raw_json === null) {
            hadClosed = true;
          } else {
            replayStore.submit(runId, day, sub.player_id, sub.raw_json, sub.source);
          }
        }
        replayStore.advance(runId, hadClosed, scheduleMap.get(day + 1));
      }

      const origState = this.getState(runId, run.current_day);
      const replayState = replayStore.getState(runId, run.current_day);
      if (JSON.stringify(origState) !== JSON.stringify(replayState)) {
        throw new Error("Replay state mismatch!");
      }

      const origEvents = this.db
        .prepare("SELECT day, phase, type, data_json FROM events WHERE run_id = ? ORDER BY id ASC")
        .all(runId);
      const replayEvents = replayStore.db
        .prepare("SELECT day, phase, type, data_json FROM events WHERE run_id = ? ORDER BY id ASC")
        .all(runId);
      if (JSON.stringify(origEvents) !== JSON.stringify(replayEvents)) {
        throw new Error("Replay events mismatch!");
      }

      return { matched: true, daysReplayed: advances.length, eventCount: origEvents.length };
    } finally {
      replayStore.close();
    }
  }
}
