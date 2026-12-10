import React, { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import {
  Plus, Copy, ExternalLink, FileText, Trash2, ArrowLeft, Search, Download, Eye, EyeOff, Loader2, CheckCircle2, Circle, ShieldCheck,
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
                  {f.submissions.new > 0 && <span className="ml-2 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#6366f1]/15 text-[#6366f1]">{f.submissions.new} new</span>}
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

function SubmissionsView({ form, onBack, editing, setEditing, reloadForms, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const shared = { bgCard, bgSecondary, textPrimary, textSecondary, borderColor };
  const [subs, setSubs] = useState([]);
  const [fields, setFields] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    try {
      const [s, f] = await Promise.all([
        api.get(`/recruitment/onboarding/forms/${form.form_id}/submissions`),
        api.get(`/recruitment/onboarding/forms/${form.form_id}`),
      ]);
      setSubs(s.data || []);
      setFields(f.data.fields || []);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load submissions');
    } finally {
      setLoading(false);
    }
  }, [form.form_id]);
  useEffect(() => { load(); }, [load]);

  const q = search.trim().toLowerCase();
  const shown = q ? subs.filter((s) => [s.name, s.email, s.phone, s.designation].some((v) => (v || '').toLowerCase().includes(q))) : subs;

  const setStatus = async (s, status) => {
    try {
      await api.put(`/recruitment/onboarding/submissions/${s.submission_id}`, { status });
      setSubs((prev) => prev.map((x) => (x.submission_id === s.submission_id ? { ...x, status } : x)));
      setOpen((o) => (o && o.submission_id === s.submission_id ? { ...o, status } : o));
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to update');
    }
  };
  const removeSub = async (s) => {
    if (!window.confirm(`Delete ${s.name}'s submission? This can't be undone from here.`)) return;
    try {
      await api.delete(`/recruitment/onboarding/submissions/${s.submission_id}`);
      setSubs((prev) => prev.filter((x) => x.submission_id !== s.submission_id));
      setOpen(null);
      toast.success('Submission deleted');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to delete');
    }
  };

  const exportCsv = () => {
    if (!window.confirm('The export includes Aadhaar, PAN and bank details. Store the file securely and delete it when you no longer need it. Continue?')) return;
    const cols = fields.filter((f) => f.type !== 'section_heading');
    const header = ['Submitted on', 'Status', ...cols.map((c) => c.label)];
    const rows = shown.map((s) => {
      const byId = Object.fromEntries((s.answers || []).map((a) => [a.field_id, a.value]));
      return [fmt(s.submitted_at), s.status, ...cols.map((c) => byId[c.field_id] ?? '')];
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
          <p className={`text-xs ${textSecondary}`}>{subs.length} submission{subs.length === 1 ? '' : 's'} · {subs.filter((s) => s.status !== 'Reviewed').length} new · form is {form.status === 'active' ? 'accepting submissions' : 'closed'}</p>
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
                  <span className={`px-2 py-0.5 rounded text-[10px] font-medium border ${s.status === 'Reviewed' ? 'border-[#22c55e] text-[#22c55e]' : 'border-[#6366f1] text-[#6366f1]'}`}>{s.status === 'Reviewed' ? 'Reviewed' : 'New'}</span>
                </td>
              </tr>
            ))}
            {!loading && shown.length === 0 && (
              <tr><td colSpan={6} className={`p-8 text-center text-xs ${textSecondary}`}>{q ? 'No submissions match your search.' : 'No submissions yet — share the onboarding link with your new joiners.'}</td></tr>
            )}
            {loading && <tr><td colSpan={6} className="p-8 text-center"><Loader2 className="h-5 w-5 animate-spin text-[#6366f1] inline" /></td></tr>}
          </tbody>
        </table>
      </div>

      {open && <SubmissionDialog sub={open} fields={fields} onClose={() => setOpen(null)} onStatus={setStatus} onDelete={removeSub} {...shared} />}
      {editing && <ApplicationFormBuilder onboardingForm={editing} onClose={() => setEditing(null)} onSaved={() => { load(); reloadForms(); }} {...shared} />}
    </div>
  );
}

function SubmissionDialog({ sub, fields, onClose, onStatus, onDelete, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [reveal, setReveal] = useState(false);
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

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${bgCard} ${textPrimary} max-w-2xl max-h-[90vh] overflow-y-auto`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap pr-6">
            {sub.name}
            <span className={`text-xs font-normal px-2 py-0.5 rounded border ${sub.status === 'Reviewed' ? 'border-[#22c55e] text-[#22c55e]' : 'border-[#6366f1] text-[#6366f1]'}`}>{sub.status === 'Reviewed' ? 'Reviewed' : 'New'}</span>
          </DialogTitle>
        </DialogHeader>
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
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={() => onDelete(sub)} className="text-red-500 hover:text-red-600"><Trash2 className="h-4 w-4 mr-1" /> Delete</Button>
          {sub.status === 'Reviewed'
            ? <Button variant="outline" onClick={() => onStatus(sub, 'New')}><Circle className="h-4 w-4 mr-1" /> Mark as new</Button>
            : <Button onClick={() => onStatus(sub, 'Reviewed')} className="bg-[#22c55e] hover:bg-[#16a34a] text-white"><CheckCircle2 className="h-4 w-4 mr-1" /> Mark as reviewed</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
