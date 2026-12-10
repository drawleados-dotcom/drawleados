import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import {
  Plus, Copy, ExternalLink, FileText, Trash2, ArrowLeft, Search, Download, Eye, EyeOff, Loader2, CheckCircle2, ShieldCheck,
  XCircle, UserPlus, BadgeCheck,
} from 'lucide-react';
import ApplicationFormBuilder, { onboardingUrl } from './ApplicationFormBuilder';

// Recruitment > Onboarding: HR's onboarding forms (each with a public link
// for new joiners) and the details people submit. Backend:
// recruitment_routes.py /recruitment/onboarding/*.

const SENSITIVE = new Set(['aadhaar', 'pan', 'account_number']);

const fmt = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const mask = (value) => {
  const s = String(value || '');
  const visible = s.replace(/\s/g, '').slice(-4);
  return `${'•'.repeat(Math.max(4, s.replace(/\s/g, '').length - 4))}${visible}`;
};

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default function OnboardingPanel({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const shared = { bgCard, bgSecondary, textPrimary, textSecondary, borderColor };
  const [forms, setForms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null); // form being edited in the builder
  const [viewing, setViewing] = useState(null); // form whose submissions are open

  const load = useCallback(async () => {
    try {
      setForms((await api.get('/recruitment/onboarding/forms')).data || []);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load onboarding forms');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const create = async (e) => {
    e.preventDefault();
    if (!newTitle.trim()) { toast.error('Give the form a name'); return; }
    setCreating(true);
    try {
      const form = (await api.post('/recruitment/onboarding/forms', { title: newTitle })).data;
      toast.success('Onboarding form created');
      setShowCreate(false);
      setNewTitle('');
      await load();
      setEditing(form);
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Failed to create the form');
    } finally {
      setCreating(false);
    }
  };

  const copyLink = async (f) => {
    try { await navigator.clipboard.writeText(onboardingUrl(f.token)); toast.success('Onboarding link copied'); } catch (e) { toast.error('Copy failed'); }
  };
  const toggleStatus = async (f) => {
    const status = f.status === 'active' ? 'closed' : 'active';
    try {
      await api.put(`/recruitment/onboarding/forms/${f.form_id}`, { status });
      toast.success(status === 'active' ? 'Form reopened — accepting submissions' : 'Form closed — no new submissions');
      load();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to update the form');
    }
  };
  const remove = async (f) => {
    if (!window.confirm(`Delete "${f.title}"? Its link stops working. Submissions already received stay in the database but are no longer listed.`)) return;
    try {
      await api.delete(`/recruitment/onboarding/forms/${f.form_id}`);
      toast.success('Form deleted');
      load();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to delete the form');
    }
  };

  if (viewing) {
    return <SubmissionsView form={viewing} onBack={() => { setViewing(null); load(); }} onEditForm={() => setEditing(viewing)} {...shared} editing={editing} setEditing={setEditing} reloadForms={load} />;
  }

  return (
    <div data-testid="recruitment-onboarding-tab">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <p className={`text-sm ${textSecondary}`}>Create an onboarding form, share its link with new joiners, and their details appear here.</p>
        <Button onClick={() => setShowCreate(true)} className="bg-[#6366f1] hover:bg-[#4f46e5]" data-testid="new-onboarding-form-btn">
          <Plus className="h-4 w-4 mr-2" /> Create form
        </Button>
      </div>

      <div className={`rounded-lg border ${borderColor} ${bgCard} overflow-x-auto`}>
        <table className="w-full">
          <thead>
            <tr className={`border-b ${borderColor}`}>
              {['Form', 'Submissions', 'Status', 'Link', 'Created', 'Actions'].map((h) => (
                <th key={h} className={`text-left p-3 text-[11px] font-medium ${textSecondary} uppercase whitespace-nowrap`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {forms.map((f) => (
              <tr key={f.form_id} className={`border-b ${borderColor}`} data-testid={`onboarding-form-row-${f.form_id}`}>
                <td className="p-3">
                  <button type="button" onClick={() => setViewing(f)} className={`text-left text-sm font-medium ${textPrimary} hover:text-[#6366f1] hover:underline`}>{f.title}</button>
                  <p className={`text-xs ${textSecondary}`}>{f.field_count} questions{f.last_submitted_at ? ` · last submission ${fmt(f.last_submitted_at)}` : ''}</p>
                </td>
                <td className="p-3">
                  <button type="button" onClick={() => setViewing(f)} className={`text-sm ${textPrimary} hover:underline`}>{f.submissions.total}</button>
                  {f.submissions.new > 0 && <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#6366f1]/15 text-[#6366f1]">{f.submissions.new} pending approval</span>}
                </td>
                <td className="p-3">
                  <button type="button" onClick={() => toggleStatus(f)} title={f.status === 'active' ? 'Click to close the form' : 'Click to reopen the form'}
                    className={`px-2 py-0.5 rounded text-[10px] font-medium border ${f.status === 'active' ? 'bg-[#22c55e]/20 text-[#22c55e] border-[#22c55e]' : 'bg-[#71717a]/20 text-[#71717a] border-[#71717a]'}`}>
                    {f.status === 'active' ? 'Active' : 'Closed'}
                  </button>
                </td>
                <td className="p-3">
                  <div className="flex items-center gap-1">
                    <button title="Copy link" onClick={() => copyLink(f)} className={`px-2 py-1 rounded text-xs inline-flex items-center gap-1 ${bgSecondary} hover:opacity-80`}><Copy className="h-3.5 w-3.5" /> Copy link</button>
                    <a title="Open form" href={onboardingUrl(f.token)} target="_blank" rel="noopener noreferrer" className={`p-1.5 rounded ${bgSecondary} hover:opacity-80`}><ExternalLink className="h-3.5 w-3.5" /></a>
                  </div>
                </td>
                <td className={`p-3 text-xs ${textSecondary}`}>
                  <div>{fmt(f.created_at)}</div>
                  {f.created_by_name && <div>by {f.created_by_name}</div>}
                </td>
                <td className="p-3">
                  <div className="flex items-center gap-1">
                    <button title="Edit form" onClick={() => setEditing(f)} className={`px-2 py-1 rounded text-xs inline-flex items-center gap-1 ${bgSecondary} hover:opacity-80`}><FileText className="h-3.5 w-3.5" /> Edit form</button>
                    <button title="Delete form" onClick={() => remove(f)} className="p-1.5 rounded bg-red-500/10 hover:bg-red-500/20"><Trash2 className="h-3.5 w-3.5 text-red-500" /></button>
                  </div>
                </td>
              </tr>
            ))}
            {!loading && forms.length === 0 && (
              <tr><td colSpan={6} className={`p-8 text-center text-xs ${textSecondary}`}>No onboarding forms yet. Click “Create form” — it starts with the standard onboarding questions, which you can edit.</td></tr>
            )}
            {loading && <tr><td colSpan={6} className="p-8 text-center"><Loader2 className="h-5 w-5 animate-spin text-[#6366f1] inline" /></td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className={`${bgCard} ${textPrimary} max-w-sm`}>
          <DialogHeader><DialogTitle>Create onboarding form</DialogTitle></DialogHeader>
          <form onSubmit={create} className="space-y-3">
            <div>
              <Label className={textPrimary}>Form name *</Label>
              <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="e.g. Employee onboarding — Dec 2026 batch" autoFocus className={`${bgSecondary} border ${borderColor}`} data-testid="onboarding-form-name" />
              <p className={`text-xs mt-1 ${textSecondary}`}>Starts with the standard onboarding questions — you can edit them next.</p>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button type="submit" disabled={creating} className="bg-[#6366f1] hover:bg-[#4f46e5]">{creating ? 'Creating…' : 'Create & edit'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {editing && <ApplicationFormBuilder onboardingForm={editing} onClose={() => setEditing(null)} onSaved={load} {...shared} />}
    </div>
  );
}

const APPROVAL_STYLE = {
  pending: { label: 'Pending approval', cls: 'border-[#f59e0b] text-[#f59e0b]' },
  approved: { label: 'Approved', cls: 'border-[#22c55e] text-[#22c55e]' },
  rejected: { label: 'Rejected', cls: 'border-[#ef4444] text-[#ef4444]' },
};
const approvalOf = (s) => APPROVAL_STYLE[s.approval_status || 'pending'] || APPROVAL_STYLE.pending;

function SubmissionsView({ form, onBack, editing, setEditing, reloadForms, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const shared = { bgCard, bgSecondary, textPrimary, textSecondary, borderColor };
  const [subs, setSubs] = useState([]);
  const [fields, setFields] = useState([]);
  const [perm, setPerm] = useState({ can_approve: false, approver_email: '' });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    try {
      const [s, f, p] = await Promise.all([
        api.get(`/recruitment/onboarding/forms/${form.form_id}/submissions`),
        api.get(`/recruitment/onboarding/forms/${form.form_id}`),
        api.get('/recruitment/onboarding/permissions'),
      ]);
      setSubs(s.data || []);
      setFields(f.data.fields || []);
      setPerm(p.data);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load submissions');
    } finally {
      setLoading(false);
    }
  }, [form.form_id]);
  useEffect(() => { load(); }, [load]);

  const q = search.trim().toLowerCase();
  const shown = subs.filter((s) => (statusFilter === 'all' || (s.approval_status || 'pending') === statusFilter)
    && (!q || [s.name, s.email, s.phone, s.designation].some((v) => (v || '').toLowerCase().includes(q))));
  const countOf = (st) => subs.filter((s) => (s.approval_status || 'pending') === st).length;

  const replace = (updated) => {
    setSubs((prev) => prev.map((x) => (x.submission_id === updated.submission_id ? updated : x)));
    setOpen((o) => (o && o.submission_id === updated.submission_id ? updated : o));
    reloadForms();
  };
  const removeSub = async (s) => {
    if (!window.confirm(`Delete ${s.name}'s submission? This can't be undone from here.`)) return;
    try {
      await api.delete(`/recruitment/onboarding/submissions/${s.submission_id}`);
      setSubs((prev) => prev.filter((x) => x.submission_id !== s.submission_id));
      setOpen(null);
      reloadForms();
      toast.success('Submission deleted');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to delete');
    }
  };

  const exportCsv = () => {
    if (!window.confirm('The export includes Aadhaar, PAN and bank details. Store the file securely and delete it when you no longer need it. Continue?')) return;
    const cols = fields.filter((f) => f.type !== 'section_heading');
    const header = ['Submitted on', 'Approval', ...cols.map((c) => c.label)];
    const rows = shown.map((s) => {
      const byId = Object.fromEntries((s.answers || []).map((a) => [a.field_id, a.value]));
      return [fmt(s.submitted_at), approvalOf(s).label, ...cols.map((c) => byId[c.field_id] ?? '')];
    });
    const csv = [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${form.title.replace(/[^\w-]+/g, '_')}_submissions.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  return (
    <div data-testid="onboarding-submissions">
      <button onClick={onBack} className={`text-sm ${textSecondary} hover:underline mb-3 inline-flex items-center gap-1`}><ArrowLeft className="h-3.5 w-3.5" /> All onboarding forms</button>
      <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
        <div>
          <h2 className={`text-lg font-semibold ${textPrimary}`}>{form.title}</h2>
          <p className={`text-xs ${textSecondary}`}>{subs.length} submission{subs.length === 1 ? '' : 's'} · {countOf('pending')} waiting for approval · form is {form.status === 'active' ? 'accepting submissions' : 'closed'}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search className={`absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 ${textSecondary}`} />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, contact" className={`pl-8 h-9 w-60 text-sm ${bgSecondary} border ${borderColor}`} />
          </div>
          <Button variant="outline" size="sm" onClick={() => navigator.clipboard.writeText(onboardingUrl(form.token)).then(() => toast.success('Onboarding link copied'))}><Copy className="h-3.5 w-3.5 mr-1" /> Copy link</Button>
          <Button variant="outline" size="sm" onClick={() => setEditing(form)}><FileText className="h-3.5 w-3.5 mr-1" /> Edit form</Button>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!shown.length}><Download className="h-3.5 w-3.5 mr-1" /> Export CSV</Button>
        </div>
      </div>

      <div className={`inline-flex flex-wrap rounded-lg border ${borderColor} p-1 mb-3 ${bgSecondary}`}>
        {[['all', `All (${subs.length})`], ['pending', `Pending (${countOf('pending')})`], ['approved', `Approved (${countOf('approved')})`], ['rejected', `Rejected (${countOf('rejected')})`]].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setStatusFilter(k)} className={`px-3 py-1 text-xs font-medium rounded-md ${statusFilter === k ? 'bg-[#6366f1] text-white' : textSecondary}`}>{l}</button>
        ))}
      </div>

      <div className={`rounded-lg border ${borderColor} ${bgCard} overflow-x-auto`}>
        <table className="w-full">
          <thead>
            <tr className={`border-b ${borderColor}`}>
              {['Name', 'Email', 'Contact number', 'Designation', 'Submitted on', 'Status'].map((h) => (
                <th key={h} className={`text-left p-3 text-[11px] font-medium ${textSecondary} uppercase whitespace-nowrap`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.submission_id} onClick={() => setOpen(s)} className={`border-b ${borderColor} cursor-pointer hover:bg-[#6366f1]/5`} data-testid={`onboarding-sub-${s.submission_id}`}>
                <td className={`p-3 text-sm font-medium ${textPrimary}`}>{s.name}</td>
                <td className={`p-3 text-xs ${textSecondary} break-all`}>{s.email}</td>
                <td className={`p-3 text-xs ${textSecondary}`}>{s.phone}</td>
                <td className={`p-3 text-xs ${textSecondary}`}>{s.designation || '—'}</td>
                <td className={`p-3 text-xs ${textSecondary} whitespace-nowrap`}>{fmt(s.submitted_at)}</td>
                <td className="p-3">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-medium border whitespace-nowrap ${approvalOf(s).cls}`}>{approvalOf(s).label}</span>
                  {s.employee_user_id && <span className="ml-1 px-2 py-0.5 rounded text-[10px] font-medium bg-[#6366f1]/15 text-[#6366f1] whitespace-nowrap">Employee {s.employee_action === 'applied' ? 'updated' : 'created'}</span>}
                </td>
              </tr>
            ))}
            {!loading && shown.length === 0 && (
              <tr><td colSpan={6} className={`p-8 text-center text-xs ${textSecondary}`}>{subs.length ? 'No submissions match.' : 'No submissions yet — share the onboarding link with your new joiners.'}</td></tr>
            )}
            {loading && <tr><td colSpan={6} className="p-8 text-center"><Loader2 className="h-5 w-5 animate-spin text-[#6366f1] inline" /></td></tr>}
          </tbody>
        </table>
      </div>

      {open && <SubmissionDialog sub={open} fields={fields} perm={perm} onClose={() => setOpen(null)} onChanged={replace} onDelete={removeSub} {...shared} />}
      {editing && <ApplicationFormBuilder onboardingForm={editing} onClose={() => setEditing(null)} onSaved={() => { load(); reloadForms(); }} {...shared} />}
    </div>
  );
}

function SubmissionDialog({ sub, fields, perm, onClose, onChanged, onDelete, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const shared = { bgCard, bgSecondary, textPrimary, textSecondary, borderColor };
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const status = sub.approval_status || 'pending';

  // Group answers under the form's current section headings; answers to
  // questions since removed from the form are listed under "Other".
  const groups = useMemo(() => {
    const answers = new Map((sub.answers || []).map((a) => [a.field_id, a]));
    const out = [];
    let cur = { title: 'Details', items: [] };
    for (const f of fields) {
      if (f.type === 'section_heading') {
        if (cur.items.length) out.push(cur);
        cur = { title: f.label, items: [] };
      } else if (answers.has(f.field_id)) {
        cur.items.push(answers.get(f.field_id));
        answers.delete(f.field_id);
      }
    }
    if (cur.items.length) out.push(cur);
    if (answers.size) out.push({ title: 'Other', items: [...answers.values()] });
    return out;
  }, [sub, fields]);

  const copy = async (v) => { try { await navigator.clipboard.writeText(v); toast.success('Copied'); } catch (e) { toast.error('Copy failed'); } };

  const decide = async (action) => {
    let body = {};
    if (action === 'reject') {
      const reason = window.prompt(`Reject ${sub.name}'s details? Add a reason (optional):`, '');
      if (reason === null) return;
      body = { reason };
    }
    setBusy(true);
    try {
      const res = await api.post(`/recruitment/onboarding/submissions/${sub.submission_id}/${action}`, body);
      onChanged(res.data);
      toast.success(action === 'approve' ? 'Approved — you can now create the employee' : 'Rejected');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${bgCard} ${textPrimary} max-w-2xl max-h-[90vh] overflow-y-auto`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap pr-6">
            {sub.name}
            <span className={`text-xs font-normal px-2 py-0.5 rounded border ${approvalOf(sub).cls}`}>{approvalOf(sub).label}</span>
          </DialogTitle>
        </DialogHeader>

        {/* Approval / employee status */}
        <div className={`rounded-lg border ${borderColor} p-3 text-sm space-y-1`}>
          {status === 'pending' && (
            <p className={textSecondary}>
              {perm.can_approve ? 'Review the details below, then approve or reject.' : `Waiting for approval by a Super Admin or ${perm.approver_email}.`}
            </p>
          )}
          {status !== 'pending' && (
            <p className={textSecondary}>
              {status === 'approved' ? 'Approved' : 'Rejected'} by <b className={textPrimary}>{sub.approved_by_name || '—'}</b> on {fmt(sub.approved_at)}
              {status === 'rejected' && sub.rejection_reason && <> — “{sub.rejection_reason}”</>}
            </p>
          )}
          {sub.employee_user_id ? (
            <p className="text-[#22c55e] flex items-center gap-1">
              <BadgeCheck className="h-4 w-4" />
              {sub.employee_action === 'applied' ? 'Details applied to the existing employee' : 'Employee created'} on {fmt(sub.employee_linked_at)} — see HR Admin → Employees.
            </p>
          ) : status === 'approved' && (
            <p className={textSecondary}>Optional: create the employee from these details — their personal, bank and emergency details are filled in automatically.</p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <p className={`text-xs ${textSecondary}`}>Submitted {fmt(sub.submitted_at)}</p>
          <Button size="sm" variant="ghost" onClick={() => setReveal(!reveal)}>
            {reveal ? <><EyeOff className="h-3.5 w-3.5 mr-1" /> Hide ID & bank numbers</> : <><Eye className="h-3.5 w-3.5 mr-1" /> Reveal ID & bank numbers</>}
          </Button>
        </div>
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g.title}>
              <p className={`text-xs font-semibold uppercase tracking-wide mb-2 ${textSecondary}`}>{g.title}</p>
              <dl className={`rounded-lg ${bgSecondary} divide-y ${borderColor}`}>
                {g.items.map((a) => {
                  const sensitive = SENSITIVE.has(a.type);
                  const shownValue = sensitive && !reveal ? mask(a.value) : a.value;
                  return (
                    <div key={a.field_id} className="grid grid-cols-[150px_1fr_auto] sm:grid-cols-[200px_1fr_auto] gap-3 px-3 py-2 items-start">
                      <dt className={`text-xs ${textSecondary} pt-0.5`}>{a.label}</dt>
                      <dd className={`text-sm ${textPrimary} whitespace-pre-wrap break-words ${sensitive ? 'font-mono tracking-wide' : ''}`}>{shownValue}</dd>
                      <button type="button" onClick={() => copy(a.value)} className={`p-1 ${textSecondary} hover:opacity-70`} title="Copy"><Copy className="h-3.5 w-3.5" /></button>
                    </div>
                  );
                })}
              </dl>
            </div>
          ))}
        </div>
        <p className={`text-[11px] flex items-center gap-1 ${textSecondary}`}><ShieldCheck className="h-3.5 w-3.5" /> Contains personal ID and bank details — visible to HR only.</p>

        <DialogFooter className="gap-2 sm:justify-between flex-wrap">
          <Button variant="ghost" onClick={() => onDelete(sub)} className="text-red-500 hover:text-red-600"><Trash2 className="h-4 w-4 mr-1" /> Delete</Button>
          <div className="flex gap-2 flex-wrap">
            {perm.can_approve && status !== 'approved' && !sub.employee_user_id && (
              <>
                {status === 'pending' && (
                  <Button variant="outline" disabled={busy} onClick={() => decide('reject')} className="text-red-500"><XCircle className="h-4 w-4 mr-1" /> Reject</Button>
                )}
                <Button disabled={busy} onClick={() => decide('approve')} className="bg-[#22c55e] hover:bg-[#16a34a] text-white" data-testid="onboarding-approve">
                  <CheckCircle2 className="h-4 w-4 mr-1" /> {status === 'rejected' ? 'Approve anyway' : 'Approve'}
                </Button>
              </>
            )}
            {status === 'approved' && !sub.employee_user_id && (
              <Button onClick={() => setShowCreate(true)} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="onboarding-create-employee">
                <UserPlus className="h-4 w-4 mr-1" /> Create employee
              </Button>
            )}
          </div>
        </DialogFooter>
        {showCreate && <CreateEmployeeDialog sub={sub} onClose={() => setShowCreate(false)} onDone={(updated) => { setShowCreate(false); onChanged(updated); }} {...shared} />}
      </DialogContent>
    </Dialog>
  );
}

const randomPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint32Array(12);
  window.crypto.getRandomValues(bytes);
  return `${Array.from(bytes, (b) => chars[b % chars.length]).join('')}@1`;
};

function CreateEmployeeDialog({ sub, onClose, onDone, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [mode, setMode] = useState('new');
  const [designations, setDesignations] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [empSearch, setEmpSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    designation_id: '', department: '', joining_date: new Date().toISOString().slice(0, 10),
    employment_type: 'full-time', work_mode: 'office', employee_id: '', password: randomPassword(), user_id: '',
  });
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api.get('/designations/').then((r) => {
      const list = r.data || [];
      setDesignations(list);
      // Pre-select the designation the joiner typed, when it matches one.
      const typed = (sub.designation || '').trim().toLowerCase();
      const match = list.find((d) => (d.title || '').trim().toLowerCase() === typed);
      if (match) setForm((f) => ({ ...f, designation_id: match.designation_id }));
    }).catch(() => {});
    api.get('/designations/departments/list').then((r) => setDepartments(r.data || [])).catch(() => {});
    api.get('/hr/admin/employees').then((r) => {
      const list = Array.isArray(r.data) ? r.data : [];
      setEmployees(list);
      const same = list.find((e) => (e.email || '').toLowerCase() === (sub.email || '').toLowerCase());
      if (same) { setMode('existing'); setForm((f) => ({ ...f, user_id: same.user_id })); }
    }).catch(() => {});
  }, [sub]);

  const shownEmployees = employees
    .filter((e) => e.status !== 'inactive')
    .filter((e) => !empSearch.trim() || [e.name, e.email].some((v) => (v || '').toLowerCase().includes(empSearch.trim().toLowerCase())))
    .slice(0, 50);

  const submit = async () => {
    if (mode === 'new') {
      if (!form.designation_id) { toast.error('Choose a designation'); return; }
      if (form.password.length < 8) { toast.error('Password must be at least 8 characters'); return; }
    } else if (!form.user_id) { toast.error('Choose the employee to update'); return; }
    setSaving(true);
    try {
      const res = await api.post(`/recruitment/onboarding/submissions/${sub.submission_id}/create-employee`, { mode, ...form });
      toast.success(mode === 'new' ? `Employee created — login details emailed to ${sub.email}` : 'Details applied to the employee');
      onDone(res.data);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to create the employee');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = `${bgSecondary} border ${borderColor} ${textPrimary}`;
  const selectCls = `w-full h-9 rounded-md px-2 text-sm ${inputCls}`;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${bgCard} ${textPrimary} max-w-lg max-h-[90vh] overflow-y-auto`}>
        <DialogHeader><DialogTitle>Create employee — {sub.name}</DialogTitle></DialogHeader>
        <div className={`inline-flex rounded-lg border ${borderColor} p-1 ${bgSecondary}`}>
          {[['new', 'Create new employee'], ['existing', 'Add to existing employee']].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setMode(k)} className={`px-3 py-1.5 text-sm font-medium rounded-md ${mode === k ? 'bg-[#6366f1] text-white' : textSecondary}`}>{l}</button>
          ))}
        </div>
        <p className={`text-xs ${textSecondary}`}>
          Date of birth, blood group, contact, addresses, Aadhaar, PAN, bank details and emergency contact are copied into the employee's personal details.
        </p>

        {mode === 'new' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <Label className={textPrimary}>Designation * <span className={`font-normal text-xs ${textSecondary}`}>(sets their module access)</span></Label>
                <select value={form.designation_id} onChange={(e) => set('designation_id')(e.target.value)} className={selectCls} data-testid="onb-emp-designation">
                  <option value="">Choose a designation</option>
                  {designations.map((d) => <option key={d.designation_id} value={d.designation_id}>{d.title}</option>)}
                </select>
                {sub.designation && <p className={`text-[11px] mt-1 ${textSecondary}`}>They entered: “{sub.designation}”</p>}
              </div>
              <div>
                <Label className={textPrimary}>Department</Label>
                <select value={form.department} onChange={(e) => set('department')(e.target.value)} className={selectCls}>
                  <option value="">—</option>
                  {departments.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
                </select>
              </div>
              <div>
                <Label className={textPrimary}>Joining date</Label>
                <Input type="date" value={form.joining_date} onChange={(e) => set('joining_date')(e.target.value)} className={inputCls} />
              </div>
              <div>
                <Label className={textPrimary}>Employment type</Label>
                <select value={form.employment_type} onChange={(e) => set('employment_type')(e.target.value)} className={selectCls}>
                  {[['full-time', 'Full time'], ['part-time', 'Part time'], ['intern', 'Intern'], ['contract', 'Contract']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div>
                <Label className={textPrimary}>Work mode</Label>
                <select value={form.work_mode} onChange={(e) => set('work_mode')(e.target.value)} className={selectCls}>
                  {[['office', 'Office'], ['remote', 'Remote'], ['hybrid', 'Hybrid']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div>
                <Label className={textPrimary}>Employee ID</Label>
                <Input value={form.employee_id} onChange={(e) => set('employee_id')(e.target.value)} placeholder="Auto if blank" className={inputCls} />
              </div>
              <div>
                <Label className={textPrimary}>Login password *</Label>
                <div className="flex gap-1">
                  <Input value={form.password} onChange={(e) => set('password')(e.target.value)} className={`${inputCls} font-mono text-xs`} />
                  <Button type="button" variant="outline" size="sm" onClick={() => set('password')(randomPassword())} title="Generate">↻</Button>
                </div>
              </div>
            </div>
            <p className={`text-xs ${textSecondary}`}>Login: <b className={textPrimary}>{sub.email}</b>. The login details are emailed to the employee, who should change the password after first login.</p>
          </div>
        ) : (
          <div className="space-y-2">
            <Input value={empSearch} onChange={(e) => setEmpSearch(e.target.value)} placeholder="Search employees by name or email" className={inputCls} />
            <div className={`max-h-60 overflow-y-auto rounded-lg border ${borderColor}`}>
              {shownEmployees.map((e) => (
                <label key={e.user_id} className={`flex items-center gap-2 px-3 py-2 text-sm cursor-pointer border-b ${borderColor} last:border-0 ${form.user_id === e.user_id ? 'bg-[#6366f1]/10' : ''}`}>
                  <input type="radio" name="onb-emp" className="accent-[#6366f1]" checked={form.user_id === e.user_id} onChange={() => set('user_id')(e.user_id)} />
                  <span className={textPrimary}>{e.name}</span>
                  <span className={`text-xs ${textSecondary} truncate`}>{e.email}</span>
                </label>
              ))}
              {shownEmployees.length === 0 && <p className={`px-3 py-4 text-xs text-center ${textSecondary}`}>No employees match.</p>}
            </div>
            <p className={`text-xs ${textSecondary}`}>Their name, email, designation and access stay unchanged; their personal, bank and emergency details are replaced with what's in this form.</p>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={saving} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="onb-emp-save">
            {saving ? 'Saving…' : mode === 'new' ? 'Create employee' : 'Apply details'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
