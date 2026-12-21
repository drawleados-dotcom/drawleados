import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { addDays, addMonths, addYears, differenceInCalendarDays, format, parseISO } from 'date-fns';
import { CalendarDays, CheckCircle, AlertTriangle, XCircle, Edit, Loader2, Plus, RefreshCw, Search, Trash2, Users, History, Ban } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import { Calendar } from '../ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';

const URL = `${process.env.REACT_APP_BACKEND_URL}/api/hr/claude-accounts`;
const PLANS = ['Pro', 'Max 5x', 'Max 20x', 'Team', 'Enterprise', 'API', 'Other'];
const EXPIRING_DAYS = 7;
const iso = (d) => format(d, 'yyyy-MM-dd');
const nice = (s) => format(parseISO(s), 'dd MMM yyyy');
const money = (n, currency) => new Intl.NumberFormat(currency === 'USD' ? 'en-US' : 'en-IN', { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(n);

// The end date is the last day the subscription works, so a one-month plan
// from 17 Dec ends on 16 Jan.
const cycleEnd = (start, cycle) => iso(addDays(cycle === 'yearly' ? addYears(parseISO(start), 1) : addMonths(parseISO(start), 1), -1));

const statusOf = (acc) => {
  // Switched off in Edit: not in use, whatever its dates (accounts from before the switch count as active).
  if (acc.is_active === false) return { key: 'inactive', label: 'Not active', color: '#71717a', left: 0 };
  const today = new Date();
  const left = differenceInCalendarDays(parseISO(acc.end_date), today);
  if (left < 0) return { key: 'expired', label: 'Expired', color: '#ef4444', left };
  if (differenceInCalendarDays(parseISO(acc.start_date), today) > 0) return { key: 'upcoming', label: 'Upcoming', color: '#3b82f6', left };
  if (left <= EXPIRING_DAYS) return { key: 'expiring', label: 'Expiring soon', color: '#f59e0b', left };
  return { key: 'active', label: 'Active', color: '#10b981', left };
};
const daysLabel = ({ key, left }) => {
  if (key === 'inactive') return 'Switched off';
  if (key === 'upcoming') return 'Not started';
  if (left < 0) return `${-left} day${left === -1 ? '' : 's'} ago`;
  return left === 0 ? 'Ends today' : `${left} day${left === 1 ? '' : 's'} left`;
};
// "Active" includes the ones expiring soon: they still work today.
const inFilter = (key, filter) => filter === 'all' || key === filter || (filter === 'active' && key === 'expiring');

const emptyForm = () => {
  const start = iso(new Date());
  return { email: '', name: '', plan: 'Pro', start_date: start, end_date: cycleEnd(start, 'monthly'), billing_cycle: 'monthly', amount: '', currency: 'INR', used_by: '', notes: '', is_active: true };
};

const SOURCE_LABEL = { created: 'Account added', renewed: 'Renewed', manual: 'Added manually' };

// Month-by-month payment record of one account. Create and Renew add an
// entry automatically; earlier months can be added by hand here.
function PaymentHistoryDialog({ account, headers, onClose, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [rows, setRows] = useState(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null);
  const field = `${bgSecondary} ${borderColor} ${textPrimary}`;

  const load = useCallback(async () => {
    try {
      setRows((await axios.get(`${URL}/${account.account_id}/payments`, { headers })).data);
    } catch (err) {
      toast.error(errorText(err, 'Could not load the payment history'));
      setRows([]);
    }
  }, [account.account_id, headers]);
  useEffect(() => { load(); }, [load]);

  const startAdding = () => {
    // Suggest the cycle just before the earliest one on record.
    const earliest = rows?.length ? rows[rows.length - 1].period_start : account.start_date;
    const end = iso(addDays(parseISO(earliest), -1));
    const start = iso(addDays(account.billing_cycle === 'yearly' ? addYears(parseISO(end), -1) : addMonths(parseISO(end), -1), 1));
    setDraft({ period_start: start, period_end: end, amount: account.amount ? String(account.amount) : '', currency: account.currency || 'INR', paid_on: start, note: '' });
    setAdding(true);
  };
  const addPayment = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await axios.post(`${URL}/${account.account_id}/payments`, { ...draft, amount: Number(draft.amount) || 0, paid_on: draft.paid_on || null }, { headers });
      toast.success('Payment added');
      setAdding(false);
      load();
    } catch (err) {
      toast.error(errorText(err, 'Could not add the payment'));
    } finally {
      setBusy(false);
    }
  };
  const removePayment = async (p) => {
    if (!window.confirm(`Remove the ${nice(p.period_start)} – ${nice(p.period_end)} entry from the history?`)) return;
    try {
      await axios.delete(`${URL}/payments/${p.payment_id}`, { headers });
      load();
    } catch (err) {
      toast.error(errorText(err, 'Could not remove the entry'));
    }
  };

  const totals = {};
  (rows || []).forEach((p) => { totals[p.currency] = (totals[p.currency] || 0) + (p.amount || 0); });
  const totalText = Object.entries(totals).filter(([, n]) => n).map(([c, n]) => money(n, c)).join(' + ');

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className={`max-w-3xl max-h-[90vh] overflow-y-auto ${bgCard} ${borderColor} ${textPrimary}`} data-testid="claude-history">
        <DialogHeader>
          <DialogTitle>Payment history — {account.name}</DialogTitle>
          <DialogDescription className={textSecondary}>
            {account.email} · {rows ? `${rows.length} period${rows.length === 1 ? '' : 's'}` : 'Loading…'}{totalText && <> · Total paid <span className={`font-medium ${textPrimary}`}>{totalText}</span></>}
          </DialogDescription>
        </DialogHeader>

        {rows === null ? (
          <p className={`py-8 text-center text-sm ${textSecondary}`}><Loader2 className="inline h-4 w-4 animate-spin" /></p>
        ) : (
          <div className={`rounded-lg border overflow-x-auto ${borderColor}`}>
            <table className="w-full text-sm">
              <thead>
                <tr className={`text-left text-xs uppercase border-b ${borderColor} ${textSecondary}`}>
                  {['Period', 'Plan', 'Amount', 'Paid on', 'Recorded as', ''].map((h) => <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const current = p.period_start <= iso(new Date()) && iso(new Date()) <= p.period_end;
                  return (
                    <tr key={p.payment_id} className={`border-b last:border-b-0 ${borderColor}`}>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {nice(p.period_start)} – {nice(p.period_end)}
                        {current && <Badge className="ml-2 bg-[#10b981]/20 text-[#10b981]">Current</Badge>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{p.plan} <span className={`text-xs ${textSecondary}`}>· {p.billing_cycle === 'yearly' ? 'yearly' : 'monthly'}</span></td>
                      <td className="px-3 py-2 whitespace-nowrap">{p.amount ? money(p.amount, p.currency) : '—'}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{p.paid_on ? nice(p.paid_on) : '—'}</td>
                      <td className={`px-3 py-2 text-xs ${textSecondary}`}>
                        {SOURCE_LABEL[p.source] || p.source}
                        {p.note && <div className="truncate max-w-[180px]" title={p.note}>{p.note}</div>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button size="sm" variant="ghost" className="text-red-500" onClick={() => removePayment(p)} title="Remove entry" aria-label="Remove entry"><Trash2 /></Button>
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && <tr><td colSpan={6} className={`px-3 py-6 text-center text-xs ${textSecondary}`}>No payments recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {adding && draft ? (
          <form onSubmit={addPayment} className={`rounded-lg border p-3 space-y-3 ${borderColor}`} data-testid="claude-add-payment">
            <p className="text-sm font-medium">Add a past payment</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div className="space-y-1"><Label>Period start</Label><Input type="date" required value={draft.period_start} onChange={(e) => setDraft({ ...draft, period_start: e.target.value })} className={field} /></div>
              <div className="space-y-1"><Label>Period end</Label><Input type="date" required min={draft.period_start} value={draft.period_end} onChange={(e) => setDraft({ ...draft, period_end: e.target.value })} className={field} /></div>
              <div className="space-y-1"><Label>Paid on</Label><Input type="date" value={draft.paid_on} onChange={(e) => setDraft({ ...draft, paid_on: e.target.value })} className={field} /></div>
              <div className="space-y-1">
                <Label>Amount</Label>
                <div className="flex gap-1">
                  <select aria-label="Currency" value={draft.currency} onChange={(e) => setDraft({ ...draft, currency: e.target.value })} className={`h-9 w-16 px-2 rounded-md border text-sm ${field}`}>
                    <option value="INR">₹</option><option value="USD">$</option>
                  </select>
                  <Input type="number" min="0" step="0.01" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} placeholder="0" className={field} />
                </div>
              </div>
              <div className="space-y-1 col-span-2"><Label>Note</Label><Input maxLength={500} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="e.g. Paid with HDFC card" className={field} /></div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className={`${borderColor} ${textPrimary}`} onClick={() => setAdding(false)} disabled={busy}>Cancel</Button>
              <Button type="submit" className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Add payment</Button>
            </div>
          </form>
        ) : (
          <div className="flex justify-between items-center gap-2 flex-wrap">
            <p className={`text-xs ${textSecondary}`}>Renewing the account adds the next period here automatically.</p>
            <Button variant="outline" className={`${borderColor} ${textPrimary}`} onClick={startAdding} disabled={rows === null}><Plus /> Add past payment</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const errorText = (err, fallback) => {
  const d = err.response?.data?.detail;
  if (typeof d === 'string') return d;
  return Array.isArray(d) && d[0]?.msg ? d[0].msg.replace(/^Value error, /, '') : fallback;
};

function DateField({ label, value, onChange, min, className, testId }) {
  const [open, setOpen] = useState(false);
  const selected = parseISO(value);
  return (
    <div className="space-y-1.5">
      <Label>{label} *</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" className={`w-full justify-start font-normal ${className}`} data-testid={testId}>
            <CalendarDays className="text-[#6366f1]" /> {nice(value)}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            selected={selected}
            defaultMonth={selected}
            disabled={min ? { before: parseISO(min) } : undefined}
            onSelect={(d) => { if (d) onChange(iso(d)); setOpen(false); }}
            initialFocus
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

export default function ClaudeAccountsTab({ employees = [], headers, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState(null); // { mode: 'create' | 'edit' | 'renew', id }
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const [historyFor, setHistoryFor] = useState(null); // account whose payment history is open

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await axios.get(URL, { headers });
      setAccounts(res.data);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [headers]);
  useEffect(() => { load(); }, [load]);

  const set = (patch) => setForm(f => ({ ...f, ...patch }));
  const openForm = (mode, acc) => {
    if (!acc) setForm(emptyForm());
    else {
      const next = { ...emptyForm(), ...acc, amount: acc.amount ? String(acc.amount) : '', is_active: acc.is_active !== false };
      if (mode === 'renew') {
        // Carry on from the day after the old end date; if that lapsed, from today.
        const today = iso(new Date());
        const follow = iso(addDays(parseISO(acc.end_date), 1));
        const from = follow > today ? follow : today;
        // Still running: keep the start so it doesn't turn into "Upcoming".
        if (follow <= today) next.start_date = today;
        next.end_date = cycleEnd(from, acc.billing_cycle);
      }
      setForm(next);
    }
    setDialog({ mode, id: acc?.account_id });
  };

  const save = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { toast.error('Enter a name'); return; }
    setSaving(true);
    const body = { ...form, amount: Number(form.amount) || 0 };
    try {
      if (dialog.mode === 'create') await axios.post(URL, body, { headers });
      else await axios.put(`${URL}/${dialog.id}${dialog.mode === 'renew' ? '?renew=true' : ''}`, body, { headers });
      toast.success({ create: 'Claude account added', edit: 'Claude account updated', renew: 'Claude account renewed' }[dialog.mode]);
      setDialog(null);
      load();
    } catch (err) {
      toast.error(errorText(err, 'Could not save the account'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    try {
      await axios.delete(`${URL}/${toDelete.account_id}`, { headers });
      toast.success('Claude account deleted');
      setToDelete(null);
      load();
    } catch (err) {
      toast.error(errorText(err, 'Could not delete the account'));
    } finally {
      setSaving(false);
    }
  };

  const rows = accounts.map(a => ({ ...a, status: statusOf(a) }));
  const count = (key) => rows.filter(r => inFilter(r.status.key, key)).length;
  const q = search.trim().toLowerCase();
  const visible = rows.filter(r => inFilter(r.status.key, filter)
    && (!q || [r.email, r.name, r.used_by, r.plan].some(v => (v || '').toLowerCase().includes(q))));

  // Monthly spend on accounts running today; yearly plans count as 1/12.
  const spend = {};
  rows.filter(r => inFilter(r.status.key, 'active') && r.amount).forEach(r => {
    spend[r.currency] = (spend[r.currency] || 0) + (r.billing_cycle === 'yearly' ? r.amount / 12 : r.amount);
  });
  const spendText = Object.entries(spend).map(([c, n]) => money(Math.round(n), c)).join(' + ');

  const field = `${bgSecondary} ${borderColor} ${textPrimary}`;
  const select = `w-full h-9 px-3 rounded-md border text-sm ${field}`;
  const names = [...new Set(employees.filter(e => e.is_active !== false).map(e => e.name).filter(Boolean))].sort();

  return (
    <div className="space-y-5" data-testid="claude-accounts-tab">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className={`text-xl font-bold ${textPrimary}`}>Claude Accounts</h2>
          <p className={`text-sm ${textSecondary}`}>
            All Claude subscriptions in one place{spendText && <> · Active cost <span className={`font-medium ${textPrimary}`}>{spendText}</span> / month</>}
          </p>
        </div>
        <Button onClick={() => openForm('create')} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="claude-create-btn">
          <Plus /> Create
        </Button>
      </div>

      {/* The counts double as the list filter */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          ['all', 'Total Accounts', Users, '#6366f1'],
          ['active', 'Active', CheckCircle, '#10b981'],
          ['expiring', `Expiring in ${EXPIRING_DAYS} days`, AlertTriangle, '#f59e0b'],
          ['expired', 'Expired', XCircle, '#ef4444'],
          ['inactive', 'Not active', Ban, '#71717a'],
        ].map(([key, label, Icon, color]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            aria-pressed={filter === key}
            className={`flex items-center justify-between text-left rounded-xl border p-4 transition-colors ${bgCard} ${filter === key ? 'border-[#6366f1]' : `${borderColor} hover:border-[#6366f1]/60`}`}
            data-testid={`claude-stat-${key}`}
          >
            <span>
              <span className={`block text-sm ${textSecondary}`}>{label}</span>
              <span className="block text-3xl font-bold" style={{ color }}>{loading && !accounts.length ? '–' : count(key)}</span>
            </span>
            <Icon className="h-7 w-7 shrink-0" style={{ color }} />
          </button>
        ))}
      </div>

      <div className="relative">
        <Search className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search mail id, name, plan or user..." className={`pl-9 ${field}`} />
      </div>

      <div className={`rounded-xl border overflow-x-auto ${bgCard} ${borderColor}`}>
        {failed ? (
          <div className={`p-10 text-center text-sm ${textSecondary}`}>
            <p className="mb-3">Couldn't load the Claude accounts</p>
            <Button variant="outline" className={textPrimary} onClick={load}>Retry</Button>
          </div>
        ) : loading && !accounts.length ? (
          <p className={`p-10 text-center text-sm ${textSecondary}`}>Loading...</p>
        ) : visible.length === 0 ? (
          <p className={`p-10 text-center text-sm ${textSecondary}`}>
            {accounts.length ? 'No accounts match' : 'No Claude accounts yet. Click Create to add the first one.'}
          </p>
        ) : (
          <table className="w-full text-sm" data-testid="claude-accounts-table">
            <thead>
              <tr className={`text-left text-xs uppercase border-b ${borderColor} ${textSecondary}`}>
                {['Account', 'Plan', 'Used By', 'Start Date', 'End Date', 'Cost', 'Status', 'Actions'].map(h => <th key={h} className="px-4 py-3 font-medium whitespace-nowrap">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.map(a => (
                <tr key={a.account_id} className={`border-b last:border-b-0 ${borderColor} ${textPrimary}`} data-testid={`claude-row-${a.account_id}`}>
                  <td className="px-4 py-3">
                    <p className="font-medium">{a.name}</p>
                    <p className={`text-xs ${textSecondary}`}>{a.email}</p>
                    {a.notes && <p className={`text-xs truncate max-w-[260px] ${textSecondary}`} title={a.notes}>{a.notes}</p>}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap"><Badge className="bg-[#8b5cf6]/20 text-[#8b5cf6]">{a.plan}</Badge></td>
                  <td className="px-4 py-3">{a.used_by || '—'}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{nice(a.start_date)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{nice(a.end_date)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{a.amount ? <>{money(a.amount, a.currency)}<span className={`text-xs ${textSecondary}`}> / {a.billing_cycle === 'yearly' ? 'year' : 'month'}</span></> : '—'}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <Badge style={{ backgroundColor: `${a.status.color}33`, color: a.status.color }}>{a.status.label}</Badge>
                    <p className={`text-xs mt-1 ${textSecondary}`}>{daysLabel(a.status)}</p>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" className="text-[#10b981]" onClick={() => openForm('renew', a)} title="Renew" aria-label={`Renew ${a.name}`}><RefreshCw /></Button>
                      <Button size="sm" variant="ghost" className="text-[#6366f1]" onClick={() => openForm('edit', a)} title="Edit" aria-label={`Edit ${a.name}`}><Edit /></Button>
                      <Button size="sm" variant="ghost" className={textSecondary} onClick={() => setHistoryFor(a)} title="Payment history" aria-label={`Payment history of ${a.name}`} data-testid={`claude-history-${a.account_id}`}><History /></Button>
                      <Button size="sm" variant="ghost" className="text-red-500" onClick={() => setToDelete(a)} title="Delete" aria-label={`Delete ${a.name}`}><Trash2 /></Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Dialog open={!!dialog} onOpenChange={(o) => { if (!o && !saving) setDialog(null); }}>
        <DialogContent className={`max-h-[90vh] overflow-y-auto ${bgCard} ${borderColor} ${textPrimary}`}>
          <DialogHeader>
            <DialogTitle>{{ create: 'Add Claude Account', edit: 'Edit Claude Account', renew: 'Renew Claude Account' }[dialog?.mode]}</DialogTitle>
            <DialogDescription className={textSecondary}>
              {dialog?.mode === 'renew' ? 'The end date has been moved forward by one billing cycle. Check it and save — the new period is added to the payment history.' : "Don't enter the password here."}
              {dialog && dialog.mode !== 'create' && (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={() => setHistoryFor(accounts.find((x) => x.account_id === dialog.id))}
                    className="inline-flex items-center gap-1 text-[#6366f1] hover:underline"
                    data-testid="claude-history-link"
                  >
                    <History className="h-3.5 w-3.5" /> Payment history
                  </button>
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={save} className="space-y-4" data-testid="claude-form">
            <div className="space-y-1.5">
              <Label>Account status</Label>
              <div className={`inline-flex rounded-lg border p-1 ${borderColor} ${bgSecondary}`} role="radiogroup" aria-label="Account status">
                {[[true, 'Active', '#10b981'], [false, 'Not active', '#71717a']].map(([value, label, color]) => (
                  <button
                    key={label}
                    type="button"
                    role="radio"
                    aria-checked={form.is_active === value}
                    onClick={() => set({ is_active: value })}
                    className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${form.is_active === value ? 'text-white' : textSecondary}`}
                    style={form.is_active === value ? { backgroundColor: color } : undefined}
                    data-testid={`claude-status-${value ? 'active' : 'inactive'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {!form.is_active && <p className={`text-xs ${textSecondary}`}>Not active accounts aren't counted in the active cost or the Active / Expiring / Expired lists.</p>}
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="claude-email">Claude Mail ID *</Label>
                <Input id="claude-email" type="email" required value={form.email} onChange={(e) => set({ email: e.target.value })} placeholder="name@company.com" className={field} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="claude-name">Name *</Label>
                <Input id="claude-name" required maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Account name" className={field} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="claude-plan">Plan</Label>
                <select id="claude-plan" value={form.plan} onChange={(e) => set({ plan: e.target.value })} className={select}>
                  {PLANS.map(p => <option key={p}>{p}</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="claude-cycle">Billing</Label>
                <select id="claude-cycle" value={form.billing_cycle} onChange={(e) => set({ billing_cycle: e.target.value, ...(dialog?.mode === 'create' && { end_date: cycleEnd(form.start_date, e.target.value) }) })} className={select}>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </div>
              <DateField
                label="Start Date" value={form.start_date} className={field} testId="claude-start-date"
                onChange={(d) => set({ start_date: d, ...((dialog?.mode === 'create' || d > form.end_date) && { end_date: cycleEnd(d, form.billing_cycle) }) })}
              />
              <DateField label="End Date" value={form.end_date} min={form.start_date} className={field} testId="claude-end-date" onChange={(d) => set({ end_date: d })} />
              <div className="space-y-1.5">
                <Label htmlFor="claude-amount">Cost per {form.billing_cycle === 'yearly' ? 'year' : 'month'}</Label>
                <div className="flex gap-2">
                  <select aria-label="Currency" value={form.currency} onChange={(e) => set({ currency: e.target.value })} className={`${select} !w-20 shrink-0`}>
                    <option value="INR">₹</option>
                    <option value="USD">$</option>
                  </select>
                  <Input id="claude-amount" type="number" min="0" step="0.01" value={form.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="0" className={field} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="claude-user">Used By</Label>
                <select id="claude-user" value={form.used_by} onChange={(e) => set({ used_by: e.target.value })} className={select}>
                  <option value="">Not assigned</option>
                  {form.used_by && !names.includes(form.used_by) && <option>{form.used_by}</option>}
                  {names.map(n => <option key={n}>{n}</option>)}
                </select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="claude-notes">Notes</Label>
              <Input id="claude-notes" maxLength={1000} value={form.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Card used, purpose, etc." className={field} />
            </div>
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" className={`${borderColor} ${textPrimary}`} onClick={() => setDialog(null)} disabled={saving}>Cancel</Button>
              <Button type="submit" className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" disabled={saving} data-testid="claude-save-btn">
                {saving && <Loader2 className="animate-spin" />}{{ create: 'Create', edit: 'Save', renew: 'Renew' }[dialog?.mode]}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {historyFor && (
        <PaymentHistoryDialog
          account={historyFor} headers={headers} onClose={() => setHistoryFor(null)}
          bgCard={bgCard} bgSecondary={bgSecondary} textPrimary={textPrimary} textSecondary={textSecondary} borderColor={borderColor}
        />
      )}

      <Dialog open={!!toDelete} onOpenChange={(o) => { if (!o && !saving) setToDelete(null); }}>
        <DialogContent className={`max-w-md ${bgCard} ${borderColor} ${textPrimary}`}>
          <DialogHeader>
            <DialogTitle>Delete this account?</DialogTitle>
            <DialogDescription className={textSecondary}>
              {toDelete?.name} ({toDelete?.email}) will be removed from this list. The Claude subscription itself is not cancelled.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" className={`${borderColor} ${textPrimary}`} onClick={() => setToDelete(null)} disabled={saving}>Cancel</Button>
            <Button className="bg-red-500 hover:bg-red-600 text-white" onClick={remove} disabled={saving} data-testid="claude-delete-confirm">Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
