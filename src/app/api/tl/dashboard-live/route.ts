import { authenticate, isError, ok } from '@/lib/api';
import { query, queryOne } from '@/lib/db';
import { dialerSnapshot, liveAgentPresence } from '@/lib/realtime';
import { tlScope, callScope } from '@/lib/tlScope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/tl/dashboard-live — the Real-Time Dashboard, scoped to one TL.
 *
 * Same shape as /api/admin/dashboard-live, but every figure is limited to the
 * TL's agents and their groups' campaigns: a TL sees their own floor, never the
 * whole call centre.
 */
export async function GET() {
  const u = await authenticate(['tl']);
  if (isError(u)) return u;

  const scope = await tlScope(u.id);
  const snap = dialerSnapshot();

  // calls scope: made by one of my agents OR on one of my campaigns.
  const cs = callScope(scope, { employee: 'employee_id', campaign: 'campaign_id' });
  // leads scope: csv_data has a direct campaign_id.
  const leadScopeSql =
    scope.campaignIds.length > 0
      ? `campaign_id IN (${scope.campaignIds.map(() => '?').join(',')})`
      : '0';
  const leadParams = scope.campaignIds.length > 0 ? scope.campaignIds : [];

  const [inbound, outbound, topAgents, dispositions, abandoned, leads] =
    await Promise.all([
      queryOne<any>(
        `SELECT
           COALESCE(SUM(status = 'connected'), 0)                               AS answered,
           COALESCE(SUM(status IN
             ('no_answer','busy','failed','abandoned','cancelled','voicemail')), 0) AS unanswered,
           COALESCE(SUM(status IN ('dialing','ringing')), 0)                    AS ringing
         FROM calls
         WHERE direction = 'inbound'
           AND created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY
           AND ${cs.sql}`,
        cs.params,
      ),
      queryOne<any>(
        `SELECT
           COALESCE(SUM(status = 'connected'), 0)                               AS answered,
           COALESCE(SUM(status IN
             ('no_answer','busy','failed','abandoned','cancelled','voicemail')), 0) AS unanswered,
           COALESCE(SUM(status IN ('dialing','ringing')), 0)                    AS ringing
         FROM calls
         WHERE direction = 'outbound'
           AND created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY
           AND ${cs.sql}`,
        cs.params,
      ),
      query<any>(
        `SELECT u.name, COUNT(c.id) AS calls
           FROM calls c
           JOIN users u ON u.id = c.employee_id
          WHERE c.created_at >= CURDATE() AND c.created_at < CURDATE() + INTERVAL 1 DAY
            AND ${callScope(scope, { employee: 'c.employee_id', campaign: 'c.campaign_id' }).sql}
          GROUP BY c.employee_id, u.name
          ORDER BY calls DESC
          LIMIT 5`,
        callScope(scope, { employee: 'c.employee_id', campaign: 'c.campaign_id' }).params,
      ),
      query<any>(
        `SELECT disposition AS code, COUNT(*) AS n
           FROM calls
          WHERE created_at >= CURDATE() AND created_at < CURDATE() + INTERVAL 1 DAY
            AND disposition IS NOT NULL AND disposition <> ''
            AND ${cs.sql}
          GROUP BY disposition
          ORDER BY n DESC`,
        cs.params,
      ),
      query<any>(
        `SELECT DATE(created_at) AS d,
                COALESCE(SUM(status = 'abandoned'), 0) AS abandoned
           FROM calls
          WHERE created_at >= CURDATE() - INTERVAL 6 DAY
            AND ${cs.sql}
          GROUP BY DATE(created_at)
          ORDER BY d`,
        cs.params,
      ),
      queryOne<any>(
        `SELECT
           COUNT(*)                                                             AS total,
           COALESCE(SUM(call_status = 'NEW'), 0)                                AS to_be_dialled,
           COALESCE(SUM(call_count > 0), 0)                                     AS dialled,
           COALESCE(SUM(call_status = 'NEW'
                    OR (next_retry_at IS NOT NULL AND next_retry_at <= NOW())), 0) AS queue_now
         FROM csv_data
         WHERE ${leadScopeSql}`,
        leadParams,
      ),
    ]);

  // ---- Agent status: live presence registry, limited to this TL's agents ----
  const presence = liveAgentPresence();
  const mine = (presence ?? []).filter((a) => scope.agentIds.includes(a.id));
  const by = (s: string) => mine.filter((a) => a.agentState === s).length;
  const agents = {
    loggedIn: mine.length,
    onCall: by('INCALL'),
    ready: by('READY'),
    pausedWrap: by('PAUSE') + by('WRAPUP'),
    live: presence != null,
  };

  // Outbound lines on the wire right now, on this TL's campaigns only.
  const liveRinging = snap?.calls
    ? snap.calls.filter(
        (c) =>
          (c.state === 'ringing' || c.state === 'dialing') &&
          scope.campaignIds.includes(c.campaignId),
      ).length
    : null;

  const num = (v: any) => Number(v ?? 0);

  return ok({
    asOf: new Date().toISOString(),
    engineRunning: snap != null,
    agents,
    inbound: {
      answered: num(inbound?.answered),
      unanswered: num(inbound?.unanswered),
      ringing: num(inbound?.ringing),
    },
    outbound: {
      answered: num(outbound?.answered),
      unanswered: num(outbound?.unanswered),
      ringing: liveRinging ?? num(outbound?.ringing),
    },
    topAgents: topAgents.map((r: any) => ({ name: r.name, calls: Number(r.calls) })),
    dispositions: dispositions.map((r: any) => ({ code: r.code, n: Number(r.n) })),
    abandoned7d: abandoned.map((r: any) => ({
      date: r.d,
      abandoned: Number(r.abandoned),
    })),
    leads: {
      total: num(leads?.total),
      toBeDialled: num(leads?.to_be_dialled),
      dialled: num(leads?.dialled),
      queueNow: num(leads?.queue_now),
    },
  });
}
