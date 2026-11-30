import { query } from './db';
import { tlTeam, groupIdsForTL } from './groups';

/**
 * The slice of the floor a Team Lead may see: the agents they are responsible
 * for (reporting line + their groups' agents) and the campaigns their groups
 * own. Every TL-scoped dashboard/report query filters through this so a TL
 * never sees calls, leads or agents outside their own groups.
 */
export interface TLScope {
  agentIds: number[];
  campaignIds: number[];
}

export async function tlScope(tlId: number): Promise<TLScope> {
  const [team, groupIds] = await Promise.all([tlTeam(tlId), groupIdsForTL(tlId)]);
  const agentIds = team.map((e) => e.id);

  let campaignIds: number[] = [];
  if (groupIds.length > 0) {
    const ph = groupIds.map(() => '?').join(',');
    const rows = await query<{ id: number }>(
      `SELECT id FROM campaigns WHERE group_id IN (${ph})`,
      groupIds,
    );
    campaignIds = rows.map((r) => r.id);
  }

  return { agentIds, campaignIds };
}

/**
 * SQL fragment + params that limit a `calls` query to this TL's scope: calls
 * made by one of their agents OR on one of their campaigns. Returns a guard
 * that matches nothing when the TL has neither agents nor campaigns, so an
 * empty scope shows zeros rather than the whole floor.
 */
export function callScope(
  scope: TLScope,
  col: { employee: string; campaign: string },
): { sql: string; params: number[] } {
  const parts: string[] = [];
  const params: number[] = [];
  if (scope.agentIds.length > 0) {
    parts.push(`${col.employee} IN (${scope.agentIds.map(() => '?').join(',')})`);
    params.push(...scope.agentIds);
  }
  if (scope.campaignIds.length > 0) {
    parts.push(`${col.campaign} IN (${scope.campaignIds.map(() => '?').join(',')})`);
    params.push(...scope.campaignIds);
  }
  if (parts.length === 0) return { sql: '0', params: [] };
  return { sql: `(${parts.join(' OR ')})`, params };
}
