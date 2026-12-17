import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { addDays, addMonths, addYears, differenceInCalendarDays, format, parseISO } from 'date-fns';
import { CalendarDays, CheckCircle, AlertTriangle, XCircle, Edit, Loader2, Plus, RefreshCw, Search, Trash2, Users } from 'lucide-react';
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
  const today = new Date();
  const left = differenceInCalendarDays(parseISO(acc.end_date), today);
  if (left < 0) return { key: 'expired', label: 'Expired', color: '#ef4444', left };
  if (differenceInCalendarDays(parseISO(acc.start_date), today) > 0) return { key: 'upcoming', label: 'Upcoming', color: '#3b82f6', left };
  if (left <= EXPIRING_DAYS) return { key: 'expiring', label: 'Expiring soon', color: '#f59e0b', left };
  return { key: 'active', label: 'Active', color: '#10b981', left };
};
const daysLabel = ({ key, left }) => {
  if (key === 'upcoming') return 'Not started';
  if (left < 0) return `${-left} day${left === -1 ? '' : 's'} ago`;
  return left === 0 ? 'Ends today' : `${left} day${left === 1 ? '' : 's'} left`;
};
// "Active" includes the ones expiring soon: they still work today.
const inFilter = (key, filter) => filter === 'all' || key === filter || (filter === 'active' && key === 'expiring');

const emptyForm = () => {
  const start = iso(new Date());
  return { email: '', name: '', plan: 'Pro', start_date: start, end_date: cycleEnd(start, 'monthly'), billing_cycle: 'monthly', amount: '', currency: 'INR', used_by: '', notes: '' };
};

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
      const next = { ...emptyForm(), ...acc, amount: acc.amount ? String(acc.amount) : '' };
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
      else await axios.put(`${URL}/${dialog.id}`, body, { headers });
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
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['all', 'Total Accounts', Users, '#6366f1'],
          ['active', 'Active', CheckCircle, '#10b981'],
          ['expiring', `Expiring in ${EXPIRING_DAYS} days`, AlertTriangle, '#f59e0b'],
          ['expired', 'Expired', XCircle, '#ef4444'],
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
              {dialog?.mode === 'renew' ? 'The end date has been moved forward by one billing cycle. Check it and save.' : "Don't enter the password here."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={save} className="space-y-4" data-testid="claude-form">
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
