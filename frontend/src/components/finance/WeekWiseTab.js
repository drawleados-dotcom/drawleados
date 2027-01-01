import React, { useEffect, useState, useMemo, useCallback } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import {
  ChevronLeft, ChevronRight, TrendingUp, TrendingDown, Wallet,
  Calendar, ArrowUpRight, ArrowDownRight, Pin, Trash2,
} from 'lucide-react';
import useAutoRefresh from '../../hooks/useAutoRefresh';

const API = process.env.REACT_APP_BACKEND_URL;
const INR = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmtDate = (iso) => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  } catch { return '—'; }
};

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']; // index = backend value
const fmtFullDate = (iso) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * WeekWiseTab
 * Week view of cashbook income vs. expense. Week 01 starts Jan 20, 2026. The
 * weekday a week starts on is pinned from a date onwards (earlier weeks keep
 * theirs); the filter previews any other start day without saving it.
 */
export default function WeekWiseTab({ isDark, bgCard, bgSecondary, bgInput, textPrimary, textSecondary, borderColor }) {
  const token = localStorage.getItem('session_token');
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [activeWeek, setActiveWeek] = useState(null); // null means current
  const [startDay, setStartDay] = useState(''); // '' = the pinned default, else a preview
  const [pin, setPin] = useState(null); // { day, from } while the dialog is open
  const [savingPin, setSavingPin] = useState(false);
  const [innerTab, setInnerTab] = useState('income'); // 'income' | 'expense'

  const load = useCallback(async (showSpinner = false) => {
    try {
      if (showSpinner) setLoading(true);
      const params = {};
      if (activeWeek) params.week_number = activeWeek;
      if (startDay !== '') params.week_start_day = startDay;
      const res = await axios.get(`${API}/api/expense/weekly`, { headers, params });
      setData(res.data);
    } catch (e) {
      toast.error('Failed to load weekly data');
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [activeWeek, startDay, headers]);

  useEffect(() => { load(true); }, [load]);
  useAutoRefresh(load);

  const rules = data?.week_rules || [];
  const ruleToday = rules.filter((r) => r.from_date <= todayIso()).pop();

  // Week numbers mean different dates under another start day, so go back to
  // the current week whenever it changes.
  const changeStartDay = (value) => { setStartDay(value); setActiveWeek(null); };

  const openPin = () => setPin({
    day: startDay !== '' ? startDay : String(ruleToday?.week_start_day ?? 1),
    from: todayIso(),
  });

  const updateRules = async (request, message) => {
    setSavingPin(true);
    try {
      await request();
      toast.success(message);
      setPin(null);
      // Changing either of these reloads by itself; otherwise reload here.
      if (startDay === '' && activeWeek === null) await load();
      else changeStartDay('');
    } catch (e) {
      const detail = e.response?.data?.detail;
      toast.error(typeof detail === 'string' ? detail : 'Could not save the default week');
    } finally {
      setSavingPin(false);
    }
  };
  const savePin = (e) => {
    e.preventDefault();
    updateRules(
      () => axios.put(`${API}/api/expense/weekly/start-day`, { week_start_day: Number(pin.day), from_date: pin.from }, { headers }),
      `Weeks start on ${WEEKDAYS[pin.day]} from ${fmtFullDate(pin.from)}`,
    );
  };
  const removePin = (from) => updateRules(
    () => axios.delete(`${API}/api/expense/weekly/start-day/${from}`, { headers }),
    'Default removed',
  );

  const currentWeek = data?.current_week_number || 1;
  const viewedWeek = data?.week_number || 1;

  if (loading && !data) {
    return <div className={`${bgCard} border ${borderColor} rounded-2xl p-12 text-center`}>
      <p className={textSecondary}>Loading week data…</p>
    </div>;
  }

  const income = data?.summary?.income || 0;
  const expense = data?.summary?.expense || 0;
  const net = data?.summary?.net || 0;
  const isPositive = net >= 0;

  return (
    <div className="space-y-4" data-testid="weekwise-tab">
      {/* Total Week Summary — cumulative Week 01 → current week (ABOVE the navigator) */}
      {data?.cumulative && (
        <div data-testid="weekwise-cumulative">
          <div className="flex items-center gap-2 mb-3">
            <div className={`h-px flex-1 bg-gradient-to-r from-transparent via-${isDark ? '[#3f3f46]' : 'gray-300'} to-transparent`} />
            <p className={`text-xs uppercase tracking-widest font-semibold ${textSecondary}`}>
              Total Week Summary (Week {String(data.cumulative.from_week).padStart(2, '0')} → Week {String(data.cumulative.to_week).padStart(2, '0')})
            </p>
            <div className={`h-px flex-1 bg-gradient-to-r from-transparent via-${isDark ? '[#3f3f46]' : 'gray-300'} to-transparent`} />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div
              className={`${bgCard} border ${borderColor} rounded-2xl p-5 relative overflow-hidden`}
              data-testid="weekwise-cum-income"
            >
              <div className="absolute -top-6 -right-6 h-24 w-24 rounded-full bg-gradient-to-br from-emerald-500/20 to-emerald-500/0" />
              <div className="relative">
                <div className="flex items-center justify-between mb-2">
                  <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>Total Income</p>
                  <TrendingUp className="h-4 w-4 text-emerald-500" />
                </div>
                <p className="text-3xl font-bold text-emerald-500">{INR(data.cumulative.income)}</p>
                <p className={`text-[11px] ${textSecondary} mt-1`}>across all {data.cumulative.to_week} weeks</p>
              </div>
            </div>
            <div
              className={`${bgCard} border ${borderColor} rounded-2xl p-5 relative overflow-hidden`}
              data-testid="weekwise-cum-expense"
            >
              <div className="absolute -top-6 -right-6 h-24 w-24 rounded-full bg-gradient-to-br from-rose-500/20 to-rose-500/0" />
              <div className="relative">
                <div className="flex items-center justify-between mb-2">
                  <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>Total Expense</p>
                  <TrendingDown className="h-4 w-4 text-rose-500" />
                </div>
                <p className="text-3xl font-bold text-rose-500">{INR(data.cumulative.expense)}</p>
                <p className={`text-[11px] ${textSecondary} mt-1`}>across all {data.cumulative.to_week} weeks</p>
              </div>
            </div>
            <div
              className={`${bgCard} border ${borderColor} rounded-2xl p-5 relative overflow-hidden`}
              data-testid="weekwise-cum-net"
            >
              <div className={`absolute -top-6 -right-6 h-24 w-24 rounded-full bg-gradient-to-br ${(data.cumulative.net >= 0) ? 'from-blue-500/20' : 'from-amber-500/20'} to-transparent`} />
              <div className="relative">
                <div className="flex items-center justify-between mb-2">
                  <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>
                    Excess Net ({(data.cumulative.net >= 0) ? 'Surplus' : 'Deficit'})
                  </p>
                  <Wallet className={`h-4 w-4 ${(data.cumulative.net >= 0) ? 'text-blue-500' : 'text-amber-500'}`} />
                </div>
                <p className={`text-3xl font-bold ${(data.cumulative.net >= 0) ? 'text-blue-500' : 'text-amber-500'}`}>
                  {(data.cumulative.net >= 0) ? '+' : ''}{INR(data.cumulative.net)}
                </p>
                <p className={`text-[11px] ${textSecondary} mt-1`}>Total Income − Total Expense</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Navigator */}
      <div className={`${bgCard} border ${borderColor} rounded-2xl p-4`}>
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              disabled={viewedWeek <= 1}
              onClick={() => setActiveWeek(viewedWeek - 1)}
              data-testid="weekwise-prev"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="text-center">
              <p className={`text-2xl font-bold ${textPrimary}`}>{data?.label}</p>
              <p className={`text-xs ${textSecondary}`}>
                {fmtDate(data?.start_date)} → {fmtDate(data?.end_date)}, {new Date(data?.end_date).getFullYear()}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              disabled={viewedWeek >= currentWeek}
              onClick={() => setActiveWeek(viewedWeek + 1)}
              data-testid="weekwise-next"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            {data?.is_current && (
              <Badge className="bg-emerald-500/15 text-emerald-500 border-emerald-500/30 ml-2">
                <Calendar className="h-3 w-3 mr-1" /> This Week
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
          {/* Week start filter + pin */}
          <select
            className={`text-sm rounded-lg border ${borderColor} ${bgInput || bgSecondary} ${textPrimary} px-3 py-2`}
            value={startDay}
            onChange={(e) => changeStartDay(e.target.value)}
            aria-label="Week starts on"
            data-testid="weekwise-start-day"
          >
            <option value="">Default{ruleToday ? ` (${WEEKDAYS[ruleToday.week_start_day]})` : ''}</option>
            {WEEKDAYS.map((name, i) => (
              <option key={name} value={String(i)}>{name} – {WEEKDAYS[(i + 6) % 7]}</option>
            ))}
          </select>
          {data?.can_pin && (
            <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={openPin} title="Set the default week start" data-testid="weekwise-pin">
              <Pin className="h-3.5 w-3.5" /> Pin default
            </Button>
          )}
          {/* Week dropdown */}
          <select
            className={`text-sm rounded-lg border ${borderColor} ${bgInput || bgSecondary} ${textPrimary} px-3 py-2`}
            value={viewedWeek}
            onChange={(e) => setActiveWeek(Number(e.target.value))}
            data-testid="weekwise-select"
          >
            {(data?.weeks || []).slice().reverse().map((w) => (
              <option key={w.week_number} value={w.week_number}>
                {w.label} ({fmtDate(w.start_date)} – {fmtDate(w.end_date)})
              </option>
            ))}
          </select>
          </div>
        </div>
      </div>

      <Dialog open={!!pin} onOpenChange={(o) => !o && setPin(null)}>
        <DialogContent className={`max-w-md ${isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white'}`}>
          <DialogHeader>
            <DialogTitle className={textPrimary}>Default week start</DialogTitle>
            <DialogDescription className={textSecondary}>
              Applies from the date you pick, for everyone. Weeks before it stay as they are.
            </DialogDescription>
          </DialogHeader>
          {pin && (
            <form onSubmit={savePin} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <label className={`text-xs font-medium space-y-1 ${textSecondary}`}>
                  <span className="block">Week starts on</span>
                  <select
                    className={`w-full text-sm rounded-lg border ${borderColor} ${bgInput || bgSecondary} ${textPrimary} px-3 py-2`}
                    value={pin.day}
                    onChange={(e) => setPin((p) => ({ ...p, day: e.target.value }))}
                    data-testid="weekwise-pin-day"
                  >
                    {WEEKDAYS.map((name, i) => <option key={name} value={String(i)}>{name}</option>)}
                  </select>
                </label>
                <label className={`text-xs font-medium space-y-1 ${textSecondary}`}>
                  <span className="block">From date</span>
                  <input
                    type="date"
                    required
                    min={rules[0]?.from_date}
                    className={`w-full text-sm rounded-lg border ${borderColor} ${bgInput || bgSecondary} ${textPrimary} px-3 py-2`}
                    value={pin.from}
                    onChange={(e) => setPin((p) => ({ ...p, from: e.target.value }))}
                    data-testid="weekwise-pin-from"
                  />
                </label>
              </div>
              <div className={`rounded-lg border ${borderColor} divide-y ${isDark ? 'divide-[#27272a]' : 'divide-gray-200'}`}>
                {rules.map((r) => (
                  <div key={`${r.from_date}-${r.built_in ? 'base' : 'pin'}`} className={`flex items-center justify-between px-3 py-2 text-sm ${textPrimary}`}>
                    <span>From {fmtFullDate(r.from_date)}: {WEEKDAYS[r.week_start_day]}</span>
                    {!r.built_in && (
                      <button type="button" disabled={savingPin} onClick={() => removePin(r.from_date)} className="p-1 text-rose-500 hover:opacity-70" title="Remove" aria-label={`Remove the default from ${fmtFullDate(r.from_date)}`} data-testid={`weekwise-unpin-${r.from_date}`}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setPin(null)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={!pin.from || savingPin} data-testid="weekwise-pin-save">{savingPin ? 'Saving…' : 'Pin'}</Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Summary cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div
          className={`${bgCard} border ${borderColor} rounded-2xl p-5 relative overflow-hidden`}
          data-testid="weekwise-card-income"
        >
          <div className="absolute -top-6 -right-6 h-24 w-24 rounded-full bg-gradient-to-br from-emerald-500/30 to-emerald-500/0" />
          <div className="relative">
            <div className="flex items-center justify-between mb-2">
              <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>Income</p>
              <TrendingUp className="h-4 w-4 text-emerald-500" />
            </div>
            <p className="text-3xl font-bold text-emerald-500">{INR(income)}</p>
            <p className={`text-[11px] ${textSecondary} mt-1`}>{(data?.income_entries || []).length} entries this week</p>
          </div>
        </div>

        <div
          className={`${bgCard} border ${borderColor} rounded-2xl p-5 relative overflow-hidden`}
          data-testid="weekwise-card-expense"
        >
          <div className="absolute -top-6 -right-6 h-24 w-24 rounded-full bg-gradient-to-br from-rose-500/30 to-rose-500/0" />
          <div className="relative">
            <div className="flex items-center justify-between mb-2">
              <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>Expense</p>
              <TrendingDown className="h-4 w-4 text-rose-500" />
            </div>
            <p className="text-3xl font-bold text-rose-500">{INR(expense)}</p>
            <p className={`text-[11px] ${textSecondary} mt-1`}>{(data?.expense_entries || []).length} entries this week</p>
          </div>
        </div>

        <div
          className={`${bgCard} border ${borderColor} rounded-2xl p-5 relative overflow-hidden`}
          data-testid="weekwise-card-net"
        >
          <div className={`absolute -top-6 -right-6 h-24 w-24 rounded-full bg-gradient-to-br ${isPositive ? 'from-blue-500/30' : 'from-amber-500/30'} to-transparent`} />
          <div className="relative">
            <div className="flex items-center justify-between mb-2">
              <p className={`text-xs uppercase tracking-wide ${textSecondary}`}>Net ({isPositive ? 'Excess' : 'Deficit'})</p>
              <Wallet className={`h-4 w-4 ${isPositive ? 'text-blue-500' : 'text-amber-500'}`} />
            </div>
            <p className={`text-3xl font-bold ${isPositive ? 'text-blue-500' : 'text-amber-500'}`}>
              {isPositive ? '+' : ''}{INR(net)}
            </p>
            <p className={`text-[11px] ${textSecondary} mt-1`}>Income − Expense</p>
          </div>
        </div>
      </div>

      {/* Inner tabs: Income / Expense — counts use the same date guard as the
          table below so badge ↔ row count never disagree. */}
      <div className="flex gap-2">
        {(() => {
          const startStr = (data?.start_date || '').slice(0, 10);
          const endStr   = (data?.end_date   || '').slice(0, 10);
          const within = (raw) => {
            let iso = typeof raw === 'string' ? raw.slice(0, 10) :
                      raw ? new Date(raw).toISOString().slice(0, 10) : '';
            if (!iso) return false;
            if (startStr && iso < startStr) return false;
            if (endStr && iso > endStr) return false;
            return true;
          };
          const iCount = (data?.income_entries || []).filter(r => within(r.date || r.created_at)).length;
          const eCount = (data?.expense_entries || []).filter(r => within(r.date || r.created_at)).length;
          return [
            { id: 'income',  label: 'Income',  icon: ArrowUpRight,   accent: 'text-emerald-500', count: iCount },
            { id: 'expense', label: 'Expense', icon: ArrowDownRight, accent: 'text-rose-500',    count: eCount },
          ].map((t) => {
          const Icon = t.icon;
          const isActive = innerTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setInnerTab(t.id)}
              data-testid={`weekwise-inner-${t.id}`}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl border transition-all ${
                isActive
                  ? `bg-[#6366f1] border-[#6366f1] text-white shadow`
                  : `${bgCard} ${borderColor} ${textSecondary} hover:border-[#6366f1]/40`
              }`}
            >
              <Icon className={`h-4 w-4 ${isActive ? 'text-white' : t.accent}`} />
              {t.label}
              <span className={`ml-1 inline-flex items-center justify-center min-w-[22px] h-[22px] rounded-full text-xs font-semibold px-1.5 ${
                isActive ? 'bg-white/25 text-white' : 'bg-[#6366f1]/15 text-[#6366f1]'
              }`}>
                {t.count}
              </span>
            </button>
          );
        });})()}
      </div>

      {/* Entry list */}
      <div className={`${bgCard} border ${borderColor} rounded-2xl overflow-hidden`}>
        {(() => {
          // Defensive clip: the bottom table MUST only show rows whose date
          // sits inside the selected week. Without this, any stale-cache /
          // legacy-data drift on the backend can leak rows from neighbouring
          // weeks into the table. start_date / end_date come from the same
          // response so the boundaries always match the cards above.
          const startStr = (data?.start_date || '').slice(0, 10);
          const endStr   = (data?.end_date   || '').slice(0, 10); // inclusive
          const inWeek = (row) => {
            const raw = row.date || row.created_at || '';
            // Pull "YYYY-MM-DD" out of strings; for Date objects → toISOString().
            let iso = '';
            if (typeof raw === 'string') {
              iso = raw.slice(0, 10);
            } else if (raw) {
              try { iso = new Date(raw).toISOString().slice(0, 10); } catch { iso = ''; }
            }
            if (!iso) return false;
            if (startStr && iso < startStr) return false;
            if (endStr && iso > endStr) return false;
            return true;
          };
          const all = innerTab === 'income' ? (data?.income_entries || []) : (data?.expense_entries || []);
          const rows = all.filter(inWeek);
          if (rows.length === 0) {
            return (
              <div className="text-center p-12">
                <p className={textSecondary}>No {innerTab} entries this week.</p>
              </div>
            );
          }
          return (
            <table className="w-full text-sm">
              <thead className={`${bgSecondary}`}>
                <tr className={`${textSecondary} text-left text-xs uppercase tracking-wide`}>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Description / Category</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, idx) => (
                  <tr key={row.entry_id || row.cashbook_id || idx} className={`border-t ${borderColor}`} data-testid={`weekwise-${innerTab}-row-${idx}`}>
                    <td className={`px-4 py-3 ${textPrimary}`}>{fmtDate(row.date || row.created_at)}</td>
                    <td className={`px-4 py-3 ${textPrimary}`}>
                      {/* Cashbook credit/debit entries store the party name as
                          `from` / `to` (see CashbookSplit.js), not `description` —
                          check those first so Cash In/Out rows don't fall through to "—". */}
                      {row.from || row.to || row.description || row.item_name || row.notes || row.category_name || row.title || '—'}
                    </td>
                    <td className={`px-4 py-3 text-right font-semibold ${
                      innerTab === 'income' ? 'text-emerald-500' : 'text-rose-500'
                    }`}>
                      {INR(row.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          );
        })()}
      </div>
    </div>
  );
}
