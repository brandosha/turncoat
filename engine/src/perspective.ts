import { getRuleset } from "./rules/index.js";
import type { Store } from "./store.js";

/**
 * Exports a character-focused YouTube documentary research packet for one commander:
 * their profile, Commander's Logs, private Telegraphs (sent/received), all public Dispatches,
 * anonymous combat history, and final/current standings.
 */
export function exportPerspective(store: Store, runId: string, playerId: string, throughDay?: number): Record<string, unknown> {
  const status = store.status(runId);
  const maxDay = throughDay !== undefined ? Math.min(throughDay, status.day) : status.day;
  const state = store.getState(runId, maxDay);
  const player = state.players[playerId];
  if (!player) throw new Error(`Unknown commander: ${playerId}`);

  const ruleset = getRuleset(store.rulesetId(runId));
  return {
    run: runId,
    throughDay: maxDay,
    finished: state.finished,
    commander: {
      id: player.id,
      name: player.name,
      color: player.color,
      profile: player.profile,
      alive: player.alive,
      eliminatedDay: player.eliminatedDay,
      kills: player.kills,
    },
    day1Spawns: state.day1Spawns,
    commandersLogs: store.getPlayerLogs(runId, playerId, 0, maxDay),
    telegraphs: store.getPlayerTelegraphHistory(runId, playerId, undefined, 1, maxDay),
    dispatches: store.getDispatchHistory(runId, 1, maxDay),
    combatHistory: store.getCombatHistory(runId, 1, maxDay),
    finalRankings: state.finalRankings,
    rulesReference: ruleset.loadRulesMarkdown(),
  };
}
