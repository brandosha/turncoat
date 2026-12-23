import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Codex, type ModelReasoningEffort, type ThreadItem } from "@openai/codex-sdk";
import { z } from "zod";
import {
  CollectionError,
  collectPlayerTurn,
  defaultTurnTimeoutMs,
  type CollectOptions,
  type PlayerTurn,
  type ToolAuditItem,
  type TurnAudit,
} from "./collector.js";
import { TURNCOAT_MCP_TOOLS } from "./mcp.js";
import type { Store } from "./store.js";

export const defaultCodexEffort = "low";

const codexEfforts: ReadonlySet<string> = new Set<ModelReasoningEffort>([
  "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent",
]);

const features = {
  apps: false,
  hooks: false,
  memories: false,
  multi_agent: false,
  plugins: false,
  shell_tool: false,
};

let configuredServers: Promise<string[]> | undefined;

async function listConfiguredServers(cwd: string): Promise<string[]> {
  const sdkRequire = createRequire(import.meta.resolve("@openai/codex-sdk"));
  const cli = join(dirname(sdkRequire.resolve("@openai/codex/package.json")), "bin", "codex.js");
  const featureOverrides = Object.keys(features).flatMap(feature => ["--config", `features.${feature}=false`]);
  const { stdout } = await promisify(execFile)(process.execPath, [cli, ...featureOverrides, "mcp", "list", "--json"], {
    cwd,
    timeout: 10_000,
  });
  const servers = z.array(z.object({ name: z.string(), enabled: z.boolean() })).parse(JSON.parse(stdout));
  return servers.filter(server => server.enabled).map(server => server.name);
}

export function isCodexEffort(effort: string): effort is ModelReasoningEffort {
  return codexEfforts.has(effort);
}

const omitField = {
  type: "object",
  properties: { $omit: { type: "boolean", enum: [true] } },
  required: ["$omit"],
  additionalProperties: false,
};

type JsonSchema = {
  [keyword: string]: unknown;
  $schema?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  const?: unknown;
};

// Codex requires every object key. A separate omission value preserves null,
// which clears a commander parameter while an omitted key leaves it alone.
function requireAllFields(schema: JsonSchema): JsonSchema {
  const { properties, required, items, anyOf, oneOf, const: literal, $schema, ...keywords } = schema;
  const alternatives = anyOf ?? oneOf;
  return {
    ...keywords,
    ...(literal === undefined ? {} : { enum: [literal] }),
    ...(alternatives ? { anyOf: alternatives.map(requireAllFields) } : {}),
    ...(items ? { items: requireAllFields(items) } : {}),
    ...(properties
      ? {
          properties: Object.fromEntries(Object.entries(properties).map(([key, child]) => {
            const field = requireAllFields(child);
            return [key, required?.includes(key) ? field : { anyOf: [field, omitField] }];
          })),
          required: Object.keys(properties),
        }
      : {}),
  };
}

export function codexOutputSchema(submissionSchema: z.ZodType) {
  return requireAllFields(z.toJSONSchema(submissionSchema, { target: "draft-07" }) as JsonSchema);
}

export function decodeCodexSubmission(response: string): string {
  const submission: unknown = JSON.parse(response, (_key, value: unknown) => {
    if (value && typeof value === "object" && Object.keys(value).length === 1 && "$omit" in value && value.$omit === true) {
      return undefined;
    }
    return value;
  });
  if (!submission || typeof submission !== "object" || Array.isArray(submission)) {
    throw new Error("Codex did not return a JSON submission object");
  }
  return JSON.stringify(submission);
}

function auditTool(item: ThreadItem): ToolAuditItem | undefined {
  switch (item.type) {
    case "mcp_tool_call":
      return {
        id: item.id,
        type: item.type,
        server: item.server,
        tool: item.tool,
        arguments: item.arguments,
        status: item.status,
        error: item.error?.message,
        expected: item.server === "turncoat" && TURNCOAT_MCP_TOOLS.has(item.tool),
      };
    case "command_execution":
    case "file_change":
    case "web_search":
    case "collab_tool_call":
    case "tool_call":
      return { id: item.id, type: item.type, expected: false };
  }
}

