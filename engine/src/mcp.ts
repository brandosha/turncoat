import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { PlayerSnapshot } from "./rules/current/dossier.js";

export interface McpBundle {
  run: string;
  day: number;
  player: string;
  snapshot: PlayerSnapshot;
  rules: string;
  telegraphs: Array<{ day: number; from: string; to: string; message: string; attachedProtocolId?: string }>;
  dispatches: Array<{ day: number; from: string; message: string }>;
  logs: Array<{ day: number; log: string }>;
  combatHistory: Array<{ day: number; [key: string]: unknown }>;
}

export const TURNCOAT_MCP_TOOLS = new Set([
  "get_dossier",
  "get_rules",
  "get_telegraph_history",
  "get_dispatch_history",
  "get_my_logs",
  "get_combat_history",
]);

export function createPlayerMcp(bundle: McpBundle, player: string): McpServer {
  if (!player || bundle.player !== player || bundle.snapshot.commander.id !== player) {
    throw new Error("Player does not match the authorized MCP snapshot");
  }

  const server = new McpServer({ name: "turncoat", version: "0.1.0" });
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

  server.registerTool(
    "get_dossier",
    { description: "Read your current-day fog-of-war dossier, own regiments, visible tiles, and known protocols.", annotations: readOnly },
    () => ok(bundle.snapshot),
  );

  server.registerTool(
    "get_rules",
    { description: "Read the complete Turncoat game rules and mechanics (RULES.md).", annotations: readOnly },
    () => ok({ rules: bundle.rules }),
  );

  server.registerTool(
    "get_telegraph_history",
    {
      description: "Read previous private Telegraphs you sent or received across earlier days.",
      annotations: readOnly,
      inputSchema: {
        with_commander: z.string().optional(),
        from_day: z.number().int().min(1).optional(),
        to_day: z.number().int().min(1).optional(),
      },
    },
    ({ with_commander, from_day, to_day }) => {
      const filtered = bundle.telegraphs.filter(
        t =>
          (!with_commander || t.from === with_commander || t.to === with_commander) &&
          (from_day === undefined || t.day >= from_day) &&
          (to_day === undefined || t.day <= to_day),
      );
      return ok({ telegraphs: filtered });
    },
  );

  server.registerTool(
    "get_dispatch_history",
    {
      description: "Read previous public Dispatches broadcast by all commanders.",
      annotations: readOnly,
      inputSchema: {
        from_day: z.number().int().min(1).optional(),
        to_day: z.number().int().min(1).optional(),
      },
    },
    ({ from_day, to_day }) => {
      const filtered = bundle.dispatches.filter(
        d =>
          (from_day === undefined || d.day >= from_day) &&
          (to_day === undefined || d.day <= to_day),
      );
      return ok({ dispatches: filtered });
    },
  );

  server.registerTool(
    "get_my_logs",
    {
      description: "Read your own previous Commander's Logs (private_thought entries, including Day 0 carryover log if any).",
      annotations: readOnly,
      inputSchema: {
        from_day: z.number().int().min(0).optional(),
        to_day: z.number().int().min(0).optional(),
      },
    },
    ({ from_day, to_day }) => {
      const filtered = bundle.logs.filter(
        l =>
          (from_day === undefined || l.day >= from_day) &&
          (to_day === undefined || l.day <= to_day),
      );
      return ok({ logs: filtered });
    },
  );

  server.registerTool(
    "get_combat_history",
    {
      description: "Read anonymous post-combat receipts from previous days.",
      annotations: readOnly,
      inputSchema: {
        from_day: z.number().int().min(1).optional(),
        to_day: z.number().int().min(1).optional(),
      },
    },
    ({ from_day, to_day }) => {
      const filtered = bundle.combatHistory.filter(
        c =>
          (from_day === undefined || c.day >= from_day) &&
          (to_day === undefined || c.day <= to_day),
      );
      return ok({ combat_receipts: filtered });
    },
  );

  return server;
}

const isMain = process.argv[1] && process.argv[1].endsWith("mcp.js");
if (isMain) {
  const player = process.env.TURNCOAT_PLAYER;
  const bundlePath = process.env.TURNCOAT_BUNDLE;
  if (!bundlePath || !player) {
    throw new Error("TURNCOAT_PLAYER and TURNCOAT_BUNDLE are required");
  }
  const bundle = JSON.parse(readFileSync(bundlePath, "utf8")) as McpBundle;
  const server = createPlayerMcp(bundle, player);
  await server.connect(new StdioServerTransport());
}
