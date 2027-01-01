import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Lock, LockOpen, Pencil, RotateCcw, Save, X } from 'lucide-react';

const API = process.env.REACT_APP_BACKEND_URL;

const WEEKDAYS = [
  { value: 0, label: 'Monday' },
  { value: 1, label: 'Tuesday' },
  { value: 2, label: 'Wednesday' },
  { value: 3, label: 'Thursday' },
  { value: 4, label: 'Friday' },
  { value: 5, label: 'Saturday' },
  { value: 6, label: 'Sunday' },
];

const MASK = '₹ ****';

// Local calendar date — toISOString() would give the UTC day, which is
// yesterday for local midnight in India.
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => isoDate(new Date());
const fmtMoney = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const fmtShortDate = (iso) => {
  try {
    return new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  } catch { return iso; }
};

export default function WeeklyChallengeTracker({ isDark, isSuperAdmin }) {
  const token = localStorage.getItem('session_token');
  const headers = { Authorization: `Bearer ${token}` };

  const [refDate, setRefDate] = useState(todayIso());
  const [weekStartDay, setWeekStartDay] = useState(() => {
    const saved = localStorage.getItem('dashboard_week_start_day');
    return saved !== null ? Number(saved) : 1; // Tuesday default
  });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const [targets, setTargets] = useState(null);
  const [editingTargets, setEditingTargets] = useState(false);
  const [targetDraft, setTargetDraft] = useState(null);
  const [savingTargets, setSavingTargets] = useState(false);

  // Amounts start hidden on every visit; the eye button reveals them.
  const [showAmounts, setShowAmounts] = useState(false);
  const money = (n) => (showAmounts ? fmtMoney(n) : MASK);

  // Manual In/Out editing — open only while we hold an unlock token, which the
  // server issues against the Super Admin's own login password.
  const [unlockToken, setUnlockToken] = useState(null);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [dayDraft, setDayDraft] = useState(null); // { date, income, expense } | null
  const [savingDay, setSavingDay] = useState(false);

  const lock = useCallback(() => {
    setUnlockToken(null);
    setDayDraft(null);
    setEditingTargets(false);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/dashboard/weekly`, {
        headers,
        params: { date_str: refDate, week_start_day: weekStartDay },
      });
      setData(res.data);
    } catch (e) {
      toast.error('Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refDate, weekStartDay]);

  const loadTargets = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/dashboard/targets`, { headers });
      setTargets(res.data);
    } catch (e) { /* silent — targets are optional */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadTargets(); }, [loadTargets]);

  useEffect(() => {
    localStorage.setItem('dashboard_week_start_day', String(weekStartDay));
  }, [weekStartDay]);

  // A half-typed row shouldn't follow the user to another week.
  useEffect(() => { setDayDraft(null); }, [refDate, weekStartDay]);

  const closeUnlock = () => { setUnlockOpen(false); setPassword(''); };

  const submitUnlock = async (e) => {
    e.preventDefault();
    setUnlocking(true);
    try {
      const res = await axios.post(`${API}/api/dashboard/finance/unlock`, { password }, { headers });
      setUnlockToken(res.data.unlock_token);
      closeUnlock();
      toast.success(`Unlocked for ${Math.round(res.data.expires_in / 60)} minutes`);
    } catch (err) {
      setPassword('');
      toast.error(err.response?.data?.detail || 'Could not unlock');
    } finally {
      setUnlocking(false);
    }
  };

  const lockNow = () => {
    lock();
    axios.post(`${API}/api/dashboard/finance/lock`, {}, { headers }).catch(() => { /* expires by itself */ });
  };

  const startEditDay = (day) => setDayDraft({
    date: day.date,
    income: day.finance.income_manual ?? '',
    expense: day.finance.expense_manual ?? '',
  });

  const saveDay = async (date, income, expense) => {
    // Blank = no manual value, so that side goes back to the Cashbook figure.
    const toValue = (v) => (v === '' || v === null ? null : Number(v));
    setSavingDay(true);
    try {
      await axios.put(`${API}/api/dashboard/finance/${date}`, {
        unlock_token: unlockToken, income: toValue(income), expense: toValue(expense),
      }, { headers });
      setDayDraft(null);
      toast.success('Saved');
      await load();
    } catch (err) {
      const detail = err.response?.data?.detail;
      toast.error(typeof detail === 'string' ? detail : 'Enter a valid amount');
      if (err.response?.status === 403) lock();
    } finally {
      setSavingDay(false);
    }
  };

  const shiftWeek = (deltaDays) => {
    const d = new Date(`${refDate}T00:00:00`);
    d.setDate(d.getDate() + deltaDays);
    setRefDate(isoDate(d));
  };

  const startEditTargets = () => {
    setTargetDraft(targets ? JSON.parse(JSON.stringify(targets)) : null);
    setEditingTargets(true);
  };
  const saveTargets = async () => {
    setSavingTargets(true);
    try {
      const res = await axios.put(`${API}/api/dashboard/targets`, targetDraft, { headers });
      setTargets(res.data);
      setEditingTargets(false);
      toast.success('Targets saved');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to save targets');
    } finally {
      setSavingTargets(false);
    }
  };

  const bgCard = isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white border-gray-200';
  const bgSecondary = isDark ? 'bg-[#27272a]' : 'bg-gray-100';
  const textPrimary = isDark ? 'text-[#fafafa]' : 'text-gray-900';
  const textSecondary = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';
  const borderColor = isDark ? 'border-[#27272a]' : 'border-gray-200';
  const incomeText = isDark ? 'text-emerald-400' : 'text-emerald-600';
  const expenseText = isDark ? 'text-red-400' : 'text-red-600';

  const SECTION = {
    finance: { solid: 'bg-emerald-500', tint: isDark ? 'bg-emerald-500/10' : 'bg-emerald-50', border: 'border-b-emerald-500' },
  };

  const thCls = `text-center p-2 text-[10px] font-semibold uppercase tracking-wide ${textSecondary} border ${borderColor} whitespace-nowrap`;
  const thGroupCls = (section) => `text-center p-2 text-[11px] font-bold uppercase tracking-wider text-white border ${borderColor} ${SECTION[section].solid} whitespace-nowrap`;
  const thSubCls = (section) => `text-center p-2 text-[10px] font-semibold uppercase tracking-wide ${textSecondary} border ${borderColor} border-b-2 ${SECTION[section].border} ${SECTION[section].tint} whitespace-nowrap`;
  const tdCls = `text-center p-2 text-sm ${textPrimary} border ${borderColor} whitespace-nowrap`;

  const manualTag = (
    <span
      className={`ml-1.5 rounded px-1 py-0.5 text-[9px] font-semibold uppercase align-middle ${isDark ? 'bg-amber-500/20 text-amber-400' : 'bg-amber-100 text-amber-700'}`}
      title="Typed in by hand, in place of the Cashbook figure"
    >
      Manual
    </span>
  );
  const dayInput = (side, autoValue, label) => (
    <Input
      type="number"
      min="0"
      step="0.01"
      value={dayDraft[side]}
      placeholder={`Cashbook: ${money(autoValue)}`}
      onChange={(e) => setDayDraft((p) => ({ ...p, [side]: e.target.value }))}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !savingDay) saveDay(dayDraft.date, dayDraft.income, dayDraft.expense);
        if (e.key === 'Escape') setDayDraft(null);
      }}
      aria-label={label}
      className="h-8 text-xs text-center min-w-[130px]"
      data-testid={`weekly-tracker-${side}-input`}
    />
  );

  if (loading && !data) {
    return (
      <div className={`${bgCard} border rounded-2xl p-12 text-center`} data-testid="weekly-challenge-tracker">
        <p className={textSecondary}>Loading weekly dashboard…</p>
      </div>
    );
  }
  // Never vanish silently when the weekly data fails to load — keep the card
  // on the Dashboard with a way to retry.
  if (!data) {
    return (
      <div className={`${bgCard} border rounded-2xl p-8 text-center space-y-3`} data-testid="weekly-challenge-tracker">
        <p className={textSecondary}>Couldn't load the weekly tracker.</p>
        <Button variant="outline" size="sm" onClick={() => { setLoading(true); load(); }} data-testid="weekly-tracker-retry">Retry</Button>
      </div>
    );
  }

  const days = data.days || [];
  const summary = data.week_summary || {};
  const t = targets || {};
  const canEdit = isSuperAdmin && !!unlockToken;
  // Day and Date stay narrow; the three amount columns share the rest equally.
  const amountWidth = canEdit ? 'w-[23%]' : 'w-[26%]';

  return (
    <div className={`${bgCard} border rounded-2xl p-4 space-y-4`} data-testid="weekly-challenge-tracker">
      {/* Header controls */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => shiftWeek(-7)} data-testid="weekly-tracker-prev">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <div className="text-center min-w-[200px]">
            <p className={`text-lg font-bold ${textPrimary}`}>
              {fmtShortDate(data.start_date)} – {fmtShortDate(data.end_date)}
            </p>
            {days.some((d) => d.is_today) && (
              <span className="text-[11px] font-medium text-emerald-500">This Week</span>
            )}
          </div>
          <Button variant="ghost" size="icon" onClick={() => shiftWeek(7)} data-testid="weekly-tracker-next">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs gap-1.5"
            onClick={() => setShowAmounts((v) => !v)}
            aria-pressed={showAmounts}
            data-testid="weekly-tracker-mask"
          >
            {showAmounts ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {showAmounts ? 'Hide amounts' : 'Show amounts'}
          </Button>
          {isSuperAdmin && (
            <Button
              variant="outline"
              size="sm"
              className={`h-8 text-xs gap-1.5 ${canEdit ? 'border-amber-500 text-amber-600' : ''}`}
              onClick={() => (canEdit ? lockNow() : setUnlockOpen(true))}
              data-testid="weekly-tracker-lock"
            >
              {canEdit ? <LockOpen className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
              {canEdit ? 'Lock' : 'Unlock to edit'}
            </Button>
          )}
          <Input
            type="date"
            value={refDate}
            onChange={(e) => setRefDate(e.target.value)}
            className={`h-8 text-xs w-[150px] ${bgSecondary} border ${borderColor} ${textPrimary}`}
            data-testid="weekly-tracker-date-picker"
          />
          <select
            value={weekStartDay}
            onChange={(e) => setWeekStartDay(Number(e.target.value))}
            className={`h-8 text-xs rounded-md border ${borderColor} ${bgSecondary} ${textPrimary} px-2`}
            data-testid="weekly-tracker-week-start"
          >
            {WEEKDAYS.map((w) => (
              <option key={w.value} value={w.value}>Week starts {w.label}</option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            onClick={() => setRefDate(todayIso())}
            data-testid="weekly-tracker-today"
          >
            Today
          </Button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-inherit">
        <table className="border-collapse w-full">
          <thead>
            <tr>
              <th className={`${thCls} w-[12%]`} rowSpan={2}>Day</th>
              <th className={`${thCls} w-[10%]`} rowSpan={2}>Date</th>
              <th className={thGroupCls('finance')} colSpan={3}>Finance</th>
              {canEdit && <th className={`${thCls} w-[9%]`} rowSpan={2}>Edit</th>}
            </tr>
            <tr>
              <th className={`${thSubCls('finance')} ${amountWidth}`}>Income</th>
              <th className={`${thSubCls('finance')} ${amountWidth}`}>Expense</th>
              <th className={`${thSubCls('finance')} ${amountWidth}`}>Cash in Bank</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day, idx) => {
              const zebra = idx % 2 === 1 ? (isDark ? 'bg-white/[0.03]' : 'bg-gray-50') : '';
              const rowCls = day.is_today
                ? `${isDark ? 'bg-indigo-500/10' : 'bg-indigo-50'}`
                : `${zebra} ${isDark ? 'hover:bg-white/5' : 'hover:bg-gray-100/70'} transition-colors`;
              const editing = canEdit && dayDraft?.date === day.date;
              const hasManual = day.finance.income_manual != null || day.finance.expense_manual != null;
              const dayCellCls = `${tdCls} font-semibold ${day.is_today ? 'border-l-4 border-l-indigo-500' : ''}`;
              return (
                <tr key={day.date} className={rowCls} data-testid={`weekly-tracker-row-${day.date}`}>
                  <td className={dayCellCls}>
                    {day.day_name}
                    {day.is_today && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-indigo-500 align-middle" />}
                  </td>
                  <td className={tdCls}>{fmtShortDate(day.date)}</td>
                  <td className={`${tdCls} font-semibold ${incomeText}`}>
                    {editing ? dayInput('income', day.finance.income_auto, `Income for ${day.day_name}`) : (
                      <>{money(day.finance.income)}{day.finance.income_manual != null && manualTag}</>
                    )}
                  </td>
                  <td className={`${tdCls} font-semibold ${expenseText}`}>
                    {editing ? dayInput('expense', day.finance.expense_auto, `Expense for ${day.day_name}`) : (
                      <>{money(day.finance.expense)}{day.finance.expense_manual != null && manualTag}</>
                    )}
                  </td>
                  <td className={`${tdCls} font-semibold`}>{money(day.finance.cash_in_bank)}</td>
                  {canEdit && (
                    <td className={tdCls}>
                      <div className="flex items-center justify-center gap-2">
                        {editing ? (
                          <>
                            <button type="button" disabled={savingDay} onClick={() => saveDay(day.date, dayDraft.income, dayDraft.expense)} className="p-1 text-emerald-500 hover:opacity-70" title="Save" aria-label="Save" data-testid="weekly-tracker-save-day">
                              <Save className="h-4 w-4" />
                            </button>
                            <button type="button" onClick={() => setDayDraft(null)} className="p-1 hover:opacity-70" title="Cancel" aria-label="Cancel">
                              <X className="h-4 w-4" />
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" onClick={() => startEditDay(day)} className="p-1 hover:opacity-70" title="Edit this day" aria-label={`Edit ${day.day_name}`} data-testid={`weekly-tracker-edit-${day.date}`}>
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            {hasManual && (
                              <button type="button" disabled={savingDay} onClick={() => saveDay(day.date, null, null)} className="p-1 hover:opacity-70" title="Go back to the Cashbook figures" aria-label={`Reset ${day.day_name} to Cashbook`} data-testid={`weekly-tracker-reset-${day.date}`}>
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}

            {/* Week summary */}
            <tr className={`${isDark ? 'bg-amber-500/15' : 'bg-amber-100'} font-semibold border-t-2 border-t-amber-500`}>
              <td className={tdCls} colSpan={2}>
                <span className={isDark ? 'text-amber-400' : 'text-amber-700'}>WEEK SUMMARY</span>
              </td>
              <td className={`${tdCls} ${incomeText}`}>{money(summary.finance?.income)}</td>
              <td className={`${tdCls} ${expenseText}`}>{money(summary.finance?.expense)}</td>
              <td className={tdCls}>—</td>
              {canEdit && <td className={tdCls} />}
            </tr>

            {/* Target row (editable) */}
            <tr className={`${textSecondary} border-t border-dashed ${borderColor}`}>
              <td className={tdCls} colSpan={2}>
                <div className="flex items-center justify-center gap-1">
                  TARGET
                  {canEdit && !editingTargets && (
                    <button type="button" onClick={startEditTargets} className="p-0.5 hover:opacity-70" title="Edit targets" data-testid="weekly-tracker-edit-targets">
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                  {editingTargets && (
                    <>
                      <button type="button" onClick={saveTargets} disabled={savingTargets} className="p-0.5 text-emerald-500 hover:opacity-70" title="Save" data-testid="weekly-tracker-save-targets">
                        <Save className="h-3 w-3" />
                      </button>
                      <button type="button" onClick={() => setEditingTargets(false)} className="p-0.5 hover:opacity-70" title="Cancel">
                        <X className="h-3 w-3" />
                      </button>
                    </>
                  )}
                </div>
              </td>
              {editingTargets ? (
                <>
                  <td className={`${tdCls} ${SECTION.finance.tint}`}><Input type="number" value={targetDraft.income ?? 0} onChange={(e) => setTargetDraft((p) => ({ ...p, income: Number(e.target.value) }))} className="h-7 text-xs text-center" /></td>
                  <td className={`${tdCls} ${SECTION.finance.tint}`}><Input type="number" value={targetDraft.expense ?? 0} onChange={(e) => setTargetDraft((p) => ({ ...p, expense: Number(e.target.value) }))} className="h-7 text-xs text-center" /></td>
                  <td className={`${tdCls} ${SECTION.finance.tint}`}>—</td>
                </>
              ) : (
                <>
                  <td className={`${tdCls} ${SECTION.finance.tint}`}>{money(t.income)}</td>
                  <td className={`${tdCls} ${SECTION.finance.tint}`}>{money(t.expense)}</td>
                  <td className={`${tdCls} ${SECTION.finance.tint}`}>—</td>
                </>
              )}
              {canEdit && <td className={tdCls} />}
            </tr>
          </tbody>
        </table>
      </div>

      <Dialog open={unlockOpen} onOpenChange={(o) => !o && closeUnlock()}>
        <DialogContent className={`max-w-sm ${isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white'}`}>
          <DialogHeader>
            <DialogTitle className={textPrimary}>Unlock manual edit</DialogTitle>
            <DialogDescription className={textSecondary}>Enter your Drawlead OS login password.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submitUnlock} className="space-y-4">
            <Input
              type="password"
              autoFocus
              autoComplete="current-password"
              aria-label="Password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={`${bgSecondary} border ${borderColor} ${textPrimary}`}
              data-testid="weekly-tracker-password"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" onClick={closeUnlock}>Cancel</Button>
              <Button type="submit" size="sm" disabled={!password || unlocking} data-testid="weekly-tracker-unlock-submit">
                {unlocking ? 'Checking…' : 'Unlock'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
