function dur(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const CALL_BADGE: Record<string, string> = {
  connected: 'bg-green-100 text-green-700',
  completed: 'bg-green-100 text-green-700',
  no_answer: 'bg-amber-100 text-amber-700',
  busy: 'bg-amber-100 text-amber-700',
  failed: 'bg-red-100 text-red-600',
  voicemail: 'bg-slate-100 text-slate-600',
  wrong_number: 'bg-red-100 text-red-600',
};

export interface TLRecentCall {
  id: number;
  phone_number: string;
  contact_name: string | null;
  status: string;
  duration_seconds: number;
  at_time: string;
  agent_name: string | null;
  campaign_name: string | null;
  dispo: string | null;
}

/**
 * Today's call log for the TL's agents / group campaigns. Rendered on the
 * server; it re-renders live because ConsoleShell mounts a LiveRefresh on the
 * 'calls' scope.
 */
export function TLRecentCalls({ recentCalls = [] }: { recentCalls?: TLRecentCall[] }) {
  return (
    <div className="rounded-2xl bg-white p-5 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold text-slate-500">
        Recent calls — today
        <span className="ml-2 rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-700">
          ● live
        </span>
      </h2>
      {recentCalls.length === 0 ? (
        <p className="text-sm text-slate-400">
          No calls yet today from your group&apos;s campaigns.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-slate-400">
                <th className="pb-2 pr-3">Time</th>
                <th className="pb-2 pr-3">Agent</th>
                <th className="pb-2 pr-3">Campaign</th>
                <th className="pb-2 pr-3">Phone</th>
                <th className="pb-2 pr-3">Status</th>
                <th className="pb-2 pr-3">Dispo</th>
                <th className="pb-2 text-right">Duration</th>
              </tr>
            </thead>
            <tbody>
              {recentCalls.map((c) => (
                <tr key={c.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3 text-xs text-slate-500">{c.at_time}</td>
                  <td className="py-2 pr-3 font-medium">{c.agent_name ?? '—'}</td>
                  <td className="py-2 pr-3 text-slate-600">{c.campaign_name ?? '—'}</td>
                  <td className="py-2 pr-3">{c.phone_number}</td>
                  <td className="py-2 pr-3">
                    <span
                      className={
                        'rounded-full px-2 py-0.5 text-xs font-medium ' +
                        (CALL_BADGE[c.status] ?? 'bg-slate-100 text-slate-600')
                      }
                    >
                      {c.status}
                    </span>
                  </td>
                  <td className="py-2 pr-3">
                    {c.dispo ? (
                      <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700">
                        {c.dispo}
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-2 text-right">{dur(Number(c.duration_seconds))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
