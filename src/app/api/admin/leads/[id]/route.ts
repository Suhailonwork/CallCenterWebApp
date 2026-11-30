import { authenticate, isError, ok, fail } from '@/lib/api';
import { query, queryOne, pool } from '@/lib/db';
import { tlOwnsCampaign } from '@/lib/groups';
import { finalizeLead } from '@/lib/leadWriter';
import { logAudit } from '@/lib/audit';
import {
  DISPOSITION_ACTION,
  parseDispositionRules,
  resolveDisposition,
} from '@/lib/dispositionRules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/leads/:id — one contact's complete story: its current
 * lifecycle state, every call attempt made against it, and the full dialer
 * event trail (selected → reserved → dial started → gateway → answered →
 * failed → retry scheduled → disposition → completed).
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const u = await authenticate(['admin', 'manager', 'tl']);
  if (isError(u)) return u;

  const leadId = Number(params.id);
  if (!Number.isInteger(leadId) || leadId <= 0) return fail('Invalid lead id');

  const lead = await queryOne<any>(
    `SELECT d.id, d.phone_number, d.name, d.email, d.company, d.custom_fields,
            d.campaign_id, ca.name AS campaign_name,
            d.list_id, l.name AS list_name, l.active AS list_active,
            d.call_status, d.called, d.call_count, d.recycle_attempts,
            d.priority, d.last_disposition, d.pre_dial_status,
            d.assigned_to, ag.name AS assigned_name,
            d.last_gateway_id, g.name AS last_gateway_name,
            DATE_FORMAT(d.last_call_at,      '%Y-%m-%dT%H:%i:%s') AS last_call_at,
            DATE_FORMAT(d.next_retry_at,     '%Y-%m-%dT%H:%i:%s') AS next_retry_at,
            DATE_FORMAT(d.claimed_at,        '%Y-%m-%dT%H:%i:%s') AS claimed_at,
            DATE_FORMAT(d.status_changed_at, '%Y-%m-%dT%H:%i:%s') AS status_changed_at,
            DATE_FORMAT(d.completed_at,      '%Y-%m-%dT%H:%i:%s') AS completed_at,
            DATE_FORMAT(d.created_at,        '%Y-%m-%dT%H:%i:%s') AS created_at
       FROM csv_data d
       JOIN campaigns ca ON ca.id = d.campaign_id
       LEFT JOIN lists l        ON l.id = d.list_id
       LEFT JOIN users ag       ON ag.id = d.assigned_to
       LEFT JOIN gsm_gateways g ON g.id = d.last_gateway_id
      WHERE d.id = ?`,
    [leadId],
  );
  if (!lead) return fail('Contact not found', 404);

  // RBAC: a TL may only open leads of campaigns inside their own groups.
  if (u.role === 'tl' && !(await tlOwnsCampaign(u.id, Number(lead.campaign_id)))) {
    return fail('Campaign is not in your group', 403);
  }

  const [calls, events] = await Promise.all([
    query<any>(
      `SELECT c.id, c.status, c.lead_status, c.disposition, c.dial_source,
              c.attempt_no, c.duration_seconds, c.ring_seconds, c.hangup_cause,
              c.recording_url,
              c.employee_id, u.name AS agent_name,
              c.gateway_id, g.name AS gateway_name,
              DATE_FORMAT(c.started_at,  '%Y-%m-%dT%H:%i:%s') AS started_at,
              DATE_FORMAT(c.answered_at, '%Y-%m-%dT%H:%i:%s') AS answered_at,
              DATE_FORMAT(c.ended_at,    '%Y-%m-%dT%H:%i:%s') AS ended_at,
              n.note, n.tags
         FROM calls c
         LEFT JOIN users u        ON u.id = c.employee_id
         LEFT JOIN gsm_gateways g ON g.id = c.gateway_id
         LEFT JOIN call_notes n   ON n.call_id = c.id
        WHERE c.csv_data_id = ?
        ORDER BY c.id DESC
        LIMIT 200`,
      [leadId],
    ),
    query<any>(
      `SELECT id, event, status_from, status_to, agent_id, gateway_id, call_id, detail,
              DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s.%f') AS created_at
         FROM dialer_log
        WHERE csv_data_id = ?
        ORDER BY id DESC
        LIMIT 500`,
      [leadId],
    ).catch(() => []),
  ]);

  return ok({ lead, calls, events });
}

/**
 * PATCH /api/admin/leads/:id — re-disposition one lead directly, from the
 * Admin or TL customer search. The chosen code is resolved against the
 * campaign's disposition rules and applied through finalizeLead, exactly as an
 * agent wrap-up would: the lead lands on the disposition's resting status, its
 * redial (or close / DNC) is scheduled, and the change is audit-logged. No
 * call-history row is written — this is a manual correction, not a call.
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const u = await authenticate(['admin', 'tl']);
  if (isError(u)) return u;

  const leadId = Number(params.id);
  if (!Number.isInteger(leadId) || leadId <= 0) return fail('Invalid lead id');

  const body = await req.json().catch(() => ({} as any));
  const code = String(body?.code ?? '').trim();
  const reason = body?.reason != null ? String(body.reason).trim() : null;
  const followUpAtRaw = body?.followUpAt ? String(body.followUpAt).trim() : '';
  if (!code) return fail('A disposition code is required');

  const lead = await queryOne<{ campaign_id: number }>(
    'SELECT campaign_id FROM csv_data WHERE id = ?',
    [leadId],
  );
  if (!lead) return fail('Contact not found', 404);

  // RBAC: a TL may only re-disposition leads of campaigns inside their groups.
  if (u.role === 'tl' && !(await tlOwnsCampaign(u.id, Number(lead.campaign_id)))) {
    return fail('Campaign is not in your group', 403);
  }

  const camp = await queryOne<{ disposition_rules: unknown }>(
    'SELECT disposition_rules FROM campaigns WHERE id = ?',
    [lead.campaign_id],
  );
  const rule = resolveDisposition({
    code,
    reason,
    overrides: parseDispositionRules(camp?.disposition_rules),
  });
  if (!rule) return fail('Unknown disposition code');

  // A closing/DNC disposition can never also book a callback.
  const closes =
    rule.action === DISPOSITION_ACTION.CLOSE || rule.action === DISPOSITION_ACTION.DNC;
  const followUpAt = !closes && followUpAtRaw ? followUpAtRaw.replace('T', ' ') : null;
  if (rule.requires_followup && !followUpAt) {
    return fail(`"${rule.code}" needs a follow-up date and time`);
  }

  const plan = await finalizeLead(pool, {
    leadId,
    status: rule.status ?? 'CONNECTED',
    disposition: rule.code,
    dispositionRule: rule,
    followUpAt: followUpAt ?? undefined,
    release: true,
  });
  if (!plan) return fail('Contact not found', 404);

  await logAudit({
    userId: u.id,
    action: 'lead.disposition',
    entity: 'csv_data',
    entityId: leadId,
    details: {
      code: rule.code,
      reason: rule.reason,
      status: plan.status,
      willRetry: plan.willRetry,
      nextRetryAt: plan.nextRetryAt,
    },
  });

  return ok({
    id: leadId,
    disposition: rule.code,
    reason: rule.reason,
    status: plan.status,
    willRetry: plan.willRetry,
    nextRetryAt: plan.nextRetryAt,
  });
}