async function runCodexTurn(
  turn: PlayerTurn,
  model: string | undefined,
  options: CollectOptions,
): Promise<{ response: string; audit: TurnAudit }> {
  const audit: TurnAudit = { reasoningSummaries: [], toolCalls: [], diagnostics: [] };
  const tools = new Map<string, ToolAuditItem>();
  const timeoutMs = options.timeoutMs ?? defaultTurnTimeoutMs();
  const signal = AbortSignal.timeout(Math.min(Math.ceil(timeoutMs), 2_147_483_647));
  let response: string | undefined;
  try {
    const effort = options.effort ?? defaultCodexEffort;
    if (!isCodexEffort(effort)) throw new Error(`Invalid --effort for codex: ${effort}`);
    // Codex merges MCP overrides with user config. Disable inherited servers for game turns.
    configuredServers ??= listConfiguredServers(turn.cwd).catch(error => {
      configuredServers = undefined;
      throw error;
    });
    const disabledServers = (await configuredServers)
      .filter(name => name !== "turncoat")
      .map(name => `${JSON.stringify(name)}={enabled=false}`);
    signal.throwIfAborted();
    const { command, args, env } = turn.mcp;
    const mcpEnv = Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(", ");
    const turncoat = `turncoat={command=${JSON.stringify(command)}, args=${JSON.stringify(args)}, env={${mcpEnv}}, enabled=true, required=true, enabled_tools=${JSON.stringify([...TURNCOAT_MCP_TOOLS])}, disabled_tools=[]}`;
    const codex = new Codex({
      config: { features },
      configOverrides: [`mcp_servers={${[turncoat, ...disabledServers].join(", ")}}`],
    });
    const thread = codex.startThread({
      workingDirectory: turn.cwd,
      skipGitRepoCheck: true,
      sandboxMode: "read-only",
      approvalPolicy: "never",
      webSearchMode: "disabled",
      modelReasoningEffort: effort,
      ...(model ? { model } : {}),
    });
    const { events } = await thread.runStreamed(
      `${turn.prompt}\n\nFor every optional field you want to omit, emit {"$omit":true}. For commander parameter updates, null clears the parameter and {"$omit":true} leaves it unchanged.`,
      { outputSchema: codexOutputSchema(turn.submissionSchema), signal },
    );
    for await (const event of events) {
      switch (event.type) {
        case "thread.started":
          audit.threadId = event.thread_id;
          break;
        case "turn.completed":
          audit.usage = {
            input_tokens: event.usage.input_tokens,
            cache_read_tokens: event.usage.cached_input_tokens,
            output_tokens: event.usage.output_tokens,
            thinking_tokens: event.usage.reasoning_output_tokens,
            total_tokens: event.usage.input_tokens + event.usage.output_tokens,
          };
          break;
        case "turn.failed":
          throw new Error(event.error.message);
        case "error":
          audit.diagnostics.push(event.message);
          break;
        case "item.started":
        case "item.updated":
        case "item.completed": {
          const { item } = event;
          const tool = auditTool(item);
          if (tool) tools.set(tool.id, tool);
          if (event.type === "item.completed") {
            if (item.type === "reasoning") audit.reasoningSummaries.push({ id: item.id, text: item.text });
            if (item.type === "error") audit.diagnostics.push(item.message);
            if (item.type === "agent_message" && item.phase !== "commentary" && item.phase !== "partial_answer") {
              response = item.text;
            }
          }
          break;
        }
      }
    }
    if (!audit.usage || !response) {
      throw new Error(audit.diagnostics.at(-1) ?? "Codex did not return a completed submission");
    }
    return { response: decodeCodexSubmission(response), audit };
  } catch (error) {
    throw new CollectionError(signal.aborted ? new Error(`Codex timed out after ${timeoutMs}ms`) : error, audit);
  } finally {
    audit.toolCalls.push(...tools.values());
  }
}

export function collectCodexPlayer(
  store: Store,
  run: string,
  player: string,
  model: string | undefined,
  attempt?: number,
  options: CollectOptions = {},
) {
  return collectPlayerTurn(store, run, player, { collector: "codex", model: model ?? "default", attempt }, turn =>
    runCodexTurn(turn, model, options),
  );
}
