import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import {
  Plus, Search, Download, Printer, Eye, Pencil, Trash2, Settings, Loader2, FileSignature, UserCheck, Users, X,
} from 'lucide-react';
import OfferLetterDocument, { downloadLetterPdf, printLetter, formatLetterDate, ensureLetterFont } from './OfferLetterDocument';

// Recruitment > Offer Letters. Backend: recruitment_routes.py /recruitment/offer-letters*.

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fileNameFor = (l) => `Offer Letter - ${(l.recipient_name || 'Candidate').replace(/[\\/:*?"<>|]/g, '')}${l.position ? ` - ${l.position.replace(/[\\/:*?"<>|]/g, '')}` : ''}.pdf`;

const EMPTY = {
  recipient_name: '', recipient_address: '', recipient_email: '', position: '', letter_date: todayISO(),
  letter_title: '', body: '', signer_name: '', signer_title: '', signer_email: '', source: 'manual', source_id: '',
};

const FORMAT_TIPS = [
  'First line "Dear …" becomes the greeting',
  'Short lines like "Salary & Benefits" become bold headings',
  'Lines starting with • or - become bullets; "Job Title: Designer" bolds the label',
  'Wrap words in **double stars** to make them bold',
  '"Regards" and the signature are added automatically',
];

const OfferLettersPanel = ({ bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) => {
  const [letters, setLetters] = useState([]);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);   // letter object (new or existing)
  const [viewing, setViewing] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  const load = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([api.get('/recruitment/offer-letters'), api.get('/recruitment/offer-letters/settings')]);
      setLetters(l.data || []);
      setSettings(s.data);
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not load offer letters');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { ensureLetterFont(); load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return letters;
    return letters.filter((l) => [l.recipient_name, l.position, l.recipient_email, l.signer_name].some((v) => (v || '').toLowerCase().includes(q)));
  }, [letters, search]);

  const remove = async (l) => {
    if (!window.confirm(`Delete the offer letter for ${l.recipient_name}?`)) return;
    try {
      await api.delete(`/recruitment/offer-letters/${l.letter_id}`);
      toast.success('Offer letter deleted');
      load();
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not delete');
    }
  };

  const openNew = () => {
    if (!settings) return;
    setEditing({
      ...EMPTY, letter_date: todayISO(),
      signer_name: settings.signer_name, signer_title: settings.signer_title, signer_email: settings.signer_email,
    });
  };

  return (
    <div className="space-y-4" data-testid="offer-letters-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className={`text-xl font-semibold ${textPrimary}`}>Offer Letters</h2>
          <p className={`text-sm ${textSecondary}`}>{letters.length} letter{letters.length === 1 ? '' : 's'} · printed on the Drawlead letterhead</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or position" className={`pl-9 w-60 ${bgSecondary}`} />
          </div>
          <Button variant="outline" onClick={() => setShowSettings(true)} disabled={!settings} data-testid="offer-settings-btn">
            <Settings className="h-4 w-4 mr-2" /> Letter settings
          </Button>
          <Button onClick={openNew} disabled={!settings} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="offer-create-btn">
            <Plus className="h-4 w-4 mr-2" /> Create new offer letter
          </Button>
        </div>
      </div>

      <div className={`rounded-xl border ${borderColor} ${bgCard} overflow-x-auto`}>
        {loading ? (
          <div className={`p-10 text-center ${textSecondary}`}><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Loading…</div>
        ) : filtered.length === 0 ? (
          <div className={`p-10 text-center ${textSecondary}`}>
            <FileSignature className="h-10 w-10 mx-auto mb-2 opacity-40" />
            {letters.length ? 'No letters match your search' : 'No offer letters yet — click “Create new offer letter”.'}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className={`text-xs uppercase ${textSecondary} border-b ${borderColor}`}>
                <th className="px-4 py-3 text-left font-medium">Name</th>
                <th className="px-4 py-3 text-left font-medium">Position</th>
                <th className="px-4 py-3 text-left font-medium">Letter date</th>
                <th className="px-4 py-3 text-left font-medium">Issued by</th>
                <th className="px-4 py-3 text-left font-medium">Created</th>
                <th className="px-4 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((l) => (
                <tr key={l.letter_id} className={`border-b ${borderColor} last:border-0`}>
                  <td className={`px-4 py-3 ${textPrimary} font-medium`}>
                    <button type="button" className="hover:underline text-left" onClick={() => setViewing(l)}>{l.recipient_name}</button>
                    {l.recipient_email && <div className={`text-xs ${textSecondary} font-normal`}>{l.recipient_email}</div>}
                  </td>
                  <td className={`px-4 py-3 ${textSecondary}`}>{l.position || '—'}</td>
                  <td className={`px-4 py-3 ${textSecondary}`}>{formatLetterDate(l.letter_date)}</td>
                  <td className={`px-4 py-3 ${textSecondary}`}>{l.signer_name || '—'}</td>
                  <td className={`px-4 py-3 ${textSecondary}`}>
                    {l.created_at ? new Date(l.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'}
                    {l.created_by_name && <div className="text-xs">by {l.created_by_name}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" title="View / download" onClick={() => setViewing(l)}><Eye className="h-4 w-4" /></Button>
                      <Button size="sm" variant="ghost" title="Edit" onClick={() => setEditing({ ...EMPTY, ...l })}><Pencil className="h-4 w-4" /></Button>
                      <Button size="sm" variant="ghost" title="Delete" className="text-red-500" onClick={() => remove(l)}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editing && settings && (
        <OfferLetterEditor
          initial={editing}
          settings={settings}
          onClose={() => setEditing(null)}
          onSaved={(saved) => { setEditing(null); load(); setViewing(saved); }}
          textPrimary={textPrimary} textSecondary={textSecondary} borderColor={borderColor} bgSecondary={bgSecondary}
        />
      )}
      {viewing && settings && (
        <OfferLetterViewer letter={viewing} settings={settings} onClose={() => setViewing(null)}
          onEdit={() => { setEditing({ ...EMPTY, ...viewing }); setViewing(null); }} />
      )}
      {showSettings && settings && (
        <OfferLetterSettingsDialog
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSaved={(s) => { setSettings(s); setShowSettings(false); }}
          textSecondary={textSecondary} borderColor={borderColor}
        />
      )}
    </div>
  );
};

// ------------------------------------------------------------------ editor
const OfferLetterEditor = ({ initial, settings, onClose, onSaved, textPrimary, textSecondary, borderColor, bgSecondary }) => {
  const [form, setForm] = useState(initial);
  const [recipients, setRecipients] = useState([]);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(!initial.letter_id);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api.get('/recruitment/offer-letters/recipients').then((r) => setRecipients(r.data || [])).catch(() => {});
  }, []);

  const groups = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const match = (r) => !q || [r.name, r.email, r.designation].some((v) => (v || '').toLowerCase().includes(q));
    return [
      { key: 'onboarding', label: 'Approved hires (onboarding)', icon: UserCheck, items: recipients.filter((r) => r.source === 'onboarding' && match(r)) },
      { key: 'employee', label: 'Employees', icon: Users, items: recipients.filter((r) => r.source === 'employee' && match(r)) },
    ];
  }, [recipients, pickerQuery]);

  const pick = (r) => {
    setForm((f) => ({
      ...f, recipient_name: r.name || '', recipient_email: r.email || '', recipient_address: r.address || f.recipient_address,
      position: r.designation || f.position, source: r.source, source_id: r.id,
    }));
    setPickerOpen(false);
    setPickerQuery('');
  };

  const save = async () => {
    if (!form.recipient_name.trim()) { toast.error('Enter the recipient’s name'); return; }
    if (!form.body.trim()) { toast.error('Paste the letter content (from “Dear …” to the last line)'); return; }
    setSaving(true);
    try {
      const payload = { ...form };
      ['letter_id', 'created_at', 'updated_at', 'created_by', 'created_by_name', 'is_deleted', 'updated_by'].forEach((k) => delete payload[k]);
      const res = form.letter_id
        ? await api.put(`/recruitment/offer-letters/${form.letter_id}`, payload)
        : await api.post('/recruitment/offer-letters', payload);
      toast.success(form.letter_id ? 'Offer letter updated' : 'Offer letter created');
      onSaved(res.data);
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not save the letter');
    } finally {
      setSaving(false);
    }
  };

  const field = 'space-y-1';
  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="max-w-[1200px] w-[96vw] max-h-[92vh] overflow-y-auto" data-testid="offer-editor">
        <DialogHeader>
          <DialogTitle>{form.letter_id ? 'Edit offer letter' : 'Create new offer letter'}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto] gap-6">
          {/* form */}
          <div className="space-y-4 min-w-0">
            {/* recipient picker */}
            <div className={`rounded-lg border ${borderColor} p-3 space-y-2`}>
              <div className="flex items-center justify-between">
                <Label className={textPrimary}>Select employee or approved hire</Label>
                {!pickerOpen && (
                  <button type="button" className="text-xs text-[#6366f1] hover:underline" onClick={() => setPickerOpen(true)}>Change</button>
                )}
              </div>
              {pickerOpen ? (
                <>
                  <div className="relative">
                    <Search className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
                    <Input autoFocus value={pickerQuery} onChange={(e) => setPickerQuery(e.target.value)} placeholder="Search name, email or designation" className={`pl-9 ${bgSecondary}`} />
                  </div>
                  <div className={`max-h-60 overflow-y-auto rounded-md border ${borderColor}`}>
                    {groups.map((g) => (
                      <div key={g.key}>
                        <div className={`sticky top-0 px-3 py-1.5 text-[11px] uppercase tracking-wide font-semibold ${textSecondary} ${bgSecondary} flex items-center gap-1.5`}>
                          <g.icon className="h-3.5 w-3.5" /> {g.label} ({g.items.length})
                        </div>
                        {g.items.length === 0 ? (
                          <div className={`px-3 py-2 text-xs ${textSecondary}`}>None</div>
                        ) : g.items.map((r) => (
                          <button
                            key={`${r.source}-${r.id}`}
                            type="button"
                            onClick={() => pick(r)}
                            className={`w-full text-left px-3 py-2 text-sm hover:bg-[#6366f1]/10 ${form.source_id === r.id ? 'bg-[#6366f1]/10' : ''}`}
                          >
                            <span className={`font-medium ${textPrimary}`}>{r.name}</span>
                            <span className={`text-xs ${textSecondary}`}>{r.designation ? ` · ${r.designation}` : ''}{r.email ? ` · ${r.email}` : ''}</span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                  <p className={`text-xs ${textSecondary}`}>Or type the details below for someone not in the list.</p>
                </>
              ) : (
                <p className={`text-sm ${textSecondary}`}>
                  {form.source === 'manual' ? 'Entered manually' : form.source === 'onboarding' ? 'Approved hire' : 'Employee'}: <span className={textPrimary}>{form.recipient_name || '—'}</span>
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className={field}>
                <Label>Name *</Label>
                <Input value={form.recipient_name} onChange={(e) => set('recipient_name', e.target.value)} placeholder="Nirmalraj M" data-testid="offer-name" />
              </div>
              <div className={field}>
                <Label>Date *</Label>
                <Input type="date" value={form.letter_date} onChange={(e) => set('letter_date', e.target.value)} data-testid="offer-date" />
              </div>
              <div className={`${field} sm:col-span-2`}>
                <Label>Address</Label>
                <Textarea rows={3} value={form.recipient_address} onChange={(e) => set('recipient_address', e.target.value)} placeholder={'99 A/4 IHFD Flat, 7th Street\nShankar Nagar, Pammal\nChennai'} data-testid="offer-address" />
              </div>
              <div className={field}>
                <Label>Position (for the list)</Label>
                <Input value={form.position} onChange={(e) => set('position', e.target.value)} placeholder="Graphic Designer" />
              </div>
              <div className={field}>
                <Label>Letter title</Label>
                <Input value={form.letter_title} onChange={(e) => set('letter_title', e.target.value.toUpperCase())} placeholder={settings.letter_title || 'JOB OFFER LETTER'} />
              </div>
            </div>

            <div className={field}>
              <div className="flex items-end justify-between gap-2">
                <Label>Letter content * <span className={`font-normal text-xs ${textSecondary}`}>— paste from “Dear …” to the last line</span></Label>
              </div>
              <Textarea
                rows={16}
                value={form.body}
                onChange={(e) => set('body', e.target.value)}
                placeholder={'Dear Nirmalraj\nWe are pleased to offer you the position of **Graphic Designer at Drawlead,** effective from **10th December 2025**. …\nPosition\n• Job Title: Graphic Designer\n• Department: Creative / Marketing\nSalary & Benefits\n• Monthly Salary: ₹25,000 INR\n…'}
                className="font-mono text-xs"
                data-testid="offer-body"
              />
              <ul className={`text-xs ${textSecondary} list-disc pl-5 space-y-0.5`}>
                {FORMAT_TIPS.map((t) => <li key={t}>{t}</li>)}
              </ul>
            </div>

            <div className={`rounded-lg border ${borderColor} p-3 space-y-2`}>
              <Label className={textPrimary}>Issued by (signature block)</Label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Input value={form.signer_name} onChange={(e) => set('signer_name', e.target.value)} placeholder="Name" />
                <Input value={form.signer_title} onChange={(e) => set('signer_title', e.target.value)} placeholder="Title" />
                <Input value={form.signer_email} onChange={(e) => set('signer_email', e.target.value)} placeholder="Email" />
              </div>
              <p className={`text-xs ${textSecondary}`}>
                Signature image: {settings.signature_image || settings.fallback_signature_image ? 'from Letter settings' : 'none — upload one in Letter settings'}
              </p>
            </div>
          </div>

          {/* live preview */}
          <div className="min-w-0">
            <p className={`text-xs uppercase tracking-wide ${textSecondary} mb-2`}>Live preview</p>
            <div className="rounded-lg bg-gray-200 dark:bg-[#09090b] p-3 overflow-auto max-h-[75vh]">
              <OfferLetterDocument letter={form} settings={settings} scale={0.5} gap={16} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="offer-save">
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {form.letter_id ? 'Save changes' : 'Create offer letter'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ------------------------------------------------------------------ viewer
const OfferLetterViewer = ({ letter, settings, onClose, onEdit }) => {
  const docRef = useRef(null);
  const [busy, setBusy] = useState(null);
  const run = async (kind) => {
    const nodes = docRef.current?.pageNodes() || [];
    if (!nodes.length) return;
    setBusy(kind);
    try {
      if (kind === 'pdf') {
        await downloadLetterPdf(nodes, fileNameFor(letter));
        toast.success('Offer letter downloaded');
      } else {
        printLetter(nodes, fileNameFor(letter).replace(/\.pdf$/, ''));
      }
    } catch (e) {
      console.error(e);
      toast.error('Could not create the PDF — please try again');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-[860px] w-[96vw] max-h-[94vh] overflow-y-auto" data-testid="offer-viewer">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <span>Offer letter · {letter.recipient_name}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={onEdit} disabled={!!busy}><Pencil className="h-4 w-4 mr-1" /> Edit</Button>
              <Button size="sm" variant="outline" onClick={() => run('print')} disabled={!!busy}>
                {busy === 'print' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Printer className="h-4 w-4 mr-1" />} Print
              </Button>
              <Button size="sm" onClick={() => run('pdf')} disabled={!!busy} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="offer-download">
                {busy === 'pdf' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
                {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}
              </Button>
            </div>
          </DialogTitle>
        </DialogHeader>
        <div className="rounded-lg bg-gray-200 dark:bg-[#09090b] p-4 flex justify-center overflow-x-auto">
          <OfferLetterDocument ref={docRef} letter={letter} settings={settings} scale={0.95} gap={20} />
        </div>
      </DialogContent>
    </Dialog>
  );
};

// ------------------------------------------------------------------ settings
const readImage = (file, cb) => {
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast.error('Image must be under 2 MB'); return; }
  const reader = new FileReader();
  reader.onload = (ev) => cb(ev.target.result);
  reader.readAsDataURL(file);
};

const OfferLetterSettingsDialog = ({ settings, onClose, onSaved, textSecondary, borderColor }) => {
  const [s, setS] = useState(settings);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setS((p) => ({ ...p, [k]: v }));
  const save = async () => {
    setSaving(true);
    try {
      const keys = ['company_address', 'company_email', 'signer_name', 'signer_title', 'signer_email', 'regards_label',
        'signature_image', 'logo_url', 'letter_title', 'top_bar_color', 'accent_color', 'show_watermark'];
      const payload = Object.fromEntries(keys.map((k) => [k, s[k]]));
      const res = await api.put('/recruitment/offer-letters/settings', payload);
      toast.success('Letter settings saved');
      onSaved(res.data);
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not save settings');
    } finally {
      setSaving(false);
    }
  };
  const sig = s.signature_image || s.fallback_signature_image;
  const logo = s.logo_url || s.fallback_logo_url;
  const sample = useMemo(() => ({
    recipient_name: 'Recipient Name', recipient_address: 'Street address\nCity', letter_date: todayISO(),
    body: 'Dear Recipient\nYour letter content appears here.\nPosition\n• Job Title: Designer',
  }), []);

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="max-w-[1100px] w-[96vw] max-h-[92vh] overflow-y-auto" data-testid="offer-settings">
        <DialogHeader><DialogTitle>Offer letter settings</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto] gap-6">
          <div className="space-y-4 min-w-0">
            <div className="space-y-1">
              <Label>Letterhead address (top right)</Label>
              <Textarea rows={3} value={s.company_address || ''} onChange={(e) => set('company_address', e.target.value)} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1"><Label>Letterhead email</Label><Input value={s.company_email || ''} onChange={(e) => set('company_email', e.target.value)} /></div>
              <div className="space-y-1"><Label>Default letter title</Label><Input value={s.letter_title || ''} onChange={(e) => set('letter_title', e.target.value.toUpperCase())} /></div>
            </div>

            <div className={`rounded-lg border ${borderColor} p-3 space-y-3`}>
              <Label>Signature (default “Issued by”)</Label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Input value={s.signer_name || ''} onChange={(e) => set('signer_name', e.target.value)} placeholder="Name" />
                <Input value={s.signer_title || ''} onChange={(e) => set('signer_title', e.target.value)} placeholder="Title" />
                <Input value={s.signer_email || ''} onChange={(e) => set('signer_email', e.target.value)} placeholder="Email" />
              </div>
              <div className="space-y-1">
                <Label className={`text-xs ${textSecondary}`}>Sign-off line</Label>
                <Input value={s.regards_label || ''} onChange={(e) => set('regards_label', e.target.value)} placeholder="Regards," />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className={`cursor-pointer px-3 py-2 rounded-md border ${borderColor} text-sm`}>
                  Upload signature
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => readImage(e.target.files?.[0], (v) => set('signature_image', v))} />
                </label>
                {s.signature_image && <button type="button" className="text-xs text-red-500 hover:underline" onClick={() => set('signature_image', '')}>Remove</button>}
                {sig && <div className="bg-white rounded border border-dashed p-2"><img src={sig} alt="" className="max-h-14 max-w-[200px] object-contain" /></div>}
              </div>
              {!s.signature_image && s.fallback_signature_image && (
                <p className={`text-xs ${textSecondary}`}>Using the signature from Company Profile → Invoice Settings. Upload one here to use a different signature.</p>
              )}
            </div>

            <div className={`rounded-lg border ${borderColor} p-3 space-y-3`}>
              <Label>Letterhead design</Label>
              <div className="flex flex-wrap items-center gap-3">
                <label className={`cursor-pointer px-3 py-2 rounded-md border ${borderColor} text-sm`}>
                  Upload logo
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => readImage(e.target.files?.[0], (v) => set('logo_url', v))} />
                </label>
                {s.logo_url && <button type="button" className="text-xs text-red-500 hover:underline" onClick={() => set('logo_url', '')}>Use company logo</button>}
                {logo && <img src={logo} alt="" className="max-h-10 max-w-[180px] object-contain" />}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[['top_bar_color', 'Top bar colour'], ['accent_color', 'Bottom band colour']].map(([k, label]) => (
                  <div key={k} className="space-y-1">
                    <Label className={`text-xs ${textSecondary}`}>{label}</Label>
                    <div className="flex items-center gap-2">
                      <input type="color" value={s[k] || '#000000'} onChange={(e) => set(k, e.target.value)} className="h-9 w-12 rounded border cursor-pointer" />
                      <Input value={s[k] || ''} onChange={(e) => set(k, e.target.value)} className="font-mono" />
                    </div>
                  </div>
                ))}
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={s.show_watermark !== false} onChange={(e) => set('show_watermark', e.target.checked)} />
                Show the logo watermark in the middle of every page
              </label>
            </div>
          </div>
          <div className="min-w-0">
            <p className={`text-xs uppercase tracking-wide ${textSecondary} mb-2`}>Preview</p>
            <div className="rounded-lg bg-gray-200 dark:bg-[#09090b] p-3">
              <OfferLetterDocument
                letter={{ ...sample, signer_name: s.signer_name, signer_title: s.signer_title, signer_email: s.signer_email }}
                settings={s}
                scale={0.45}
              />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}><X className="h-4 w-4 mr-1" />Cancel</Button>
          <Button onClick={save} disabled={saving} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white">
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Save settings
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default OfferLettersPanel;
