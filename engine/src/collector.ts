import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getRuleset } from "./rules/index.js";
import type { Store } from "./store.js";

export interface CollectOptions {
  effort?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface ToolAuditItem {
  id: string;
  type: string;
  server?: string | undefined;
  tool?: string | undefined;
  arguments?: unknown;
  status?: string | undefined;
  error?: string | undefined;
  expected: boolean;
}

export interface TurnAudit {
  threadId?: string;
  reasoningSummaries: Array<{ id: string; text: string }>;
  toolCalls: ToolAuditItem[];
  diagnostics: string[];
  usage?: {
    input_tokens: number;
    cache_read_tokens: number;
    output_tokens: number;
    thinking_tokens: number;
    total_tokens: number;
  };
}

export class CollectionError extends Error {
  constructor(cause: unknown, public readonly audit: TurnAudit) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export function defaultTurnTimeoutMs(): number {
  const raw = process.env.TURNCOAT_TURN_TIMEOUT_MS;
  if (!raw) return 120_000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120_000;
}

export interface PlayerTurn {
  cwd: string;
  prompt: string;
  submissionSchema: ReturnType<typeof getRuleset>["TurnSubmissionSchema"];
  mcp: { command: string; args: string[]; env: Record<string, string> };
}

export async function collectPlayerTurn(
  store: Store,
  run: string,
  player: string,
  collection: { collector: "agy" | "codex"; model: string; attempt: number | undefined },
  runTurn: (turn: PlayerTurn) => Promise<{ response: string; audit: TurnAudit }>,
) {
  const bundle = store.buildMcpBundle(run, player);
  const state = store.getState(run);
  const ruleset = getRuleset(store.rulesetId(run));
  const prompt = [
    ruleset.buildTurnPrompt(state, player, bundle.snapshot),
    "",
    "You also have read-only MCP tools on the `turncoat` server (`get_rules`, `get_telegraph_history`, `get_dispatch_history`, `get_my_logs`, `get_combat_history`) if you want to check past Telegraphs, Dispatches, Logs, or full Rules before submitting your turn.",
  ].join("\n");

  const cwd = mkdtempSync(join(tmpdir(), "turncoat-"));
  try {
    const bundlePath = join(cwd, "bundle.json");
    writeFileSync(bundlePath, JSON.stringify(bundle), { mode: 0o600 });
    const mcpScript = fileURLToPath(new URL("./mcp.js", import.meta.url));
    const { response, audit } = await runTurn({
      cwd,
      prompt,
      submissionSchema: ruleset.TurnSubmissionSchema,
      mcp: {
        command: process.execPath,
        args: [mcpScript],
        env: { TURNCOAT_PLAYER: player, TURNCOAT_BUNDLE: bundlePath },
      },
    });

    const { collector, model, attempt } = collection;
    try {
      const subReceipt = attempt === undefined
        ? store.submit(run, bundle.day, player, response, `${collector}:${model}`)
        : store.commitCollectedSubmission(attempt, run, bundle.day, player, response, {
            model,
            audit,
            ...(collector === "codex" ? { collector } : {}),
          });
      return { ...subReceipt, audit };
    } catch (error) {
      throw new CollectionError(error, audit);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
