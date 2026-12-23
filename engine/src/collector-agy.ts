import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TURNCOAT_MCP_TOOLS } from "./mcp.js";
import { getRuleset } from "./rules/index.js";
import { COLORS, DIRECTIONS, ensure } from "./rules/current/model.js";
import type { Store } from "./store.js";

export const defaultAgyModel = "gemini-4-neon-medium";
export const validAgyEfforts = new Set(["none", "low", "medium", "high", "xhigh", "max"]);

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

const partialUniformJsonSchema = {
  type: ["object", "null"],
  properties: {
    coat: { type: ["string", "null"], enum: [...COLORS, null] },
    trim: { type: ["string", "null"], enum: [...COLORS, null] },
  },
  additionalProperties: false,
};

const submissionJsonSchema = JSON.stringify({
  type: "object",
  required: ["private_thought", "orders"],
  properties: {
    private_thought: { type: "string", minLength: 1 },
    params: {
      type: "object",
      properties: {
        $SELF: partialUniformJsonSchema,
        $ALLY: partialUniformJsonSchema,
        $ENEMY: partialUniformJsonSchema,
        $DECOY: partialUniformJsonSchema,
      },
      additionalProperties: false,
    },
    dispatch: { type: ["string", "null"] },
    telegraphs: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        required: ["to", "message"],
        properties: {
          to: { type: "string" },
          message: { type: "string" },
          attach_protocol_id: { type: ["string", "null"] },
        },
        additionalProperties: false,
      },
    },
    orders: {
      type: "array",
      items: {
        type: "object",
        required: ["regiment_id", "action"],
        properties: {
          regiment_id: { type: "string" },
          ration: { type: "integer", enum: [1, 2, 3] },
          accept_from: { type: "array", items: { type: "string" } },
          action: {
            type: "string",
            enum: [
              "HARVEST",
              "MOBILIZE",
              "BUILD_WALL",
              "BREACH_WALL",
              "RECOVER",
              "RECRUIT",
              "CHANGE_UNIFORM",
              "DRAFT_PROTOCOL",
              "PATCH_PROTOCOL",
              "ADOPT_PROTOCOL",
              "TRANSFER",
              "SPLIT",
            ],
          },
          dir: { type: "string", enum: [...DIRECTIONS, "stay"] },
          edge: { type: "string", enum: [...DIRECTIONS] },
          side: { type: "string", enum: ["facing", "own"] },
          count: { type: "integer", minimum: 1, maximum: 10 },
          coat: { type: "string", enum: [...COLORS] },
          trim: { type: "string", enum: [...COLORS] },
          name: { type: "string" },
          protocol_id: { type: "string" },
          protocol_ids: { type: "array", items: { type: "string" } },
          tiers: {
            type: "object",
            properties: {
              retreat: { type: ["string", "null"] },
              stand_down: { type: ["string", "null"] },
              focus: { type: ["string", "null"] },
              attack: { type: ["string", "null"] },
            },
            additionalProperties: false,
          },
          target_regiment_id: { type: "string" },
          target_uniform: { type: "string" },
          soldiers: { type: "integer", minimum: 0 },
          resources: {
            type: "object",
            properties: {
              stone: { type: "integer", minimum: 0 },
              gold: { type: "integer", minimum: 0 },
              grain: { type: "integer", minimum: 0 },
              wool: { type: "integer", minimum: 0 },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
});

type AgyStepUpdate = {
  conversation_id?: string;
  step_index?: number;
  state?: string;
  step_type?: string;
  tool_name?: string;
  text_delta?: string;
  thinking_delta?: string;
  error?: string;
  tool_info?: {
    name?: string;
    parameters?: Record<string, unknown>;
    output?: string;
    error?: string;
  };
};

type AgyResult = {
  conversation_id?: string;
  status?: string;
  response?: string;
  structured_output?: unknown;
  error?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cache_read_tokens?: number;
    total_tokens?: number;
  };
};

type AgyEvent = {
  event?: string;
  conversation_id?: string;
  step_update?: AgyStepUpdate;
  result?: AgyResult;
};

function summarizeAgyStep(step: AgyStepUpdate): ToolAuditItem | undefined {
  if (step.step_type !== "tool") return undefined;
  const id = `step-${step.step_index ?? 0}`;
  const name = step.tool_name ?? step.tool_info?.name ?? "tool";
  const params = step.tool_info?.parameters ?? {};
  const error = step.tool_info?.error ?? step.error;
  if (name === "call_mcp_tool") {
    const server = typeof params.ServerName === "string" ? params.ServerName : undefined;
    const tool = typeof params.ToolName === "string" ? params.ToolName : undefined;
    return {
      id,
      type: "mcp_tool_call",
      server,
      tool,
      arguments: params.Arguments,
      status: step.state,
      ...(error ? { error } : {}),
      expected: server === "turncoat" && tool !== undefined && TURNCOAT_MCP_TOOLS.has(tool),
    };
  }
  return {
    id,
    type: name,
    arguments: params,
    status: step.state,
    ...(error ? { error } : {}),
    expected: false,
  };
}

function defaultTurnTimeoutMs(): number {
  const raw = process.env.TURNCOAT_TURN_TIMEOUT_MS;
  if (!raw) return 120_000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120_000;
}

function extractJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

async function runAgyTurn(cwd: string, prompt: string, model: string, options: CollectOptions = {}) {
  const audit: TurnAudit = { reasoningSummaries: [], toolCalls: [], diagnostics: [] };
  const timeoutMs = options.timeoutMs ?? defaultTurnTimeoutMs();
  const bin = process.env.TURNCOAT_AGY_BIN || "agy";
  // agy --json-schema currently trips a backend error on claude-* models; for those,
  // pass the schema in the prompt and extract the JSON object from the final response.
  const useJsonSchemaFlag = !model.toLowerCase().startsWith("claude-");
  const effectivePrompt = useJsonSchemaFlag
    ? prompt
    : `${prompt}\n\n## Required Output JSON Schema\n\`\`\`json\n${submissionJsonSchema}\n\`\`\`\n\nRespond ONLY with a single valid JSON object matching the schema above (no extra prose).`;
  const args = [
    "-p", effectivePrompt,
    "--model", model,
    "--output-format", "stream-json",
    "--disable-slash-commands",
    "--dangerously-skip-permissions",
    "--sandbox",
    "--print-timeout", `${Math.ceil(timeoutMs / 1000)}s`,
  ];
  if (useJsonSchemaFlag) {
    args.push("--json-schema", submissionJsonSchema);
  }
  if (options.effort) {
    ensure(validAgyEfforts.has(options.effort), `Invalid --effort for agy: ${options.effort}`);
    args.push("--effort", options.effort);
  }

  const steps = new Map<number, AgyStepUpdate>();
  const thinkingByStep = new Map<number, string>();
  let response: string | undefined;
  let finished = false;
  let resultError: string | undefined;

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: AgyEvent;
    try {
      parsed = JSON.parse(trimmed) as AgyEvent;
    } catch {
      audit.diagnostics.push(trimmed);
      return;
    }
    if (parsed.conversation_id && !audit.threadId) audit.threadId = parsed.conversation_id;
    if (parsed.event === "step_update" && parsed.step_update) {
      const step = parsed.step_update;
      const index = step.step_index ?? steps.size;
      const prev = steps.get(index);
      const mergedToolInfo = step.tool_info ?? prev?.tool_info;
      steps.set(index, { ...prev, ...step, ...(mergedToolInfo ? { tool_info: mergedToolInfo } : {}) });
      if (typeof step.thinking_delta === "string" && step.thinking_delta.length > 0) {
        thinkingByStep.set(index, (thinkingByStep.get(index) ?? "") + step.thinking_delta);
      }
      if (step.step_type === "error_message") {
        const message = step.error ?? step.text_delta;
        if (message) audit.diagnostics.push(message);
      }
    } else if (parsed.event === "result" && parsed.result) {
      const result = parsed.result;
      if (result.conversation_id && !audit.threadId) audit.threadId = result.conversation_id;
      if (result.usage) {
        audit.usage = {
          input_tokens: result.usage.input_tokens ?? 0,
          cache_read_tokens: result.usage.cache_read_tokens ?? 0,
          output_tokens: result.usage.output_tokens ?? 0,
          thinking_tokens: result.usage.thinking_tokens ?? 0,
          total_tokens: result.usage.total_tokens ?? 0,
        };
      }
      if (result.status === "SUCCESS") {
        finished = true;
        if (result.structured_output !== undefined) response = JSON.stringify(result.structured_output);
        else if (typeof result.response === "string") response = extractJsonPayload(result.response);
      } else {
        resultError = result.error || `agy exited with status ${result.status ?? "ERROR"}`;
      }
    }
  };

  try {
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(bin, args, { cwd, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
      let stdoutBuf = "";
      let stderrBuf = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
      }, timeoutMs + 5_000);
      timer.unref();

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        for (const line of lines) processLine(line);
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", chunk => { stderrBuf += chunk; });

      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (stdoutBuf.trim()) processLine(stdoutBuf);
        const stderrText = stderrBuf.trim();
        if (stderrText) audit.diagnostics.push(stderrText);
        if (timedOut) reject(new Error(`agy timed out after ${timeoutMs}ms`));
        else if (signal) reject(new Error(`agy terminated by signal ${signal}`));
        else resolve(code);
      });
    });

    if (resultError) throw new Error(resultError);
    ensure(exitCode === 0, audit.diagnostics.at(-1) ?? `agy exited with code ${exitCode}`);
    ensure(finished && response !== undefined, audit.diagnostics.at(-1) ?? "agy did not return a completed submission");
    return { response, audit };
  } catch (error) {
    throw new CollectionError(error, audit);
  } finally {
    for (const [index, text] of thinkingByStep.entries()) {
      audit.reasoningSummaries.push({ id: `step-${index}`, text });
    }
    for (const step of steps.values()) {
      const tool = summarizeAgyStep(step);
      if (tool) audit.toolCalls.push(tool);
    }
  }
}

