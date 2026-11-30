'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Search, X, CheckCircle2, Tag, History } from 'lucide-react';
import {
  DISPOSITION_CATALOG,
  resolveDisposition,
  describeRule,
} from '@/lib/dispositionRules';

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

/** The catalogue entry for a code (case-insensitive). */
function catalogEntry(code: string) {
  return DISPOSITION_CATALOG.find(
    (d: any) => d.code.toLowerCase() === code.toLowerCase(),
  ) as any;
}

function initialsOf(name: string | null, fallback: string) {
  if (!name) return fallback.slice(-2);
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Admin / TL customer lookup by loan number, phone or name, with a direct
 * re-disposition that writes straight to the lead in the database.
 */
export function DispositionSearch({ historyBase }: { historyBase: string }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  // Per-card disposition form state, keyed by phone.
  const [code, setCode] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [followUp, setFollowUp] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults(null);
      setError(null);
      setLoading(false);
      return;
    }
    let stale = false;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/admin/customer-search?q=${encodeURIComponent(term)}`,
          { cache: 'no-store' },
        );
        const json = await res.json().catch(() => ({}));
        if (stale) return;
        if (!res.ok) throw new Error(json.error ?? 'Search failed');
        setResults(json.results ?? []);
        setError(null);
      } catch (e: any) {
        if (!stale) {
          setError(e?.message ?? 'Search failed');
          setResults(null);
        }
      } finally {
        if (!stale) setLoading(false);
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q]);

  async function saveDispo(r: SearchResult) {
    if (r.id === null) return;
    const c = code[r.phone] ?? '';
    if (!c) {
      toast.error('Pick a disposition first');
      return;
    }
    const rsn = reason[r.phone] ?? '';
    const preview = resolveDisposition({ code: c, reason: rsn || undefined });
    const needsFollowUp = Boolean(preview?.requires_followup);
    const fu = followUp[r.phone] ?? '';
    if (needsFollowUp && !fu) {
      toast.error(`"${c}" needs a follow-up date and time`);
      return;
    }

    setSaving(r.phone);
    try {
      const res = await fetch(`/api/admin/leads/${r.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: c,
          reason: rsn || undefined,
          followUpAt: needsFollowUp ? fu : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? 'Could not update disposition');
        return;
      }
      toast.success(`Disposition set to ${json.disposition} — lead now ${json.status}`);
      // Reflect the change in the card without a re-search.
      setResults((prev) =>
        prev
          ? prev.map((x) =>
              x.phone === r.phone
                ? { ...x, disposition: json.disposition, status: json.status }
                : x,
            )
          : prev,
      );
    } catch {
      toast.error('Network error — disposition not saved');
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">Customer Search</h1>
        <p className="text-sm text-slate-500">
          Look up a customer by loan number, phone or name, and set their
          disposition directly.
        </p>
      </div>

      {/* Search field */}
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <Search className="h-4 w-4 shrink-0 text-slate-400" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search by loan number, phone or name…"
          className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
        />
        {q && (
          <button
            onClick={() => setQ('')}
            aria-label="Clear"
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Results */}
      <div className="space-y-2">
        {q.trim().length < 2 && (
          <p className="px-1 py-6 text-center text-sm text-slate-400">
            Type at least 2 characters — loan number, phone or name.
          </p>
        )}
        {q.trim().length >= 2 && loading && !results && (
          <p className="px-1 py-6 text-center text-sm text-slate-400">Searching…</p>
        )}
        {error && <p className="px-1 py-6 text-center text-sm text-red-600">{error}</p>}
        {results && results.length === 0 && !loading && (
          <p className="px-1 py-6 text-center text-sm text-slate-400">
            No customer found for “{q.trim()}”.
          </p>
        )}

        {results?.map((r) => {
          const isOpen = openId === r.phone;
          const selectedCode = code[r.phone] ?? '';
          const entry = selectedCode ? catalogEntry(selectedCode) : null;
          const preview = selectedCode
            ? resolveDisposition({
                code: selectedCode,
                reason: reason[r.phone] || undefined,
              })
            : null;
          const needsFollowUp = Boolean(preview?.requires_followup);

          return (
            <div
              key={r.phone}
              className="rounded-xl border border-slate-200 bg-white shadow-sm transition hover:border-slate-300"
            >
              <button
                onClick={() => setOpenId(isOpen ? null : r.phone)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-[11px] font-semibold text-white">
                  {initialsOf(r.name, r.phone)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-slate-900">
                    {r.name ?? 'Unknown contact'}
                  </span>
                  <span className="block truncate font-mono text-xs text-slate-500">
                    {r.phone}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {r.campaign ? (
                    <span className="max-w-[10rem] truncate rounded-full bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-200">
                      {r.campaign}
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-600/20">
                      History only
                    </span>
                  )}
                  {r.disposition ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                      <Tag className="h-3 w-3" />
                      {r.disposition}
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400">no dispo</span>
                  )}
                </span>
              </button>

              {isOpen && (
                <div className="border-t border-slate-100 px-3 py-3">
                  {/* Record details */}
                  {(r.list || r.status || r.company || r.email) && (
                    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                      {r.list && <span>List: <span className="text-slate-700">{r.list}</span></span>}
                      {r.status && <span>Status: <span className="text-slate-700">{r.status}</span></span>}
                      {r.company && <span>Company: <span className="text-slate-700">{r.company}</span></span>}
                      {r.email && <span>Email: <span className="text-slate-700">{r.email}</span></span>}
                    </div>
                  )}

                  {r.fields.length > 0 && (
                    <div className="mb-3 grid gap-1.5 sm:grid-cols-2">
                      {r.fields.map(([k, v]) => (
                        <div
                          key={k}
                          className="min-w-0 rounded-lg bg-slate-50 px-2.5 py-1.5 ring-1 ring-inset ring-slate-200"
                        >
                          <p className="truncate text-[10px] font-medium uppercase tracking-wide text-slate-500">
                            {k}
                          </p>
                          <p className="truncate text-sm font-medium text-slate-800" title={v}>
                            {v}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {r.id === null ? (
                    <p className="flex items-center gap-1.5 text-xs text-slate-400">
                      <History className="h-3.5 w-3.5" />
                      Known from the call history only — no lead record to
                      re-disposition.
                    </p>
                  ) : (
                    /* Re-disposition form */
                    <div className="space-y-2.5 rounded-lg bg-slate-50 p-3 ring-1 ring-inset ring-slate-200">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Change disposition
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                            Disposition
                          </label>
                          <select
                            value={selectedCode}
                            onChange={(e) => {
                              const v = e.target.value;
                              setCode((m) => ({ ...m, [r.phone]: v }));
                              setReason((m) => ({ ...m, [r.phone]: '' }));
                            }}
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                          >
                            <option value="">Select…</option>
                            {DISPOSITION_CATALOG.map((d: any) => (
                              <option key={d.code} value={d.code}>
                                {d.code} — {d.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        {entry && entry.reasons.length > 0 && (
                          <div>
                            <label className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                              Reason
                            </label>
                            <select
                              value={reason[r.phone] ?? ''}
                              onChange={(e) =>
                                setReason((m) => ({ ...m, [r.phone]: e.target.value }))
                              }
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200"
                            >
                              <option value="">Any / none</option>
                              {entry.reasons.map((rs: any) => (
                                <option key={rs.value} value={rs.value}>
                                  {rs.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>

                      {needsFollowUp && (
                        <div>
                          <label className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">
                            Follow-up date &amp; time
                          </label>
                          <input
                            type="datetime-local"
                            value={followUp[r.phone] ?? ''}
                            onChange={(e) =>
                              setFollowUp((m) => ({ ...m, [r.phone]: e.target.value }))
                            }
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200 sm:w-auto"
                          />
                        </div>
                      )}

                      {preview && (
                        <p className="text-xs text-slate-500">{describeRule(preview)}</p>
                      )}

                      <button
                        onClick={() => saveDispo(r)}
                        disabled={!selectedCode || saving === r.phone}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {saving === r.phone ? 'Saving…' : 'Save disposition'}
                      </button>
                    </div>
                  )}

                  {historyBase && (
                    <a
                      href={`${historyBase}/${encodeURIComponent(r.phone)}`}
                      className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
                    >
                      <History className="h-3.5 w-3.5" />
                      View full history
                    </a>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
