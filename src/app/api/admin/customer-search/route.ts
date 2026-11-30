import { authenticate, isError, ok } from '@/lib/api';
import { query } from '@/lib/db';
import { tlScope } from '@/lib/tlScope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/customer-search?q=…
 *
 * Look a customer up by phone, name or loan number (loan lives inside
 * custom_fields) for the Admin and TL consoles. Each hit carries its current
 * disposition and lead status so it can be re-dispositioned in place.
 *
 * Admin sees every campaign; a TL is limited to the campaigns their groups own
 * — the same scope their dashboard and lead view use.
 */

interface SearchResult {
  id: number | null;
  phone: string;
  name: string | null;
  email: string | null;
  company: string | null;
  campaign: string | null;
  campaign_id: number | null;
  list: string | null;
  status: string | null;
  disposition: string | null;
  fields: [string, string][];
  calls: number;
  last_call_at: string | null;
  in_data: boolean;
}

function fieldEntries(raw: unknown): [string, string][] {
  let parsed: unknown = raw;
  if (!parsed) return [];
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  let pairs: [string, unknown][] = [];
  if (Array.isArray(parsed)) {
    pairs = parsed
      .filter((p) => Array.isArray(p) && p.length >= 2)
      .map((p) => [String((p as unknown[])[0]), (p as unknown[])[1]] as [string, unknown]);
  } else if (parsed && typeof parsed === 'object') {
    pairs = Object.entries(parsed as Record<string, unknown>);
  }
  return pairs
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    .map(([k, v]) => [k, String(v)] as [string, string]);
}

export async function GET(req: Request) {
  const u = await authenticate(['admin', 'tl']);
  if (isError(u)) return u;

  const q = (new URL(req.url).searchParams.get('q') ?? '').trim();
  if (q.length < 2) return ok({ results: [], query: q });

  const like = `%${q}%`;

  // A TL is limited to their own campaigns; an empty scope returns nothing
  // rather than the whole floor.
  let campaignIds: number[] | null = null; // null = admin / unscoped
  if (u.role === 'tl') {
    campaignIds = (await tlScope(u.id)).campaignIds;
    if (campaignIds.length === 0) return ok({ results: [], query: q });
  }
  const scopeSql =
    campaignIds && campaignIds.length > 0
      ? ` AND d.campaign_id IN (${campaignIds.map(() => '?').join(',')})`
      : '';
  const scopeParams = campaignIds ?? [];

  // 1) Live leads — full record, so loan / name / phone all resolve here.
  const leads = await query<{
    id: number;
    phone_number: string;
    name: string | null;
    email: string | null;
    company: string | null;
    custom_fields: unknown;
    call_status: string | null;
    last_disposition: string | null;
    last_call_at: string | null;
    campaign: string | null;
    campaign_id: number | null;
    list: string | null;
  }>(
    `SELECT d.id, d.phone_number, d.name, d.email, d.company, d.custom_fields,
            d.call_status, d.last_disposition,
            DATE_FORMAT(d.last_call_at, '%Y-%m-%d %H:%i:%s') AS last_call_at,
            cmp.name AS campaign, d.campaign_id, l.name AS list
       FROM csv_data d
       LEFT JOIN campaigns cmp ON cmp.id = d.campaign_id
       LEFT JOIN lists l       ON l.id = d.list_id
      WHERE (d.phone_number LIKE ? OR d.name LIKE ? OR d.custom_fields LIKE ?)${scopeSql}
      ORDER BY (d.last_call_at IS NULL), d.last_call_at DESC, d.id DESC
      LIMIT 40`,
    [like, like, like, ...scopeParams],
  );

  const results: SearchResult[] = [];
  const seen = new Set<string>();

  for (const d of leads) {
    const phone = d.phone_number;
    if (seen.has(phone)) continue;
    seen.add(phone);
    results.push({
      id: d.id,
      phone,
      name: d.name,
      email: d.email,
      company: d.company,
      campaign: d.campaign,
      campaign_id: d.campaign_id,
      list: d.list,
      status: d.call_status,
      disposition: d.last_disposition,
      fields: fieldEntries(d.custom_fields),
      calls: 0,
      last_call_at: d.last_call_at,
      in_data: true,
    });
  }

  // 2) History-only numbers. For a TL, limit to calls on their campaigns so
  //    the scope holds; an admin sees all.
  const histScopeSql =
    campaignIds && campaignIds.length > 0
      ? ` AND c.campaign_id IN (${campaignIds.map(() => '?').join(',')})`
      : '';
  const hist = await query<{
    phone_number: string;
    name: string | null;
    total: number;
    last_at: string | null;
  }>(
    `SELECT c.phone_number,
            MAX(c.contact_name) AS name,
            COUNT(*) AS total,
            DATE_FORMAT(MAX(c.created_at), '%Y-%m-%d %H:%i:%s') AS last_at
       FROM calls c
      WHERE (c.phone_number LIKE ? OR c.contact_name LIKE ?)${histScopeSql}
      GROUP BY c.phone_number
      ORDER BY last_at DESC
      LIMIT 40`,
    [like, like, ...scopeParams],
  );

  const histByPhone = new Map(hist.map((h) => [h.phone_number, h]));
  for (const r of results) {
    const h = histByPhone.get(r.phone);
    if (h) r.calls = Number(h.total) || 0;
  }
  for (const h of hist) {
    if (seen.has(h.phone_number)) continue;
    seen.add(h.phone_number);
    results.push({
      id: null,
      phone: h.phone_number,
      name: h.name,
      email: null,
      company: null,
      campaign: null,
      campaign_id: null,
      list: null,
      status: null,
      disposition: null,
      fields: [],
      calls: Number(h.total) || 0,
      last_call_at: h.last_at,
      in_data: false,
    });
  }

  return ok({ results, query: q });
}
