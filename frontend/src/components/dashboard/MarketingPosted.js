import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight, Instagram, Linkedin, Pencil, Save, X, Youtube } from 'lucide-react';
import api from '../../utils/api';
import useAutoRefresh from '../../hooks/useAutoRefresh';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

// Dashboard > Marketing > Social Media: posts that went out, per day and account, in the style of the weekly tracker.
// Weeks run Friday to Thursday. The numbers come from the Social Media Agent; nothing is typed in here.

const PLATFORM = { linkedin: { label: 'LinkedIn', icon: Linkedin }, youtube: { label: 'YouTube', icon: Youtube }, instagram: { label: 'Instagram', icon: Instagram } };
// One colour per project, the same in every row.
const COLORS = [
  { solid: 'bg-sky-500', light: 'bg-sky-50', dark: 'bg-sky-500/10', line: 'border-b-sky-500', pill: 'bg-sky-100 text-sky-700', pillDark: 'bg-sky-500/20 text-sky-400' },
  { solid: 'bg-violet-500', light: 'bg-violet-50', dark: 'bg-violet-500/10', line: 'border-b-violet-500', pill: 'bg-violet-100 text-violet-700', pillDark: 'bg-violet-500/20 text-violet-400' },
  { solid: 'bg-emerald-500', light: 'bg-emerald-50', dark: 'bg-emerald-500/10', line: 'border-b-emerald-500', pill: 'bg-emerald-100 text-emerald-700', pillDark: 'bg-emerald-500/20 text-emerald-400' },
  { solid: 'bg-orange-500', light: 'bg-orange-50', dark: 'bg-orange-500/10', line: 'border-b-orange-500', pill: 'bg-orange-100 text-orange-700', pillDark: 'bg-orange-500/20 text-orange-400' },
  { solid: 'bg-rose-500', light: 'bg-rose-50', dark: 'bg-rose-500/10', line: 'border-b-rose-500', pill: 'bg-rose-100 text-rose-700', pillDark: 'bg-rose-500/20 text-rose-400' },
];
const at = (iso) => new Date(`${iso}T00:00:00`);
const short = (iso) => at(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const moveMonth = (month, by) => {
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const sum = (account, days) => days.reduce((n, d) => n + (account.days[d] || 0), 0);

export default function MarketingPosted({ isDark }) {
  const [month, setMonth] = useState(''); // '' = the month of the running week
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(null); // week number, 'all', or null = the running week
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => api.get('/ai-agents/social/posted', { params: month ? { month } : {} })
    .then((r) => { setData(r.data); setFailed(false); }).catch(() => setFailed(true)), [month]);
  useEffect(() => { load(); }, [load]);
  useAutoRefresh(load, { interval: 60000, enabled: !draft });

  const card = isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white border-gray-200';
  const solidBg = isDark ? 'bg-[#18181b]' : 'bg-white';
  const text = isDark ? 'text-[#fafafa]' : 'text-gray-900';
  const muted = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';
  const line = isDark ? 'border-[#27272a]' : 'border-gray-200';

  if (!data) {
    return (
      <div className={`${card} border rounded-2xl p-12 text-center space-y-3`} data-testid="marketing-posted">
        <p className={muted}>{failed ? "Couldn't load the posts." : 'Loading posts…'}</p>
        {failed && <Button variant="outline" size="sm" onClick={load}>Retry</Button>}
      </div>
    );
  }

  const running = data.weeks.findIndex((w) => w.includes(data.today));
  const week = picked ?? (running >= 0 ? running : 0);
  const shown = week === 'all' ? data.weeks.map((days, n) => ({ days, n })) : [{ days: data.weeks[week], n: week }];
  const allDays = data.weeks.flat();
  const groups = data.groups.map((g, i) => ({ ...g, color: COLORS[i % COLORS.length] }));
  const go = (next) => { setMonth(next); setPicked(null); setDraft(null); };

  const saveTargets = async () => {
    setSaving(true);
    try {
      await api.put('/ai-agents/social/targets', { targets: Object.entries(draft).map(([account_id, posts]) => ({ account_id, posts: Math.min(999, Math.max(0, Math.round(Number(posts) || 0))) })) });
      await load();
      setDraft(null);
      toast.success('Targets saved');
    } catch (e) {
      toast.error('Could not save the targets');
    } finally {
      setSaving(false);
    }
  };

  const cell = `text-center p-2 text-sm border ${line} ${text} whitespace-nowrap`;
  const head = `text-center p-2 text-[10px] font-semibold uppercase tracking-wide border ${line} ${muted} whitespace-nowrap`;
  // Day and date stay in view while the accounts scroll sideways.
  const day = 'sticky left-0 z-10 w-[92px] min-w-[92px]';
  const date = 'sticky left-[92px] z-10 w-[76px] min-w-[76px]';
  const both = 'sticky left-0 z-10';
  const tint = (c) => (isDark ? c.dark : c.light);
  const soft = (n, c) => (n ? <span className={`inline-flex min-w-[26px] justify-center px-2 py-0.5 rounded-full text-xs font-bold ${isDark ? c.pillDark : c.pill}`}>{n}</span> : <span className={muted}>0</span>);
  const strong = (n, c) => <span className={`inline-flex min-w-[30px] justify-center px-2.5 py-0.5 rounded-full text-xs font-bold text-white ${c.solid}`}>{n}</span>;
  const totals = (days, label, testid) => (
    <tr className={`${isDark ? 'bg-[#3a2c10]' : 'bg-amber-100'} font-semibold border-t-2 border-t-amber-500`} data-testid={testid}>
      <td className={`${cell} ${both} ${isDark ? 'bg-[#3a2c10] text-amber-400' : 'bg-amber-100 text-amber-700'}`} colSpan={2}>{label}</td>
      {groups.map((g) => <React.Fragment key={g.id}>
        {g.accounts.map((a) => <td key={`${a.kind}-${a.id}`} className={cell}>{sum(a, days)}</td>)}
        <td className={cell}>{strong(g.accounts.reduce((n, a) => n + sum(a, days), 0), g.color)}</td>
      </React.Fragment>)}
      <td className={`${cell} font-bold`}>{groups.reduce((n, g) => n + g.accounts.reduce((m, a) => m + sum(a, days), 0), 0)}</td>
    </tr>
  );

  return (
    <div className={`${card} border rounded-2xl p-4 space-y-4`} data-testid="marketing-posted">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Previous month" onClick={() => go(moveMonth(data.month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
          <div className="text-center min-w-[180px]">
            <p className={`text-lg font-bold ${text}`}>{at(`${data.month}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</p>
            <p className={`text-[11px] ${week === running ? 'font-medium text-emerald-500' : muted}`}>
              {week === 'all' ? 'All weeks' : `Week ${week + 1}: ${short(data.weeks[week][0])} – ${short(data.weeks[week][6])}`}{week === running && ', this week'}</p>
          </div>
          <Button variant="ghost" size="icon" aria-label="Next month" onClick={() => go(moveMonth(data.month, 1))}><ChevronRight className="h-4 w-4" /></Button>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Week">
          {[...data.weeks.map((_, n) => n), 'all'].map((n) => (
            <button key={n} type="button" aria-pressed={week === n} onClick={() => { setPicked(n); setDraft(null); }} data-testid={`marketing-week-${n === 'all' ? n : n + 1}`}
              className={`h-8 px-3 rounded-md text-xs font-medium border ${week === n ? 'bg-[#6366f1] border-[#6366f1] text-white' : `${line} ${text}`}`}>{n === 'all' ? 'Full month' : `Week ${n + 1}`}</button>
          ))}
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => go('')}>Today</Button>
        </div>
      </div>
      {failed && <p role="alert" className="text-sm text-red-500">Could not refresh. These numbers may be old.</p>}
      {groups.length === 0 ? (
        <p className={`text-sm text-center py-10 ${muted}`}>No accounts connected yet. Connect them in Operations, Projects, Social Media Agent.</p>
      ) : (
        <div className={`overflow-x-auto rounded-lg border ${line}`}>
          <table className="border-collapse w-full">
            <thead>
              <tr>
                <th className={`${head} ${day} ${solidBg}`} rowSpan={2}>Day</th>
                <th className={`${head} ${date} ${solidBg}`} rowSpan={2}>Date</th>
                {groups.map((g) => <th key={g.id} colSpan={g.accounts.length + 1} className={`text-center p-2 text-[11px] font-bold uppercase tracking-wider text-white border ${line} ${g.color.solid} whitespace-nowrap`}>{g.name}</th>)}
                <th className={head} rowSpan={2}>All posts</th>
              </tr>
              <tr>
                {groups.map((g) => <React.Fragment key={g.id}>
                  {g.accounts.map((a) => {
                    const { label, icon: Icon } = PLATFORM[a.kind];
                    return (
                      <th key={`${a.kind}-${a.id}`} className={`${head} border-b-2 ${g.color.line} ${tint(g.color)}`}>
                        <span className="inline-flex items-center gap-1"><Icon className="h-3 w-3" aria-hidden="true" />{label}</span>
                        <span className="block max-w-[120px] mx-auto truncate text-[10px] font-normal normal-case tracking-normal" title={a.name}>{a.name}{!a.connected && ' (off)'}</span>
                      </th>
                    );
                  })}
                  <th className={`${head} border-b-2 ${g.color.line} ${tint(g.color)}`}>Total Posted</th>
                </React.Fragment>)}
              </tr>
            </thead>
            <tbody>
              {shown.map(({ days, n }) => (
                <React.Fragment key={n}>
                  {week === 'all' && <tr><td colSpan={2} className={`${cell} ${both} font-semibold text-xs ${isDark ? 'bg-[#27272a]' : 'bg-gray-100'}`}>Week {n + 1}</td>
                    <td colSpan={groups.reduce((c, g) => c + g.accounts.length + 1, 1)} className={`border ${line} ${isDark ? 'bg-[#27272a]' : 'bg-gray-100'}`} /></tr>}
                  {days.map((d, i) => {
                    const today = d === data.today;
                    const bg = today ? (isDark ? 'bg-[#1f2037]' : 'bg-indigo-50') : i % 2 ? (isDark ? 'bg-[#1e1e21]' : 'bg-gray-50') : solidBg;
                    return (
                      <tr key={d} className={bg} data-testid={`marketing-row-${d}`}>
                        <td className={`${cell} ${day} ${bg} font-semibold ${today ? 'border-l-4 border-l-indigo-500' : ''}`}>{at(d).toLocaleDateString('en-GB', { weekday: 'long' })}</td>
                        <td className={`${cell} ${date} ${bg}`}>{short(d)}</td>
                        {groups.map((g) => <React.Fragment key={g.id}>
                          {g.accounts.map((a) => <td key={`${a.kind}-${a.id}`} className={cell}>{soft(a.days[d] || 0, g.color)}</td>)}
                          <td className={cell}>{strong(g.accounts.reduce((c, a) => c + (a.days[d] || 0), 0), g.color)}</td>
                        </React.Fragment>)}
                        <td className={`${cell} font-bold`}>{groups.reduce((c, g) => c + g.accounts.reduce((m, a) => m + (a.days[d] || 0), 0), 0)}</td>
                      </tr>
                    );
                  })}
                  {totals(days, week === 'all' ? `WEEK ${n + 1} TOTAL` : 'WEEK SUMMARY', `marketing-week-total-${n + 1}`)}
                </React.Fragment>
              ))}
              {week === 'all' ? totals(allDays, 'MONTH TOTAL', 'marketing-month-total') : (
                <tr className={`border-t border-dashed ${line}`} data-testid="marketing-target">
                  <td className={`${cell} ${both} ${solidBg} ${muted}`} colSpan={2}>
                    <span className="inline-flex items-center gap-1.5">WEEKLY TARGET
                      {data.can_manage && !draft && <button type="button" aria-label="Edit targets" onClick={() => setDraft(Object.fromEntries(groups.flatMap((g) => g.accounts.map((a) => [a.id, data.targets[a.id] ?? 0]))))}><Pencil className="h-3 w-3" /></button>}
                      {draft && <><button type="button" aria-label="Save targets" disabled={saving} onClick={saveTargets} className="text-emerald-500"><Save className="h-3.5 w-3.5" /></button>
                        <button type="button" aria-label="Cancel" onClick={() => setDraft(null)}><X className="h-3.5 w-3.5" /></button></>}
                    </span>
                  </td>
                  {groups.map((g) => <React.Fragment key={g.id}>
                    {g.accounts.map((a) => <td key={`${a.kind}-${a.id}`} className={`${cell} ${tint(g.color)}`}>{draft
                      ? <Input type="number" min={0} max={999} aria-label={`Weekly target, ${PLATFORM[a.kind].label} ${a.name}`} value={draft[a.id]} onChange={(e) => setDraft({ ...draft, [a.id]: e.target.value })} className="h-7 w-16 mx-auto text-xs text-center" />
                      : data.targets[a.id] ?? 0}</td>)}
                    <td className={`${cell} ${tint(g.color)}`}>{g.accounts.reduce((c, a) => c + Number((draft || data.targets)[a.id] || 0), 0)}</td>
                  </React.Fragment>)}
                  <td className={cell}>{groups.reduce((c, g) => c + g.accounts.reduce((m, a) => m + Number((draft || data.targets)[a.id] || 0), 0), 0)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className={`text-xs ${muted}`}>Counts posts that went out through the Social Media Agent, by India time. Updates by itself.</p>
    </div>
  );
}
