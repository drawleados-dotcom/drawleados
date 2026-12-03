import React, { useState, useEffect, useCallback } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import { Textarea } from '../ui/textarea';
import {
  Wallet, Activity, BarChart3, Tag, Gauge, FileText, Scale, RefreshCw,
  ExternalLink, Trash2, Upload, Plus, AlertTriangle, Info,
} from 'lucide-react';
import { toast } from 'sonner';

// ADDITIVE: WhatsApp Billing & Payments. Reads the existing message log and
// adds billing estimates, pricing, budgets, invoices and reconciliation.
// Backend: backend/wa_billing_routes.py (prefix /bni/campaigns/billing).
// All amounts shown are ESTIMATES unless backed by a verified invoice.

const CATS = ['marketing', 'utility', 'authentication', 'service'];
const ACCENT = '#6366f1';

const money = (n, cur = 'INR') => {
  const v = Number(n || 0);
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(v); }
  catch { return `${cur} ${v.toFixed(2)}`; }
};
const statusColor = (s) => ({
  read: 'bg-[#3b82f6]/15 text-[#3b82f6]', delivered: 'bg-[#10b981]/15 text-[#10b981]',
  sent: 'bg-[#71717a]/15 text-[#71717a]', failed: 'bg-[#ef4444]/15 text-[#ef4444]',
}[s] || 'bg-[#f59e0b]/15 text-[#b45309]');

const PANEL_TABS = [
  { key: 'status', label: 'Status', icon: Wallet },
  { key: 'usage', label: 'Usage', icon: Activity },
  { key: 'costs', label: 'Costs', icon: BarChart3 },
  { key: 'pricing', label: 'Pricing', icon: Tag },
  { key: 'budgets', label: 'Budgets', icon: Gauge },
  { key: 'invoices', label: 'Invoices', icon: FileText },
  { key: 'reconcile', label: 'Reconcile', icon: Scale },
];

