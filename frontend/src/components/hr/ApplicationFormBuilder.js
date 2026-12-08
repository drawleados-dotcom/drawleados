import React, { useEffect, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { Label } from '../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import { ArrowUp, ArrowDown, Trash2, Plus, Copy, ExternalLink, Loader2, Lock, RotateCcw } from 'lucide-react';

// Per-opening job application form editor (Recruitment > Opening Positions).
// Backend: recruitment_routes.py /openings/{id}/application-form; the public
// page is /apply/:token (PublicApplicationPage).

export const FIELD_TYPES = [
  { value: 'short_text', label: 'Short answer' },
  { value: 'long_text', label: 'Paragraph' },
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'url', label: 'Link (URL)' },
  { value: 'file', label: 'File upload (PDF / Word)' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'radio', label: 'Single choice' },
  { value: 'checkbox', label: 'Multiple choice' },
  { value: 'section_heading', label: 'Section heading' },
];
const OPTION_TYPES = ['dropdown', 'radio', 'checkbox'];
const CORE_KEYS = ['name', 'phone', 'email'];

export const applyUrl = (token) => `${window.location.origin}/apply/${token}`;

const newField = (type = 'short_text') => ({
  field_id: `f_${Math.random().toString(36).slice(2, 10)}`,
  key: '', type, label: type === 'section_heading' ? 'New section' : 'New question',
  required: false, options: OPTION_TYPES.includes(type) ? ['Option 1'] : [], placeholder: '',
});

