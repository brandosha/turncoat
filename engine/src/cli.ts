import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CollectionError } from "./collector.js";
import { collectPlayer, defaultAgyModel, validAgyEfforts } from "./collector-agy.js";
import { collectCodexPlayer, defaultCodexEffort, isCodexEffort } from "./collector-codex.js";
import { exportPerspective } from "./perspective.js";
import { ensure } from "./rules/current/model.js";
import { Store } from "./store.js";

const usage = `Turncoat operator CLI
  init --run ID --seed N --file engine/commanders1.json
  status --run ID
  snapshot --run ID --player ID
  submit --run ID --day N --player ID --file FILE
  collect --run ID [--player ID] [--collector agy|codex] [--model MODEL] [--effort LEVEL (Codex default: low)]
  advance --run ID [--close-collection]
  export-survivors --run ID
  player-history --run ID --player ID
  export-perspective --run ID --player ID [--day N]
  inspect --run ID [--after N] [--limit N]
  submissions --run ID --day N
  collections --run ID [--day N] [--player ID] [--after N] [--limit N]
  advances --run ID [--day N]
  verify-replay --run ID
  Default database: local/turncoat.sqlite. Set TURNCOAT_DB or pass --db FILE to override.
  Use --file - for standard input.`;

const [command, ...args] = process.argv.slice(2);
const { values } = parseArgs({
  args,
  options: {
    db: { type: "string" },
    run: { type: "string" },
    file: { type: "string" },
    seed: { type: "string" },
    day: { type: "string" },
    player: { type: "string" },
    collector: { type: "string" },
    model: { type: "string" },
    effort: { type: "string" },
    after: { type: "string" },
    limit: { type: "string" },
    "close-collection": { type: "boolean" },
    help: { type: "boolean" },
  },
});

function req(name: keyof typeof values): string {
  const value = values[name];
  ensure(typeof value === "string" && value.length > 0, `--${name} is required`);
  return value;
}

function integer(name: keyof typeof values, min: number, fallback?: number): number {
  if (values[name] === undefined && fallback !== undefined) return fallback;
  const value = Number(req(name));
  ensure(Number.isSafeInteger(value) && value >= min, `Invalid --${name}`);
  return value;
}

function payload(): string {
  const path = req("file");
  return readFileSync(path === "-" ? 0 : path, "utf8");
}

async function execute(store: Store): Promise<unknown> {
  const run = req("run");
  switch (command) {
    case "init":
      return store.init(run, integer("seed", 0), JSON.parse(payload()));
    case "status":
      return store.status(run);
    case "snapshot":
      return store.snapshot(run, req("player"));
    case "submit":
      return store.submit(run, integer("day", 1), req("player"), payload(), "manual");
    case "advance":
      return store.advance(run, Boolean(values["close-collection"]));
    case "export-survivors":
      return store.exportSurvivors(run);
    case "player-history":
      return store.playerHistory(run, req("player"));
    case "export-perspective":
      return exportPerspective(
        store,
        run,
        req("player"),
        values.day === undefined ? undefined : integer("day", 1),
      );
    case "inspect":
      return store.inspect(run, integer("after", 0, 0), Math.min(100, integer("limit", 1, 50)));
    case "submissions":
      return store.inspectSubmissions(run, integer("day", 1));
    case "collections":
      return store.inspectCollections(
        run,
        values.day === undefined ? undefined : integer("day", 1),
        values.player,
        integer("after", 0, 0),
        Math.min(100, integer("limit", 1, 50)),
      );
    case "advances":
      return store.inspectAdvances(run, values.day === undefined ? undefined : integer("day", 1));
    case "verify-replay":
      return store.verifyReplay(run);
    case "collect": {
      const collector = values.collector ?? "agy";
      ensure(collector === "agy" || collector === "codex", `Invalid --collector: ${collector}`);
      const effort = values.effort ?? (collector === "codex" ? defaultCodexEffort : undefined);
      if (effort !== undefined) {
        const valid = collector === "agy" ? validAgyEfforts.has(effort) : isCodexEffort(effort);
        ensure(valid, `Invalid --effort: ${effort}`);
      }
      const model = collector === "agy"
        ? values.model ?? (process.env.TURNCOAT_AGY_MODEL || defaultAgyModel)
        : values.model ?? (process.env.TURNCOAT_CODEX_MODEL || undefined);
      const modelLabel = model ?? "default";
      const collectorReceipt = collector === "codex" ? { collector } : {};
      const collect = collector === "codex" ? collectCodexPlayer : collectPlayer;
      const { day, finished, outstanding } = store.status(run);
      ensure(!finished, `Run '${run}' is already finished`);
      const players = values.player ? [values.player] : outstanding;
      if (values.player) {
        ensure(outstanding.includes(values.player), `Player '${values.player}' does not have an outstanding turn`);
      }
      const batch = randomUUID();
      const receipts = await Promise.all(
        players.map(async player => {
          const attempt = store.startCollection(run, day, player, modelLabel, batch);
          try {
            return await collect(store, run, player, model, attempt, { effort });
          } catch (error) {
            process.exitCode = 1;
            const receipt = {
              player,
              error: (error as Error).message,
              ...collectorReceipt,
              ...(error instanceof CollectionError ? { audit: error.audit } : {}),
            };
            store.finishCollection(attempt, "error", receipt);
            return receipt;
          }
        }),
      );
      return { run, day, model: modelLabel, ...collectorReceipt, ...(effort ? { effort } : {}), receipts };
    }
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

if (!command || command === "--help" || values.help) {
  console.log(usage);
} else {
  let store: Store | undefined;
  try {
    const defaultDb = fileURLToPath(new URL("../../../local/turncoat.sqlite", import.meta.url));
    const dbPath = values.db ?? process.env.TURNCOAT_DB ?? defaultDb;
    if (dbPath === defaultDb) mkdirSync(dirname(defaultDb), { recursive: true, mode: 0o700 });
    store = new Store(dbPath);
    console.log(JSON.stringify(await execute(store), null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  } finally {
    store?.close();
  }
}