export default function BNIBillingPanel({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [tab, setTab] = useState('status');
  const theme = { bgCard, bgSecondary, textPrimary, textSecondary, borderColor };

  return (
    <div className="space-y-4" data-testid="bni-billing">
      <div className={`rounded-xl border ${borderColor} ${bgSecondary} p-3 text-sm ${textSecondary} flex items-start gap-2`}>
        <Info className="h-4 w-4 mt-0.5 shrink-0 text-[#6366f1]" />
        <span>
          Costs here are <b>estimates</b> from your configurable price list — actual charges and payment methods are
          managed in <b>Meta WhatsApp Manager</b>. This module reads your sent-message history read-only and never changes
          sending, templates, credentials or the webhook.
        </span>
      </div>

      <div className={`inline-flex flex-wrap rounded-lg border ${borderColor} p-1 ${bgSecondary}`}>
        {PANEL_TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.key} type="button" onClick={() => setTab(t.key)}
              className={`px-3 py-1.5 text-sm font-medium rounded-md flex items-center gap-1.5 transition-colors ${tab === t.key ? 'bg-[#6366f1] text-white' : textSecondary}`}
              data-testid={`bni-billing-tab-${t.key}`}>
              <Icon className="h-4 w-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === 'status' && <StatusTab {...theme} />}
      {tab === 'usage' && <UsageTab {...theme} />}
      {tab === 'costs' && <CostsTab {...theme} />}
      {tab === 'pricing' && <PricingTab {...theme} />}
      {tab === 'budgets' && <BudgetsTab {...theme} />}
      {tab === 'invoices' && <InvoicesTab {...theme} />}
      {tab === 'reconcile' && <ReconcileTab {...theme} />}
    </div>
  );
}

const Card = ({ bgCard, borderColor, className = '', children }) => (
  <div className={`rounded-xl border ${borderColor} ${bgCard} ${className}`}>{children}</div>
);

// ------------------------------------------------------------------ Status
function StatusTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [s, setS] = useState(null);
  const [form, setForm] = useState({});
  const load = useCallback(async () => {
    try {
      const d = (await api.get('/bni/campaigns/billing/status')).data;
      setS(d);
      setForm({ billing_period: d.billing_period, currency: d.currency, meta_billing_reference: d.meta_billing_reference });
    } catch (e) { toast.error('Failed to load billing status'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const sync = async () => { try { await api.post('/bni/campaigns/billing/sync'); toast.success('Synced'); load(); } catch { toast.error('Sync failed'); } };
  const save = async () => {
    try { await api.put('/bni/campaigns/billing/settings', form); toast.success('Saved'); load(); }
    catch (e) { toast.error(e?.response?.data?.detail || 'Save failed'); }
  };
  if (!s) return <div className={textSecondary}>Loading…</div>;
  const Row = ({ label, value, badge }) => (
    <div className={`flex items-center justify-between py-2 border-b ${borderColor} last:border-0`}>
      <span className={textSecondary}>{label}</span>
      {badge ? <Badge className={badge.cls}>{value}</Badge> : <span className={`${textPrimary} font-medium`}>{value}</span>}
    </div>
  );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card bgCard={bgCard} borderColor={borderColor} className="p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className={`font-semibold ${textPrimary}`}>WhatsApp billing status</h3>
          <Badge className={s.configured ? 'bg-[#10b981]/15 text-[#10b981]' : 'bg-[#ef4444]/15 text-[#ef4444]'}>
            {s.configured ? 'Connected' : 'Not connected'}
          </Badge>
        </div>
        <Row label="WhatsApp Business Account ID" value={s.whatsapp_business_account_id || '—'} />
        <Row label="Phone number ID" value={s.phone_number_id || '—'} />
        <Row label="Meta billing" value="Managed in Meta" />
        <Row label="Payment method" value="Managed in Meta" />
        <Row label="Billing period" value={s.billing_period} />
        <Row label="Outstanding balance" value={s.outstanding_balance == null ? 'Not available' : money(s.outstanding_balance, s.currency)} />
        <Row label="Last synced" value={s.last_sync_at ? new Date(s.last_sync_at).toLocaleString() : 'Never'} />
        <div className="flex flex-wrap gap-2 mt-4">
          <a href={s.meta_billing_settings_url} target="_blank" rel="noreferrer">
            <Button size="sm"><ExternalLink className="h-4 w-4 mr-1" /> Open Meta billing settings</Button>
          </a>
          <a href={s.whatsapp_manager_url} target="_blank" rel="noreferrer">
            <Button size="sm" variant="outline"><ExternalLink className="h-4 w-4 mr-1" /> WhatsApp Manager</Button>
          </a>
          <Button size="sm" variant="outline" onClick={sync}><RefreshCw className="h-4 w-4 mr-1" /> Sync now</Button>
        </div>
      </Card>

      <Card bgCard={bgCard} borderColor={borderColor} className="p-5">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>Billing settings</h3>
        <div className="space-y-3">
          <div>
            <Label className={textSecondary}>Billing period</Label>
            <Input value={form.billing_period || ''} onChange={(e) => setForm({ ...form, billing_period: e.target.value })} placeholder="monthly" />
          </div>
          <div>
            <Label className={textSecondary}>Billing currency</Label>
            <Input value={form.currency || ''} onChange={(e) => setForm({ ...form, currency: e.target.value })} placeholder="INR" />
          </div>
          <div>
            <Label className={textSecondary}>Meta billing reference (optional)</Label>
            <Input value={form.meta_billing_reference || ''} onChange={(e) => setForm({ ...form, meta_billing_reference: e.target.value })} placeholder="Ad account / billing id" />
          </div>
          <Button size="sm" onClick={save}>Save settings</Button>
          <p className={`text-xs ${textSecondary}`}>{s.note}</p>
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Usage
function DateRange({ start, end, setStart, setEnd, textSecondary }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div><Label className={textSecondary}>From</Label><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="w-40" /></div>
      <div><Label className={textSecondary}>To</Label><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="w-40" /></div>
    </div>
  );
}

function UsageTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [cat, setCat] = useState('');
  const [country, setCountry] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      if (start) p.set('start', start); if (end) p.set('end', end);
      if (cat) p.set('category', cat); if (country) p.set('country', country);
      setData((await api.get(`/bni/campaigns/billing/usage?${p.toString()}`)).data);
    } catch { toast.error('Failed to load usage'); } finally { setLoading(false); }
  }, [start, end, cat, country]);
  useEffect(() => { load(); }, []); // eslint-disable-line
  return (
    <Card bgCard={bgCard} borderColor={borderColor} className="p-5">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <DateRange start={start} end={end} setStart={setStart} setEnd={setEnd} textSecondary={textSecondary} />
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <Label className={textSecondary}>Category</Label>
            <select value={cat} onChange={(e) => setCat(e.target.value)} className={`h-10 rounded-md border ${borderColor} ${bgSecondary} ${textPrimary} px-2 text-sm`}>
              <option value="">All</option>{CATS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div><Label className={textSecondary}>Country code</Label><Input value={country} onChange={(e) => setCountry(e.target.value.toUpperCase())} placeholder="IN" className="w-24" /></div>
          <Button size="sm" onClick={load}>Apply</Button>
        </div>
      </div>
      {loading ? <div className={textSecondary}>Loading…</div> : !data ? null : (
        <>
          <div className={`text-sm ${textSecondary} mb-2`}>{data.count} messages (estimated cost shown)</div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className={`text-left ${textSecondary} border-b ${borderColor}`}>
                {['Recipient', 'Template', 'Category', 'Campaign', 'Country', 'Sent', 'Status', 'Est. cost'].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}
              </tr></thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.message_id} className={`border-b ${borderColor} last:border-0`}>
                    <td className={`py-2 pr-3 ${textPrimary}`}>{r.recipient}</td>
                    <td className={`py-2 pr-3 ${textSecondary}`}>{r.template_name || '—'}</td>
                    <td className="py-2 pr-3"><Badge className="bg-[#6366f1]/10 text-[#6366f1]">{r.template_category}</Badge></td>
                    <td className={`py-2 pr-3 ${textSecondary}`}>{r.campaign_name || '—'}</td>
                    <td className={`py-2 pr-3 ${textSecondary}`}>{r.country_name}</td>
                    <td className={`py-2 pr-3 ${textSecondary}`}>{r.sent_at ? new Date(r.sent_at).toLocaleString() : '—'}</td>
                    <td className="py-2 pr-3"><Badge className={statusColor(r.delivery_status)}>{r.delivery_status}</Badge></td>
                    <td className={`py-2 pr-3 ${textPrimary}`}>{money(r.estimated_cost)}</td>
                  </tr>
                ))}
                {data.items.length === 0 && <tr><td colSpan={8} className={`py-6 text-center ${textSecondary}`}>No messages in this range.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ Costs
function CostsTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [d, setD] = useState(null);
  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      if (start) p.set('start', start); if (end) p.set('end', end);
      setD((await api.get(`/bni/campaigns/billing/costs?${p.toString()}`)).data);
    } catch { toast.error('Failed to load costs'); }
  }, [start, end]);
  useEffect(() => { load(); }, []); // eslint-disable-line
  const Stat = ({ label, value, sub }) => (
    <Card bgCard={bgCard} borderColor={borderColor} className="p-4">
      <div className={`text-xs ${textSecondary}`}>{label}</div>
      <div className={`text-2xl font-bold ${textPrimary} mt-1`}>{value}</div>
      {sub && <div className={`text-xs ${textSecondary} mt-0.5`}>{sub}</div>}
    </Card>
  );
  const Tbl = ({ title, rows, cols }) => (
    <Card bgCard={bgCard} borderColor={borderColor} className="p-4">
      <h4 className={`font-semibold ${textPrimary} mb-2`}>{title}</h4>
      <table className="w-full text-sm">
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`border-b ${borderColor} last:border-0`}>
              {cols.map((c, j) => <td key={j} className={`py-1.5 ${j === 0 ? textPrimary : textSecondary} ${j === cols.length - 1 ? 'text-right' : ''}`}>{c(r)}</td>)}
            </tr>
          ))}
          {rows.length === 0 && <tr><td className={`py-3 ${textSecondary}`}>No data.</td></tr>}
        </tbody>
      </table>
    </Card>
  );
  if (!d) return <div className={textSecondary}>Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3">
        <DateRange start={start} end={end} setStart={setStart} setEnd={setEnd} textSecondary={textSecondary} />
        <Button size="sm" onClick={load}>Apply</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Messages sent" value={d.total_messages} />
        <Stat label="Estimated cost" value={money(d.estimated_cost, d.currency)} sub="estimated" />
        <Stat label={`Estimated tax (${d.tax_percent}%)`} value={money(d.estimated_tax, d.currency)} />
        <Stat label="Estimated total" value={money(d.estimated_total_with_tax, d.currency)} sub="incl. tax" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Tbl title="By category" rows={d.by_category} cols={[(r) => r.category, (r) => `${r.messages} msgs`, (r) => money(r.cost, d.currency)]} />
        <Tbl title="By country" rows={d.by_country} cols={[(r) => r.country_name, (r) => `${r.messages} msgs`, (r) => money(r.cost, d.currency)]} />
        <Tbl title="By campaign" rows={d.by_campaign} cols={[(r) => r.campaign_name, (r) => `${r.messages} msgs`, (r) => money(r.cost, d.currency)]} />
        <Tbl title="By day" rows={d.by_day} cols={[(r) => r.date, () => '', (r) => money(r.cost, d.currency)]} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Pricing
function PricingTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [rows, setRows] = useState([]);
  const [cur, setCur] = useState('INR');
  const load = useCallback(async () => {
    try { const d = (await api.get('/bni/campaigns/billing/pricing')).data; setRows(d.rows || []); setCur(d.currency || 'INR'); }
    catch { toast.error('Failed to load pricing'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const upd = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));          // text fields
  const setNum = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: parseFloat(v || 0) } : r))); // numeric rates
  const add = () => setRows([...rows, { country_code: '', country_name: '', marketing: 0, utility: 0, authentication: 0, service: 0 }]);
  const del = (i) => setRows(rows.filter((_, j) => j !== i));
  const save = async () => {
    try { await api.put('/bni/campaigns/billing/pricing', { rows }); toast.success('Pricing saved'); load(); }
    catch (e) { toast.error(e?.response?.data?.detail || 'Save failed (admin only)'); }
  };
  return (
    <Card bgCard={bgCard} borderColor={borderColor} className="p-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className={`font-semibold ${textPrimary}`}>Country-wise pricing <span className={`text-xs ${textSecondary}`}>({cur}, per message — estimates)</span></h3>
        <div className="flex gap-2"><Button size="sm" variant="outline" onClick={add}><Plus className="h-4 w-4 mr-1" /> Add country</Button><Button size="sm" onClick={save}>Save</Button></div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className={`text-left ${textSecondary} border-b ${borderColor}`}>
            {['Code', 'Name', 'Marketing', 'Utility', 'Authentication', 'Service', ''].map((h) => <th key={h} className="py-2 pr-2 font-medium">{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={`border-b ${borderColor} last:border-0`}>
                <td className="py-1.5 pr-2"><Input value={r.country_code} onChange={(e) => upd(i, 'country_code', e.target.value.toUpperCase())} className="w-16 h-8" disabled={r.country_code === '*'} /></td>
                <td className="py-1.5 pr-2"><Input value={r.country_name || ''} onChange={(e) => upd(i, 'country_name', e.target.value)} className="w-40 h-8" /></td>
                {CATS.map((c) => <td key={c} className="py-1.5 pr-2"><Input type="number" step="0.01" value={r[c]} onChange={(e) => setNum(i, c, e.target.value)} className="w-24 h-8" /></td>)}
                <td className="py-1.5">{r.country_code !== '*' && <button onClick={() => del(i)} className="text-[#ef4444]"><Trash2 className="h-4 w-4" /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={`text-xs ${textSecondary} mt-3`}>“*” is the fallback for countries not listed. Edits require Admin / Super Admin.</p>
    </Card>
  );
}

// ------------------------------------------------------------------ Budgets
function BudgetsTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [b, setB] = useState(null);
  const [form, setForm] = useState({});
  const load = useCallback(async () => {
    try { const d = (await api.get('/bni/campaigns/billing/budgets')).data; setB(d); setForm({ monthly: d.monthly, daily: d.daily, campaign: d.campaign, thresholds: (d.thresholds || []).join(','), restrict_sending: d.restrict_sending }); }
    catch { toast.error('Failed to load budgets'); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async () => {
    try {
      await api.put('/bni/campaigns/billing/budgets', {
        monthly: parseFloat(form.monthly || 0), daily: parseFloat(form.daily || 0), campaign: parseFloat(form.campaign || 0),
        thresholds: String(form.thresholds || '').split(',').map((x) => parseInt(x.trim(), 10)).filter((x) => !isNaN(x)),
        restrict_sending: !!form.restrict_sending,
      });
      toast.success('Budgets saved'); load();
    } catch (e) { toast.error(e?.response?.data?.detail || 'Save failed (admin only)'); }
  };
  if (!b) return <div className={textSecondary}>Loading…</div>;
  const pct = Math.min(100, b.month_used_percent || 0);
  const barColor = pct >= 100 ? '#ef4444' : pct >= 90 ? '#f59e0b' : pct >= 75 ? '#f59e0b' : ACCENT;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card bgCard={bgCard} borderColor={borderColor} className="p-5">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>This month (estimated)</h3>
        <div className={`text-3xl font-bold ${textPrimary}`}>{money(b.month_estimated_spend, b.currency)}</div>
        <div className={`text-sm ${textSecondary} mb-3`}>of {b.monthly ? money(b.monthly, b.currency) : 'no'} budget · {b.month_used_percent}%</div>
        <div className={`h-3 rounded-full ${bgSecondary} overflow-hidden`}><div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: barColor }} /></div>
        <div className="flex flex-wrap gap-1.5 mt-3">
          {(b.thresholds || []).map((t) => (
            <Badge key={t} className={(b.month_used_percent || 0) >= t ? 'bg-[#f59e0b]/15 text-[#b45309]' : `${bgSecondary} ${textSecondary}`}>{t}%</Badge>
          ))}
        </div>
        {(b.month_used_percent || 0) >= 100 && (
          <div className="mt-3 flex items-center gap-2 text-sm text-[#ef4444]"><AlertTriangle className="h-4 w-4" /> Over the monthly budget (alert only — sending is not blocked).</div>
        )}
        <p className={`text-xs ${textSecondary} mt-3`}>{b.note}</p>
      </Card>

      <Card bgCard={bgCard} borderColor={borderColor} className="p-5">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>Configure budgets</h3>
        <div className="space-y-3">
          <div><Label className={textSecondary}>Monthly budget ({b.currency})</Label><Input type="number" value={form.monthly} onChange={(e) => setForm({ ...form, monthly: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className={textSecondary}>Daily budget</Label><Input type="number" value={form.daily} onChange={(e) => setForm({ ...form, daily: e.target.value })} /></div>
            <div><Label className={textSecondary}>Per-campaign budget</Label><Input type="number" value={form.campaign} onChange={(e) => setForm({ ...form, campaign: e.target.value })} /></div>
          </div>
          <div><Label className={textSecondary}>Alert thresholds (%)</Label><Input value={form.thresholds} onChange={(e) => setForm({ ...form, thresholds: e.target.value })} placeholder="50,75,90,100" /></div>
          <label className={`flex items-center gap-2 text-sm ${textSecondary}`}>
            <input type="checkbox" checked={!!form.restrict_sending} onChange={(e) => setForm({ ...form, restrict_sending: e.target.checked })} />
            Restrict sending over budget (Super Admin only — stored as a preference; this module never blocks sending)
          </label>
          <Button size="sm" onClick={save}>Save budgets</Button>
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Invoices
function InvoicesTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [list, setList] = useState([]);
  const [f, setF] = useState({ number: '', vendor: 'Meta Platforms', period_start: '', period_end: '', amount: '', currency: 'INR', status: 'received', notes: '' });
  const [file, setFile] = useState(null);
  const load = useCallback(async () => { try { setList((await api.get('/bni/campaigns/billing/invoices')).data || []); } catch { toast.error('Failed to load invoices'); } }, []);
  useEffect(() => { load(); }, [load]);
  const onFile = (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setFile({ file_name: file.name, content_type: file.type, file_b64: String(reader.result).split(',').pop() });
    reader.readAsDataURL(file);
  };
  const upload = async () => {
    try {
      await api.post('/bni/campaigns/billing/invoices', { ...f, amount: parseFloat(f.amount || 0), ...(file || {}) });
      toast.success('Invoice added'); setF({ ...f, number: '', amount: '', notes: '' }); setFile(null); load();
    } catch (e) { toast.error(e?.response?.data?.detail || 'Upload failed (admin only)'); }
  };
  const del = async (id) => { try { await api.delete(`/bni/campaigns/billing/invoices/${id}`); load(); } catch { toast.error('Delete failed'); } };
  const download = async (inv) => {
    try {
      const d = (await api.get(`/bni/campaigns/billing/invoices/${inv.invoice_id}/file`)).data;
      const a = document.createElement('a');
      a.href = `data:${d.content_type || 'application/octet-stream'};base64,${d.file_b64}`;
      a.download = d.file_name || 'invoice'; a.click();
    } catch { toast.error('No file'); }
  };
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card bgCard={bgCard} borderColor={borderColor} className="p-5 lg:col-span-1">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>Add invoice</h3>
        <div className="space-y-2">
          <Input placeholder="Invoice number" value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} />
          <Input placeholder="Vendor" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} />
          <div className="grid grid-cols-2 gap-2">
            <Input type="date" value={f.period_start} onChange={(e) => setF({ ...f, period_start: e.target.value })} />
            <Input type="date" value={f.period_end} onChange={(e) => setF({ ...f, period_end: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input type="number" placeholder="Amount" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
            <Input placeholder="Currency" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} />
          </div>
          <Textarea placeholder="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={2} />
          <label className={`flex items-center gap-2 text-sm ${textSecondary} cursor-pointer`}>
            <Upload className="h-4 w-4" /> {file ? file.file_name : 'Attach PDF / image (optional)'}
            <input type="file" accept=".pdf,image/*" onChange={onFile} className="hidden" />
          </label>
          <Button size="sm" onClick={upload} className="w-full">Add invoice</Button>
          <p className={`text-xs ${textSecondary}`}>No card numbers or CVV are stored. Invoices are your own records.</p>
        </div>
      </Card>

      <Card bgCard={bgCard} borderColor={borderColor} className="p-5 lg:col-span-2">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>Invoice history</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className={`text-left ${textSecondary} border-b ${borderColor}`}>
              {['Number', 'Vendor', 'Period', 'Amount', 'Status', ''].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {list.map((inv) => (
                <tr key={inv.invoice_id} className={`border-b ${borderColor} last:border-0`}>
                  <td className={`py-2 pr-3 ${textPrimary}`}>{inv.number || '—'}</td>
                  <td className={`py-2 pr-3 ${textSecondary}`}>{inv.vendor}</td>
                  <td className={`py-2 pr-3 ${textSecondary}`}>{inv.period_start || '—'}{inv.period_end ? ` → ${inv.period_end}` : ''}</td>
                  <td className={`py-2 pr-3 ${textPrimary}`}>{money(inv.amount, inv.currency)}</td>
                  <td className="py-2 pr-3"><Badge className="bg-[#6366f1]/10 text-[#6366f1]">{inv.status}</Badge></td>
                  <td className="py-2 pr-3">
                    <div className="flex gap-2">
                      {inv.file_name && <button onClick={() => download(inv)} className={textSecondary} title="Download"><FileText className="h-4 w-4" /></button>}
                      <button onClick={() => del(inv.invoice_id)} className="text-[#ef4444]" title="Delete"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {list.length === 0 && <tr><td colSpan={6} className={`py-6 text-center ${textSecondary}`}>No invoices yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ Reconcile
function ReconcileTab({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [list, setList] = useState([]);
  const [f, setF] = useState({ period_start: '', period_end: '', invoice_total: '', notes: '' });
  const load = useCallback(async () => { try { setList((await api.get('/bni/campaigns/billing/reconciliation')).data || []); } catch { toast.error('Failed to load'); } }, []);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    try { await api.post('/bni/campaigns/billing/reconciliation', { ...f, invoice_total: parseFloat(f.invoice_total || 0) }); toast.success('Reconciliation created'); setF({ ...f, invoice_total: '', notes: '' }); load(); }
    catch (e) { toast.error(e?.response?.data?.detail || 'Failed (admin only)'); }
  };
  const del = async (id) => { try { await api.delete(`/bni/campaigns/billing/reconciliation/${id}`); load(); } catch { toast.error('Delete failed'); } };
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card bgCard={bgCard} borderColor={borderColor} className="p-5 lg:col-span-1">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>Reconcile a period</h3>
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <div><Label className={textSecondary}>From</Label><Input type="date" value={f.period_start} onChange={(e) => setF({ ...f, period_start: e.target.value })} /></div>
            <div><Label className={textSecondary}>To</Label><Input type="date" value={f.period_end} onChange={(e) => setF({ ...f, period_end: e.target.value })} /></div>
          </div>
          <div><Label className={textSecondary}>Invoice total (actual)</Label><Input type="number" value={f.invoice_total} onChange={(e) => setF({ ...f, invoice_total: e.target.value })} /></div>
          <Textarea placeholder="Notes" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={2} />
          <Button size="sm" onClick={create} className="w-full">Compare estimate vs invoice</Button>
          <p className={`text-xs ${textSecondary}`}>We compute your estimated spend for the period and compare it to the invoice total you enter.</p>
        </div>
      </Card>

      <Card bgCard={bgCard} borderColor={borderColor} className="p-5 lg:col-span-2">
        <h3 className={`font-semibold ${textPrimary} mb-3`}>Reconciliation history</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className={`text-left ${textSecondary} border-b ${borderColor}`}>
              {['Period', 'Estimated', 'Invoice', 'Difference', 'Status', ''].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.recon_id} className={`border-b ${borderColor} last:border-0`}>
                  <td className={`py-2 pr-3 ${textSecondary}`}>{(r.period_start || '').slice(0, 10)} → {(r.period_end || '').slice(0, 10)}</td>
                  <td className={`py-2 pr-3 ${textPrimary}`}>{money(r.estimated_total)}</td>
                  <td className={`py-2 pr-3 ${textPrimary}`}>{money(r.invoice_total)}</td>
                  <td className={`py-2 pr-3 ${Math.abs(r.difference) < 0.01 ? 'text-[#10b981]' : 'text-[#f59e0b]'}`}>{money(r.difference)}</td>
                  <td className="py-2 pr-3"><Badge className={r.status === 'matched' ? 'bg-[#10b981]/15 text-[#10b981]' : 'bg-[#f59e0b]/15 text-[#b45309]'}>{r.status}</Badge></td>
                  <td className="py-2 pr-3"><button onClick={() => del(r.recon_id)} className="text-[#ef4444]"><Trash2 className="h-4 w-4" /></button></td>
                </tr>
              ))}
              {list.length === 0 && <tr><td colSpan={6} className={`py-6 text-center ${textSecondary}`}>No reconciliations yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