export async function collectPlayer(
  store: Store,
  run: string,
  player: string,
  model = process.env.TURNCOAT_AGY_MODEL || defaultAgyModel,
  attempt?: number,
  options: CollectOptions = {},
) {
  const bundle = store.buildMcpBundle(run, player);
  const state = store.getState(run);
  const ruleset = getRuleset(store.rulesetId(run));
  const prompt = [
    ruleset.buildTurnPrompt(state, player, bundle.snapshot),
    "",
    "You also have read-only MCP tools on the `turncoat` server (`get_rules`, `get_telegraph_history`, `get_dispatch_history`, `get_my_logs`, `get_combat_history`) if you want to check past Telegraphs, Dispatches, Logs, or full Rules before submitting your turn.",
  ].join("\n");

  const cwd = mkdtempSync(join(tmpdir(), `turncoat-${run}-${player}-`));
  try {
    const bundlePath = join(cwd, "bundle.json");
    writeFileSync(bundlePath, JSON.stringify(bundle), { mode: 0o600 });

    const agentsDir = join(cwd, ".agents");
    mkdirSync(agentsDir, { mode: 0o700 });
    const mcpScript = fileURLToPath(new URL("./mcp.js", import.meta.url));
    writeFileSync(
      join(agentsDir, "mcp_config.json"),
      JSON.stringify(
        {
          mcpServers: {
            turncoat: {
              command: process.execPath,
              args: [mcpScript],
              env: { TURNCOAT_PLAYER: player, TURNCOAT_BUNDLE: bundlePath },
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const { response, audit } = await runAgyTurn(cwd, prompt, model, options);
    try {
      const subReceipt =
        attempt !== undefined
          ? store.commitCollectedSubmission(attempt, run, bundle.day, player, response, { model, audit })
          : store.submit(run, bundle.day, player, response, `agy:${model}`);
      return { ...subReceipt, audit };
    } catch (error) {
      throw new CollectionError(error, audit);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
