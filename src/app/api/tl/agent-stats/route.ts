import { authenticate, isError, ok } from '@/lib/api';
import { pool } from '@/lib/db';
import { tlScope } from '@/lib/tlScope';

export const runtime = 'nodejs';

/**
 * GET /api/tl/agent-stats — per-agent live stats for today, scoped to the TL.
 *
 * Same shape as /api/admin/agent-stats, but limited to the agents the TL is
 * responsible for (their reporting line + their groups' agents).
 */
export async function GET() {
  const u = await authenticate(['tl']);
  if (isError(u)) return u;

  const scope = await tlScope(u.id);
  if (scope.agentIds.length === 0) return ok({ agents: [] });

  const ph = scope.agentIds.map(() => '?').join(',');
  const [rows] = await pool.execute(
    `SELECT
       u.id,
       u.name                                   AS employee,
       u.role                                   AS role,
       COALESCE(e.status, 'offline')            AS status,
       COALESCE(cs.calls, 0)                    AS calls,
       COALESCE(cs.connected, 0)                AS connected,
       COALESCE(cs.success, 0)                  AS success,
       COALESCE(cs.talk_seconds, 0)             AS talkSeconds,
       COALESCE(ss.login_seconds, 0)            AS loginSeconds
     FROM users u
     LEFT JOIN employees e ON e.user_id = u.id
     LEFT JOIN (
       SELECT employee_id,
              COUNT(*)                                  AS calls,
              SUM(status IN ('connected','completed'))  AS connected,
              SUM(status = 'completed')                 AS success,
              SUM(duration_seconds)                     AS talk_seconds
       FROM calls
       WHERE created_at >= CURDATE()
       GROUP BY employee_id
     ) cs ON cs.employee_id = u.id
     LEFT JOIN (
       SELECT employee_id,
              SUM(TIMESTAMPDIFF(SECOND, login_at, COALESCE(logout_at, NOW()))) AS login_seconds
       FROM agent_sessions
       WHERE login_at >= CURDATE()
       GROUP BY employee_id
     ) ss ON ss.employee_id = u.id
     WHERE u.id IN (${ph})
     ORDER BY FIELD(u.role, 'manager', 'tl', 'employee'), u.name`,
    scope.agentIds,
  );

  return ok({ agents: rows });
}