export default function ApplicationFormBuilder({ opening, onClose, onSaved, bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [data, setData] = useState(null);
  const [fields, setFields] = useState([]);
  const [intro, setIntro] = useState('');
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.get(`/recruitment/openings/${opening.opening_id}/application-form`)
      .then((res) => { if (!cancelled) { setData(res.data); setFields(res.data.fields); setIntro(res.data.intro || ''); } })
      .catch((e) => { toast.error(e.response?.data?.detail || 'Failed to load the application form'); onClose(); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [opening.opening_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (idx, patch) => {
    setFields((prev) => prev.map((f, i) => (i === idx ? { ...f, ...patch } : f)));
    setDirty(true);
  };
  const move = (idx, dir) => {
    const to = idx + dir;
    if (to < 0 || to >= fields.length) return;
    const next = [...fields];
    [next[idx], next[to]] = [next[to], next[idx]];
    setFields(next);
    setDirty(true);
  };
  const remove = (idx) => { setFields((prev) => prev.filter((_, i) => i !== idx)); setDirty(true); };
  const add = (type) => { setFields((prev) => [...prev, newField(type)]); setDirty(true); };
  const resetToStandard = () => {
    if (!window.confirm('Replace this form with the standard hiring form? Your changes to the questions will be lost.')) return;
    setFields(data.default_fields);
    setDirty(true);
  };

  const save = async () => {
    for (const f of fields) {
      if (!f.label.trim()) { toast.error('Every question and heading needs a label'); return; }
      if (OPTION_TYPES.includes(f.type) && !(f.options || []).some((o) => o.trim())) { toast.error(`"${f.label}" needs at least one option`); return; }
    }
    setSaving(true);
    try {
      const res = await api.put(`/recruitment/openings/${opening.opening_id}/application-form`, { intro, fields });
      setFields(res.data.fields);
      setData((d) => ({ ...d, apply_token: res.data.apply_token, is_default: false }));
      setDirty(false);
      toast.success('Application form saved');
      onSaved && onSaved();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to save the form');
    } finally {
      setSaving(false);
    }
  };

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(applyUrl(data.apply_token)); toast.success('Application link copied'); } catch (e) { toast.error('Copy failed'); }
  };
  const close = () => {
    if (dirty && !window.confirm('Discard unsaved changes to this form?')) return;
    onClose();
  };

  const inputCls = `${bgSecondary} border ${borderColor} ${textPrimary}`;

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className={`${bgCard} ${textPrimary} max-w-3xl max-h-[90vh] overflow-y-auto`}>
        <DialogHeader><DialogTitle>Application form — {opening.title}</DialogTitle></DialogHeader>
        {loading || !data ? (
          <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-[#6366f1]" /></div>
        ) : (
          <div className="space-y-4">
            <div className={`rounded-lg border ${borderColor} p-3 space-y-2`}>
              <Label className={textPrimary}>Public application link</Label>
              <div className={`flex items-center gap-2 rounded px-3 py-2 font-mono text-xs ${bgSecondary}`}>
                <span className="break-all flex-1">{applyUrl(data.apply_token)}</span>
                <button type="button" onClick={copyLink} title="Copy link"><Copy className="h-3.5 w-3.5" /></button>
                <a href={applyUrl(data.apply_token)} target="_blank" rel="noopener noreferrer" title="Open form"><ExternalLink className="h-3.5 w-3.5" /></a>
              </div>
              <p className={`text-xs ${textSecondary}`}>
                {data.accepting ? 'Accepting applications.' : `Not accepting applications — set the opening's status to Open to accept them.`}
                {' '}Each application is added to the Pipeline as a new lead. {data.submissions} application{data.submissions === 1 ? '' : 's'} for this position so far.
                {dirty && ' Save to publish your changes.'}
              </p>
            </div>

            <div>
              <Label className={textPrimary}>Intro text (optional)</Label>
              <Textarea value={intro} onChange={(e) => { setIntro(e.target.value); setDirty(true); }} rows={2} placeholder="e.g. Thanks for your interest! Fill in the form below — it takes about 3 minutes." className={inputCls} />
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className={`font-semibold ${textPrimary}`}>Questions <span className={`font-normal text-sm ${textSecondary}`}>({fields.filter((f) => f.type !== 'section_heading').length})</span></p>
              <Button type="button" variant="outline" size="sm" onClick={resetToStandard}><RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset to standard form</Button>
            </div>

            <div className="space-y-2">
              {fields.map((f, idx) => {
                const core = CORE_KEYS.includes(f.key);
                const heading = f.type === 'section_heading';
                return (
                  <div key={f.field_id} className={`rounded-lg border ${borderColor} p-3 space-y-2 ${heading ? bgSecondary : ''}`} data-testid={`form-field-${f.field_id}`}>
                    <div className="flex items-start gap-2">
                      <div className="flex-1 grid grid-cols-1 sm:grid-cols-[1fr_170px] gap-2">
                        <Input value={f.label} onChange={(e) => update(idx, { label: e.target.value })} placeholder={heading ? 'Section heading' : 'Question'} className={`${inputCls} ${heading ? 'font-semibold' : ''}`} />
                        <Select value={f.type} disabled={core} onValueChange={(v) => update(idx, { type: v, options: OPTION_TYPES.includes(v) ? (f.options?.length ? f.options : ['Option 1']) : [], required: v === 'section_heading' ? false : f.required })}>
                          <SelectTrigger className={inputCls}><SelectValue /></SelectTrigger>
                          <SelectContent>{FIELD_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0 pt-1.5">
                        <button type="button" onClick={() => move(idx, -1)} disabled={idx === 0} className={`p-1 disabled:opacity-30 ${textSecondary}`} title="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
                        <button type="button" onClick={() => move(idx, 1)} disabled={idx === fields.length - 1} className={`p-1 disabled:opacity-30 ${textSecondary}`} title="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
                        {core
                          ? <span className={`p-1 ${textSecondary}`} title="Required for every application — can't be removed"><Lock className="h-3.5 w-3.5" /></span>
                          : <button type="button" onClick={() => remove(idx)} className="p-1 text-red-400 hover:text-red-500" title="Delete"><Trash2 className="h-3.5 w-3.5" /></button>}
                      </div>
                    </div>
                    {!heading && (
                      <div className="flex items-center gap-3 flex-wrap">
                        <label className={`flex items-center gap-1.5 text-xs ${textSecondary}`}>
                          <input type="checkbox" className="accent-[#6366f1]" checked={!!f.required || core} disabled={core} onChange={(e) => update(idx, { required: e.target.checked })} /> Required
                        </label>
                        {f.type === 'file' && (
                          <span className={`text-xs ${textSecondary}`}>Applicants upload a PDF, DOC or DOCX up to 5 MB — download it from the candidate.</span>
                        )}
                        {!OPTION_TYPES.includes(f.type) && f.type !== 'file' && (
                          <Input value={f.placeholder || ''} onChange={(e) => update(idx, { placeholder: e.target.value })} placeholder="Hint text shown in the box (optional)" className={`${inputCls} h-8 text-xs flex-1 min-w-[200px]`} />
                        )}
                      </div>
                    )}
                    {OPTION_TYPES.includes(f.type) && (
                      <div>
                        <p className={`text-xs mb-1 ${textSecondary}`}>Options — one per line</p>
                        <Textarea
                          value={(f.options || []).join('\n')}
                          onChange={(e) => update(idx, { options: e.target.value.split('\n') })}
                          rows={Math.min(6, Math.max(2, (f.options || []).length))}
                          className={`${inputCls} text-sm`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <Select value="" onValueChange={add}>
                <SelectTrigger className={`${inputCls} w-56`} data-testid="form-add-field"><span className="flex items-center gap-1"><Plus className="h-4 w-4" /> Add a question…</span></SelectTrigger>
                <SelectContent>{FIELD_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
              <p className={`text-xs ${textSecondary}`}>Full name, Mobile number and Email ID are always included.</p>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Close</Button>
          <Button onClick={save} disabled={saving || loading} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="form-save">
            {saving ? 'Saving…' : 'Save form'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
