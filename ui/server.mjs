import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DB_PATH = process.env.TURNCOAT_DB || path.join(ROOT, "local", "turncoat.sqlite");
const PORT = Number(process.env.PORT || 4173);
const INDEX_PATH = path.join(__dirname, "index.html");

function openDb() {
  return new Database(DB_PATH, { readonly: true, fileMustExist: true });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (url.pathname === "/" || url.pathname === "/index.html") {
      const html = fs.readFileSync(INDEX_PATH, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
      return;
    }

    if (url.pathname === "/api/runs") {
      const db = openDb();
      try {
        const runs = db
          .prepare(
            "SELECT run_id, seed, created_at, finished, current_day, active_ruleset FROM runs ORDER BY created_at DESC"
          )
          .all();
        const daysStmt = db.prepare("SELECT day FROM checkpoints WHERE run_id = ? ORDER BY day ASC");
        const result = runs.map((r) => ({
          ...r,
          finished: Boolean(r.finished),
          days: daysStmt.all(r.run_id).map((d) => d.day),
        }));
        sendJson(res, 200, { runs: result });
      } finally {
        db.close();
      }
      return;
    }

    const dayMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/day\/(\d+)$/);
    if (dayMatch) {
      const runId = decodeURIComponent(dayMatch[1]);
      const day = Number(dayMatch[2]);
      const db = openDb();
      try {
        const cp = db
          .prepare("SELECT day, ruleset_id, state_json FROM checkpoints WHERE run_id = ? AND day = ?")
          .get(runId, day);
        if (!cp) {
          sendJson(res, 404, { error: `No checkpoint for ${runId} day ${day}` });
          return;
        }
        const events = db
          .prepare("SELECT id, phase, type, data_json FROM events WHERE run_id = ? AND day = ? ORDER BY id ASC")
          .all(runId, day)
          .map((e) => ({ id: e.id, phase: e.phase, type: e.type, data: JSON.parse(e.data_json) }));
        const dispatches = db
          .prepare("SELECT id, from_player, message FROM dispatches WHERE run_id = ? AND day = ? ORDER BY id ASC")
          .all(runId, day);
        const telegraphs = db
          .prepare(
            "SELECT id, from_player, to_player, message, attached_protocol_id FROM telegraphs WHERE run_id = ? AND day = ? ORDER BY id ASC"
          )
          .all(runId, day);
        const combats = db
          .prepare(
            "SELECT id, coord_x, coord_y, is_followup, receipt_json FROM combat_receipts WHERE run_id = ? AND day = ? ORDER BY id ASC"
          )
          .all(runId, day)
          .map((c) => ({
            id: c.id,
            x: c.coord_x,
            y: c.coord_y,
            is_followup: Boolean(c.is_followup),
            receipt: JSON.parse(c.receipt_json),
          }));
        const submissions = db
          .prepare(
            "SELECT player_id, raw_json, private_thought FROM submissions WHERE run_id = ? AND day = ? AND valid = 1 ORDER BY player_id ASC"
          )
          .all(runId, day)
          .map((s) => {
            let parsed = null;
            try {
              parsed = JSON.parse(s.raw_json);
            } catch {}
            return {
              player_id: s.player_id,
              private_thought: s.private_thought || parsed?.private_thought || "",
              regiment_actions: parsed?.regiment_actions || [],
            };
          });

        sendJson(res, 200, {
          runId,
          day,
          rulesetId: cp.ruleset_id,
          state: JSON.parse(cp.state_json),
          events,
          dispatches,
          telegraphs,
          combats,
          submissions,
        });
      } finally {
        db.close();
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: String(err?.message || err) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Turncoat UI running at http://localhost:${PORT}`);
  console.log(`Reading database: ${DB_PATH}`);
});
