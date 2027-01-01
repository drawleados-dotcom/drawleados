import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, Lock } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import useAutoRefresh from '../../hooks/useAutoRefresh';
import FinanceUnlockDialog from './FinanceUnlockDialog';

const API = process.env.REACT_APP_BACKEND_URL;
const MASK = '₹ ****';
const fmtMoney = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const at = (iso) => new Date(`${iso}T00:00:00`);
const short = (iso) => at(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const round2 = (n) => Math.round(n * 100) / 100;
const achievedIn = (m) => round2(m.weeks.reduce((n, w) => n + (w.achieved || 0), 0));
const filled = (v) => v !== undefined && v !== null && v !== '';

// Dashboard > Finance > Target: one card per month, its Friday–Thursday weeks
// inside. Targets are typed in and locked; a locked week's figure is the
// revenue target shown under Week Summary on the weekly table. Achieved comes
// from that table's Income, so nothing is typed in for it here.
export default function RevenueTargets({ isDark, isSuperAdmin }) {
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const headers = { Authorization: `Bearer ${localStorage.getItem('session_token')}` };

  const [year, setYear] = useState(now.getFullYear());
  const [months, setMonths] = useState(null);
  const [failed, setFailed] = useState(false);
  const [openMonth, setOpenMonth] = useState(null);
  const [showAmounts, setShowAmounts] = useState(false);
  const [drafts, setDrafts] = useState({}); // month -> { income, weeks: { start: value } }
  const [unlockToken, setUnlockToken] = useState(null);
  const [unlockFor, setUnlockFor] = useState(null); // the month asking for the password
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/dashboard/revenue-targets`, { headers, params: { year } });
      setMonths(res.data.months);
      setFailed(false);
    } catch (e) {
      setFailed(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year]);
  useEffect(() => { load(); }, [load]);
  useAutoRefresh(load); // typed values live in drafts, so a refresh can't lose them

  const changeYear = (by) => { setMonths(null); setOpenMonth(null); setDrafts({}); setUnlockToken(null); setYear((y) => y + by); };
  const dropDraft = (month) => setDrafts(({ [month]: _, ...rest }) => rest);

  const save = async (m, draft) => {
    setSaving(true);
    try {
      await axios.put(`${API}/api/dashboard/revenue-targets/${m.month}`, {
        unlock_token: unlockToken,
        income: Number(draft.income),
        weeks: Object.fromEntries(m.weeks.map((w) => [w.start, Number(draft.weeks[w.start])])),
      }, { headers });
      dropDraft(m.month);
      setUnlockToken(null);
      toast.success('Targets locked');
      await load();
    } catch (err) {
      const detail = err.response?.data?.detail;
      toast.error(typeof detail === 'string' ? detail : 'Could not save the targets');
      if (err.response?.status === 403 && m.locked) setUnlockFor(m); // unlock ran out: what was typed stays
    } finally {
      setSaving(false);
    }
  };

  const onUnlocked = (token) => {
    const m = unlockFor;
    setUnlockToken(token);
    setDrafts((d) => (d[m.month] ? d : {
      ...d,
      [m.month]: { income: m.income, weeks: Object.fromEntries(m.weeks.map((w) => [w.start, w.target])) },
    }));
  };

  const card = isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white border-gray-200';
  const inner = isDark ? 'bg-[#27272a]/50 border-[#3f3f46]' : 'bg-gray-50 border-gray-200';
  const input = isDark ? 'bg-[#18181b] border-[#3f3f46] text-[#fafafa]' : 'bg-white border-gray-300 text-gray-900';
  const text = isDark ? 'text-[#fafafa]' : 'text-gray-900';
  const muted = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';
  const money = (n) => (showAmounts ? fmtMoney(n) : MASK);

  // Target / Achieved / Balance with a progress bar; target null = not set yet.
  const stats = (target, achieved, { big = false, testid } = {}) => {
    const has = filled(target);
    const balance = has ? round2(target - achieved) : null;
    const percent = has && target > 0 ? Math.round((achieved / target) * 100) : null;
    const size = big ? 'text-xl sm:text-2xl' : 'text-sm sm:text-base';
    const label = `text-[10px] font-semibold uppercase tracking-wide ${muted}`;
    const good = isDark ? 'text-emerald-400' : 'text-emerald-600';
    const due = isDark ? 'text-amber-400' : 'text-amber-600';
    return (
      <div className="w-full space-y-2" data-testid={testid}>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <p className={label}>Target</p>
            <p className={`${size} font-bold ${has ? text : muted}`}>{has ? money(target) : 'Not set'}</p>
          </div>
          <div>
            <p className={label}>Achieved{percent !== null && ` · ${percent}%`}</p>
            <p className={`${size} font-bold ${good}`}>{money(achieved)}</p>
          </div>
          <div>
            <p className={label}>{balance < 0 ? 'Extra' : 'Balance'}</p>
            <p className={`${size} font-bold ${!has ? muted : balance > 0 ? due : good}`}>{has ? money(Math.abs(balance)) : '—'}</p>
          </div>
        </div>
        <div className={`h-1.5 rounded-full overflow-hidden ${isDark ? 'bg-[#3f3f46]' : 'bg-gray-200'}`}>
          <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, Math.max(0, percent || 0))}%` }} />
        </div>
      </div>
    );
  };

  const yearCard = () => {
    const set = months.filter((m) => m.locked);
    const target = set.length ? round2(set.reduce((n, m) => n + m.income, 0)) : null;
    const achieved = round2(months.reduce((n, m) => n + achievedIn(m), 0));
    return (
      <section className={`${card} border rounded-2xl p-5 space-y-3`}>
        <p className={`text-base font-bold ${text}`}>
          Total {year}
          {set.length < 12 && <span className={`ml-2 text-xs font-normal ${muted}`}>Targets set for {set.length} of 12 months</span>}
        </p>
        {stats(target, achieved, { big: true, testid: 'target-year' })}
      </section>
    );
  };

  const monthCard = (m) => {
    const open = openMonth === m.month;
    const editing = isSuperAdmin && (!m.locked || !!drafts[m.month]);
    const draft = drafts[m.month] || { income: '', weeks: {} };
    const change = (patch) => setDrafts((d) => {
      const cur = d[m.month] || { income: '', weeks: {} };
      return { ...d, [m.month]: { income: patch.income ?? cur.income, weeks: { ...cur.weeks, ...patch.weeks } } };
    });
    const income = editing ? draft.income : m.income;
    const weekValue = (w) => (editing ? draft.weeks[w.start] : w.target);
    const total = m.weeks.reduce((n, w) => n + (Number(weekValue(w)) || 0), 0);
    const gap = Math.round((Number(income || 0) - total) * 100) / 100;
    const complete = filled(income) && m.weeks.every((w) => filled(weekValue(w)));
    const shown = editing ? fmtMoney : money; // what is being typed is on screen anyway

    return (
      <section key={m.month} className={`${card} border rounded-2xl ${m.month === thisMonth ? 'border-l-4 border-l-indigo-500' : ''}`} data-testid={`target-month-${m.month}`}>
        <button type="button" aria-expanded={open} onClick={() => setOpenMonth(open ? null : m.month)} className="w-full flex items-center gap-x-4 gap-y-3 flex-wrap md:flex-nowrap px-5 py-4 text-left" data-testid={`target-toggle-${m.month}`}>
          <div className="flex-1 min-w-0">
            <p className={`text-base font-bold ${text}`}>{at(`${m.month}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</p>
            <p className={`text-xs ${muted}`}>{m.weeks.length} weeks{m.month === thisMonth && ' · This month'}</p>
          </div>
          <div className="order-last md:order-none w-full md:w-[55%]">{stats(m.locked ? m.income : null, achievedIn(m), { testid: `target-stats-${m.month}` })}</div>
          <span className="w-4 shrink-0">{m.locked && <Lock className="h-4 w-4 text-emerald-500" aria-label="Locked" />}</span>
          <ChevronDown className={`h-5 w-5 shrink-0 transition-transform ${muted} ${open ? 'rotate-180' : ''}`} />
        </button>

        {open && (
          <form className={`px-5 pb-5 pt-4 space-y-4 border-t ${isDark ? 'border-[#27272a]' : 'border-gray-200'}`} onSubmit={(e) => { e.preventDefault(); save(m, draft); }}>
            {editing && (
              <label className="block max-w-xs space-y-1">
                <span className={`block text-xs font-medium ${muted}`}>Month revenue target (₹)</span>
                <Input type="number" min="0" step="0.01" value={draft.income} onChange={(e) => change({ income: e.target.value })} className={input} data-testid="target-month-input" />
              </label>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
              {m.weeks.map((w, i) => (
                <div key={w.start} className={`border rounded-xl p-3 space-y-2 ${inner}`}>
                  <div>
                    <p className={`text-sm font-semibold ${text}`}>Week {i + 1}</p>
                    <p className={`text-xs ${muted}`}>{short(w.start)} – {short(w.end)}</p>
                  </div>
                  {editing ? (
                    <Input type="number" min="0" step="0.01" placeholder="₹" aria-label={`Week ${i + 1} revenue target`} value={draft.weeks[w.start] ?? ''} onChange={(e) => change({ weeks: { [w.start]: e.target.value } })} className={input} data-testid={`target-week-${w.start}`} />
                  ) : (
                    <dl className="text-sm space-y-1">
                      {[
                        ['Target', filled(w.target) ? money(w.target) : '—', text],
                        ['Achieved', money(w.achieved), isDark ? 'text-emerald-400' : 'text-emerald-600'],
                        [w.target - w.achieved < 0 ? 'Extra' : 'Balance', filled(w.target) ? money(Math.abs(round2(w.target - w.achieved))) : '—',
                          w.target - w.achieved > 0 ? (isDark ? 'text-amber-400' : 'text-amber-600') : (isDark ? 'text-emerald-400' : 'text-emerald-600')],
                      ].map(([name, value, color]) => (
                        <div key={name} className="flex justify-between gap-2">
                          <dt className={muted}>{name}</dt>
                          <dd className={`font-semibold ${color}`}>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <p className={`text-xs ${muted}`} data-testid="target-sum">
                {(editing ? filled(income) || total > 0 : m.locked) && (
                  <>
                    Weeks total {shown(total)}
                    {gap !== 0 && filled(income) && (
                      <span className="text-amber-600 font-medium"> · {shown(Math.abs(gap))} {gap > 0 ? 'less' : 'more'} than the month target</span>
                    )}
                  </>
                )}
              </p>
              {isSuperAdmin && (editing ? (
                <div className="flex gap-2">
                  {m.locked && <Button type="button" variant="outline" size="sm" onClick={() => { dropDraft(m.month); setUnlockToken(null); }}>Cancel</Button>}
                  <Button type="submit" size="sm" className="gap-1.5" disabled={!complete || saving} title={complete ? undefined : 'Fill in the month and every week first'} data-testid="target-lock">
                    <Lock className="h-3.5 w-3.5" />{saving ? 'Saving…' : 'Lock targets'}
                  </Button>
                </div>
              ) : (
                <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={() => setUnlockFor(m)} data-testid="target-unlock">
                  <Lock className="h-3.5 w-3.5" />Unlock to edit
                </Button>
              ))}
            </div>
          </form>
        )}
      </section>
    );
  };

  return (
    <div className="space-y-3" data-testid="revenue-targets">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon" aria-label="Previous year" onClick={() => changeYear(-1)}><ChevronLeft className="h-4 w-4" /></Button>
          <p className={`text-lg font-bold min-w-[64px] text-center ${text}`}>{year}</p>
          <Button variant="ghost" size="icon" aria-label="Next year" onClick={() => changeYear(1)}><ChevronRight className="h-4 w-4" /></Button>
        </div>
        <Button variant="outline" size="sm" className="h-8 text-xs gap-1.5" aria-pressed={showAmounts} onClick={() => setShowAmounts((v) => !v)} data-testid="target-mask">
          {showAmounts ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {showAmounts ? 'Hide amounts' : 'Show amounts'}
        </Button>
      </div>

      {months ? <>{yearCard()}{months.map(monthCard)}</> : (
        <div className={`${card} border rounded-2xl p-12 text-center space-y-3`}>
          <p className={muted}>{failed ? "Couldn't load the targets." : 'Loading targets…'}</p>
          {failed && <Button variant="outline" size="sm" onClick={load}>Retry</Button>}
        </div>
      )}

      <FinanceUnlockDialog isDark={isDark} open={!!unlockFor} onClose={() => setUnlockFor(null)} onUnlocked={onUnlocked} />
    </div>
  );
}
