import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import {
  Plus, Search, Download, Printer, Eye, Pencil, Trash2, Settings, Loader2, FileSignature, UserCheck, Users, X, Mail, Send, UserX, Wand2, Hash,
} from 'lucide-react';
import OfferLetterDocument, {
  downloadLetterPdf, letterPdfBase64, printLetter, formatLetterDate, ensureLetterFont, formatStamp, LETTER_TITLES,
} from './OfferLetterDocument';

// Recruitment > Offer Letters. Backend: recruitment_routes.py /recruitment/offer-letters*.

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// One panel serves all three letter types (same letterhead, same PDF).
export const TYPE_META = {
  offer: { label: 'Offer Letters', one: 'offer letter', file: 'Offer Letter', person: 'Candidate' },
  experience: { label: 'Experience Letters', one: 'experience letter', file: 'Experience Letter', person: 'Employee' },
  relieving: { label: 'Relieving Letters', one: 'relieving letter', file: 'Relieving Letter', person: 'Employee' },
};
const metaOf = (l) => TYPE_META[l?.letter_type] || TYPE_META.offer;
const clean = (v) => (v || '').replace(/[\\/:*?"<>|]/g, '');
const fileNameFor = (l) => `${metaOf(l).file} - ${clean(l.recipient_name) || metaOf(l).person}${l.position ? ` - ${clean(l.position)}` : ''}.pdf`;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (ymd, fallback) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : fallback;
};
const firstNameOf = (name) => {
  const parts = (name || '').replace(/^(mr|mrs|ms|miss|dr)\.?\s+/i, '').split(/\s+/).filter(Boolean);
  // "S. Nawsathul Afshana" -> "Nawsathul"; skip initials
  return parts.find((p) => p.replace(/\./g, '').length > 2) || parts[0] || 'there';
};

export const PRESET_ROLES = [
  'Content Head', 'Content Writer', 'Operations Head', 'Operations Executive', 'Project Manager',
  'Graphic Designer', 'UI/UX Designer', 'Video Editor', 'Software Developer', 'Full Stack Developer',
  'Digital Marketing Executive', 'Social Media Manager', 'SEO Executive', 'Marketing Intern',
  'Sales Executive', 'Business Development Executive', 'HR Executive', 'HR Manager',
  'Accountant', 'Customer Support Executive', 'Admin Executive', 'Intern',
];

const ROLE_DUTIES = [
  [/content|copy ?writ|writer|blog|script/i, [
    'Planning the content strategy and editorial calendar across channels',
    'Writing, editing and proofreading content for web, social media, ads and campaigns',
    'Ensuring brand voice, accuracy and quality across all published content',
    'Coordinating with design, marketing and client teams on content deliverables',
    'Tracking content performance and improving reach and engagement',
  ]],
  [/operation|\bops\b/i, [
    'Overseeing day-to-day operations and ensuring smooth workflow across teams',
    'Defining and improving processes, SOPs and quality standards',
    'Coordinating project timelines, resources and deliverables with team leads',
    'Monitoring performance metrics and preparing operational reports',
    'Handling vendor, client and internal escalations',
  ]],
  [/project|delivery|scrum|program/i, [
    'Planning project scope, timelines and resources',
    'Coordinating with clients and internal teams to deliver projects on time',
    'Tracking progress, risks and budgets, and reporting status',
    'Ensuring quality and client satisfaction on every deliverable',
  ]],
  [/support|customer|service|success/i, [
    'Responding to customer queries over phone, email and chat',
    'Resolving issues and escalating them to the right teams',
    'Maintaining customer records and support tickets',
    'Collecting feedback to improve customer experience',
  ]],
  [/admin|office|front desk|reception/i, [
    'Managing day-to-day office administration and records',
    'Coordinating meetings, travel, vendors and office supplies',
    'Supporting HR and accounts with documentation',
    'Ensuring the office runs smoothly and efficiently',
  ]],

  [/design|graphic|creative|ui|ux|video|motion|illustrat/i, [
    'Creating graphics for social media, advertisements, branding and print materials',
    'Designing posters, banners, marketing creatives and digital assets',
    'Producing and editing videos for campaigns and internal communication',
    'Supporting UI/UX design for websites and applications',
  ]],
  [/develop|engineer|software|programmer|full ?stack|front ?end|back ?end|devops|\bit\b|tech/i, [
    'Designing, developing and maintaining software applications',
    'Writing clean, well-tested and maintainable code',
    'Troubleshooting, debugging and improving existing systems',
    'Collaborating with the team on product features and releases',
  ]],
  [/market|seo|social|content|digital|brand|ads|performance/i, [
    'Planning and executing digital marketing campaigns',
    'Managing social media content, engagement and growth',
    'Preparing marketing content and supporting SEO activities',
    'Tracking campaign performance and preparing reports',
  ]],
  [/sales|business development|\bbde\b|\bbdm\b|account manager|client|relationship/i, [
    'Generating and qualifying new business leads',
    'Managing client relationships and follow-ups',
    'Preparing proposals and closing sales opportunities',
    'Maintaining the sales pipeline and reporting on targets',
  ]],
  [/\bhr\b|human|recruit|talent|people/i, [
    'Managing end-to-end recruitment and onboarding',
    'Maintaining employee records, attendance and HR documentation',
    'Supporting payroll inputs and employee engagement activities',
    'Handling employee queries and HR policy implementation',
  ]],
  [/account|finance|audit|tax/i, [
    'Maintaining books of accounts and financial records',
    'Preparing invoices, payments and reconciliations',
    'Supporting GST, TDS and statutory compliance',
    'Preparing financial reports for management',
  ]],
];
const dutiesFor = (role) => {
  const base = (ROLE_DUTIES.find(([re]) => re.test(role || '')) || [null, [
    'Carrying out the responsibilities assigned for the role with diligence',
    'Coordinating with team members to deliver work on time',
    'Maintaining quality standards and following company processes',
    'Contributing ideas and supporting team initiatives',
  ]])[1];
  // Senior roles also lead a team.
  return /\b(head|lead|manager|director|chief|vp)\b/i.test(role || '')
    ? [...base, 'Leading, mentoring and reviewing the work of the team', 'Setting team goals and reporting progress to management']
    : base;
};

/** Ready-made letter content for experience / relieving letters. */
export const letterTemplate = (type, form, company = 'Drawlead', location = '') => {
  const name = form.recipient_name?.trim() || '[Employee name]';
  const first = form.recipient_name?.trim() ? firstNameOf(form.recipient_name) : '[Name]';
  const role = form.position?.trim() || '[Designation]';
  const join = longDate(form.joining_date, '[joining date]');
  const relieve = longDate(form.relieving_date, '[last working day]');
  if (type === 'experience') {
    return [
      'To Whom It May Concern',
      `This is to certify that **${name}** was employed with **${company}** as **${role}** from **${join}** to **${relieve}**.`,
      `During the tenure, ${first} was responsible for:`,
      ...dutiesFor(role).map((d) => `• ${d}`),
      `${first} has been sincere, hardworking and dependable, and has always conducted with professionalism and integrity. ${first} was a valuable member of our team.`,
      `We wish ${first} all the very best in future endeavours.`,
    ].join('\n');
  }
  if (type === 'offer') {
    return [
      `Dear ${first}`,
      `We are pleased to offer you the position of **${role} at ${company}**, effective from **${join}**. Your skills and experience align well with our team's goals, and we look forward to your contribution to our organization.`,
      'Position',
      `• Job Title: ${role}`,
      ...(location ? [`• Work Location: ${location}`] : []),
      'Salary & Benefits',
      '• Monthly Salary: ₹[amount] INR',
      '• Salary Disbursement: On or before the 10th of every month.',
      '• Probation Period: 3 months from the date of joining.',
      '• A performance evaluation will be conducted after probation to confirm your position and review salary accordingly.',
      'Roles & Responsibilities',
      ...dutiesFor(role).map((d) => `• ${d}`),
      '• **Deliver work on time with high-quality output.**',
      'Confidentiality & Code of Conduct',
      `As a valued member of ${company}, you are required to:`,
      '• Maintain strict confidentiality of all company information, client data, strategies and proprietary materials.',
      '• Not share or distribute any internal information or resources without written approval from the management.',
      '• Follow all company policies, professional ethics and quality standards.',
      '• Any breach of confidentiality or misconduct may lead to disciplinary action or termination.',
      'Employment Terms',
      '• This offer is based on the information provided by you. Any misrepresentation may result in withdrawal of the offer or termination.',
      '• During probation, your performance, discipline, teamwork and output will be monitored.',
      '• After confirmation, you may be assigned additional responsibilities based on business needs.',
    ].join('\n');
  }
  if (type === 'relieving') {
    return [
      `Dear ${first}`,
      `This is with reference to your resignation from the position of **${role}**. We confirm that your resignation has been accepted and you are relieved from your duties at **${company}** with effect from the close of business hours on **${relieve}**.`,
      `We confirm that you were employed with us from **${join}** to **${relieve}**. All your dues have been settled and there are no pending obligations from either side, as per the company policy.`,
      'Please note that the confidentiality obligations you agreed to during your employment continue to apply after your relieving.',
      `We thank you for your contributions to **${company}** and wish you success in all your future endeavours.`,
    ].join('\n');
  }
  return '';
};

const EMPTY = {
  recipient_name: '', recipient_address: '', recipient_email: '', position: '', letter_date: todayISO(),
  letter_title: '', body: '', signer_name: '', signer_title: '', signer_email: '', source: 'manual', source_id: '',
  letter_type: 'offer', joining_date: '', relieving_date: '', show_candidate_sign: true,
};

const FORMAT_TIPS = [
  'First line "Dear …" becomes the greeting',
  'Short lines like "Salary & Benefits" become bold headings',
  'Lines starting with • or - become bullets; "Job Title: Designer" bolds the label',
  'Wrap words in **double stars** to make them bold',
  '"Regards" and the signature are added automatically',
];

const OfferLettersPanel = ({ letterType = 'offer', bgCard, bgSecondary, textPrimary, textSecondary, borderColor }) => {
  const meta = TYPE_META[letterType] || TYPE_META.offer;
  const [letters, setLetters] = useState([]);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);   // letter object (new or existing)
  const [viewing, setViewing] = useState(null);
  const [showSettings, setShowSettings] = useState(false);

  const load = useCallback(async () => {
    try {
      const [l, s] = await Promise.all([api.get('/recruitment/offer-letters', { params: { type: letterType } }), api.get('/recruitment/offer-letters/settings')]);
      setLetters(l.data || []);
      setSettings(s.data);
    } catch (e) {
      toast.error(e?.response?.data?.detail || `Could not load ${meta.one}s`);
    } finally {
      setLoading(false);
    }
  }, [letterType]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { ensureLetterFont(); setLoading(true); load(); }, [load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return letters;
    return letters.filter((l) => [l.recipient_name, l.position, l.recipient_email, l.signer_name, l.ref_no].some((v) => (v || '').toLowerCase().includes(q)));
  }, [letters, search]);

  const remove = async (l) => {
    if (!window.confirm(`Delete the ${meta.one} for ${l.recipient_name}?`)) return;
    try {
      await api.delete(`/recruitment/offer-letters/${l.letter_id}`);
      toast.success('Letter deleted');
      load();
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not delete');
    }
  };

  const openNew = () => {
    if (!settings) return;
    setEditing({
      ...EMPTY, letter_date: todayISO(), letter_type: letterType,
      signer_name: settings.signer_name, signer_title: settings.signer_title, signer_email: settings.signer_email,
    });
  };

  return (
    <div className="space-y-4" data-testid="offer-letters-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className={`text-xl font-semibold ${textPrimary}`}>{meta.label}</h2>
          <p className={`text-sm ${textSecondary}`}>{letters.length} letter{letters.length === 1 ? '' : 's'} · printed on the Drawlead letterhead</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className={`absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 ${textSecondary}`} />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, position or Ref No" className={`pl-9 w-60 ${bgSecondary}`} />
          </div>
          <Button variant="outline" onClick={() => setShowSettings(true)} disabled={!settings} data-testid="offer-settings-btn">
            <Settings className="h-4 w-4 mr-2" /> Letter settings
          </Button>
          <Button onClick={openNew} disabled={!settings} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="offer-create-btn">
            <Plus className="h-4 w-4 mr-2" /> Create new {meta.one}
          </Button>
        </div>
      </div>

      <div className={`rounded-xl border ${borderColor} ${bgCard} overflow-x-auto`}>
        {loading ? (
          <div className={`p-10 text-center ${textSecondary}`}><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Loading…</div>
        ) : filtered.length === 0 ? (
          <div className={`p-10 text-center ${textSecondary}`}>
            <FileSignature className="h-10 w-10 mx-auto mb-2 opacity-40" />
            {letters.length ? 'No letters match your search' : `No ${meta.one}s yet — click “Create new ${meta.one}”.`}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className={`text-xs uppercase ${textSecondary} border-b ${borderColor}`}>
                <th className="px-4 py-3 text-left font-medium">Ref No</th>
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
                  <td className="px-4 py-3 whitespace-nowrap" data-testid={`letter-ref-${l.letter_id}`}>
                    <div className={`font-mono text-xs font-semibold ${textPrimary} flex items-center gap-1`}><Hash className="h-3 w-3 opacity-60" />{l.ref_no || '—'}</div>
                    <div className={`text-[11px] ${textSecondary}`}>{formatStamp(l.created_at)}</div>
                  </td>
                  <td className={`px-4 py-3 ${textPrimary} font-medium`}>
                    <button type="button" className="hover:underline text-left" onClick={() => setViewing(l)}>{l.recipient_name}</button>
                    {l.recipient_email && <div className={`text-xs ${textSecondary} font-normal`}>{l.recipient_email}</div>}
                    {l.last_emailed_at && (
                      <div className="text-[11px] font-normal text-emerald-600 dark:text-emerald-400 flex items-center gap-1 mt-0.5" title={`Sent to ${l.last_emailed_to || ''}`}>
                        <Mail className="h-3 w-3" /> Emailed {new Date(l.last_emailed_at.endsWith?.('Z') || /[+-]\d\d:\d\d$/.test(l.last_emailed_at) ? l.last_emailed_at : `${l.last_emailed_at}Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}
                      </div>
                    )}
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
                      <Button size="sm" variant="ghost" title="Send by email" onClick={() => setViewing({ ...l, _openEmail: true })} data-testid={`offer-email-row-${l.letter_id}`}><Mail className="h-4 w-4" /></Button>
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
          letterType={letterType}
          settings={settings}
          onClose={() => setEditing(null)}
          onSaved={(saved) => { setEditing(null); load(); setViewing(saved); }}
          textPrimary={textPrimary} textSecondary={textSecondary} borderColor={borderColor} bgSecondary={bgSecondary}
        />
      )}
      {viewing && settings && (
        <OfferLetterViewer letter={viewing} settings={settings} onClose={() => setViewing(null)}
          onEmailed={(updated) => { load(); setViewing(updated); }}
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

// ------------------------------------------------------------------ designation picker
const RolePicker = ({ value, options, onChange, bgSecondary, borderColor, textSecondary }) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value || '');
  useEffect(() => { setDraft(value || ''); }, [value]);
  const q = draft.trim().toLowerCase();
  const list = options.filter((o) => !q || o.toLowerCase().includes(q) || o === value).slice(0, 60);
  const commit = (role) => { setOpen(false); setDraft(role); if (role !== value) onChange(role); };
  return (
    <div className="relative">
      <Input
        value={draft}
        onChange={(e) => { setDraft(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => { setOpen(false); if (draft !== value) onChange(draft); }, 150)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(draft); } if (e.key === 'Escape') setOpen(false); }}
        placeholder="Choose or type a designation"
        data-testid="letter-designation"
      />
      {open && list.length > 0 && (
        <div className={`absolute z-50 mt-1 w-full max-h-64 overflow-y-auto rounded-md border ${borderColor} ${bgSecondary} bg-white dark:bg-[#18181b] shadow-lg`}>
          {list.map((o) => (
            <button
              key={o}
              type="button"
              onMouseDown={(e) => { e.preventDefault(); commit(o); }}
              className={`w-full text-left px-3 py-1.5 text-sm hover:bg-[#6366f1]/10 ${o === value ? 'bg-[#6366f1]/10 font-medium' : ''}`}
            >
              {o}
            </button>
          ))}
          <div className={`px-3 py-1.5 text-[11px] ${textSecondary} border-t ${borderColor}`}>Type any other designation and press Enter</div>
        </div>
      )}
    </div>
  );
};

// ------------------------------------------------------------------ editor
const OfferLetterEditor = ({ initial, letterType, settings, onClose, onSaved, textPrimary, textSecondary, borderColor, bgSecondary }) => {
  const type = initial.letter_type || letterType || 'offer';
  const meta = TYPE_META[type] || TYPE_META.offer;
  const company = settings.company_name || 'Drawlead';
  const location = (settings.company_address || '').replace(/\s*\n\s*/g, ' ').trim();
  const tpl = (f) => letterTemplate(type, f, company, location);
  const fresh = !initial.letter_id && !initial.body;
  const [form, setForm] = useState(() => (fresh ? { ...initial, body: tpl(initial) } : initial));
  // Last auto-generated body: while the text is untouched it follows the selected person / role / dates.
  const autoBody = useRef(fresh ? tpl(initial) : null);
  const [roleNotice, setRoleNotice] = useState('');   // role changed but the text was edited by hand
  const [recipients, setRecipients] = useState([]);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerOpen, setPickerOpen] = useState(!initial.letter_id);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm((f) => {
    const next = { ...f, [k]: v };
    if (k !== 'body' && ['recipient_name', 'position', 'joining_date', 'relieving_date'].includes(k)) {
      if (f.body === autoBody.current || !f.body.trim()) {
        next.body = tpl(next);
        autoBody.current = next.body;
      }
    }
    return next;
  });
  /** Designation chosen: the letter text follows the role (asks first if the text was edited by hand). */
  const setRole = (role) => {
    const edited = form.body.trim() && form.body !== autoBody.current;
    set('position', role);
    setRoleNotice(edited && role.trim() ? role : '');
  };
  const applyTemplate = (force) => {
    if (!force && form.body.trim() && form.body !== autoBody.current && !window.confirm('Replace the current text with the template?')) return;
    const body = tpl(form);
    autoBody.current = body;
    setForm((f) => ({ ...f, body }));
    setRoleNotice('');
  };
  const roleOptions = useMemo(() => {
    const seen = new Set();
    return [...PRESET_ROLES, ...recipients.map((r) => (r.designation || '').trim())]
      .filter((r) => r && !seen.has(r.toLowerCase()) && seen.add(r.toLowerCase()));
  }, [recipients]);

  useEffect(() => {
    api.get('/recruitment/offer-letters/recipients', { params: { type } }).then((r) => setRecipients(r.data || [])).catch(() => {});
  }, [type]);

  const groups = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const match = (r) => !q || [r.name, r.email, r.designation].some((v) => (v || '').toLowerCase().includes(q));
    const hires = { key: 'onboarding', label: 'New hires (approved onboarding)', icon: UserCheck, items: recipients.filter((r) => r.source === 'onboarding' && match(r)) };
    const current = { key: 'employee', label: type === 'offer' ? 'Employees' : 'Current employees', icon: Users, items: recipients.filter((r) => r.source === 'employee' && r.employment !== 'past' && match(r)) };
    const past = { key: 'past', label: 'Past employees (relieved)', icon: UserX, items: recipients.filter((r) => r.source === 'employee' && r.employment === 'past' && match(r)) };
    if (type === 'offer') return [hires, current];
    if (type === 'relieving') return [past, current, hires];
    return [current, past, hires];
  }, [recipients, pickerQuery, type]);

  const pick = (r) => {
    setForm((f) => {
      const next = {
        ...f, recipient_name: r.name || '', recipient_email: r.email || '', recipient_address: r.address || f.recipient_address,
        position: r.designation || f.position, source: r.source, source_id: r.id,
        joining_date: r.joining_date || f.joining_date, relieving_date: r.relieving_date || f.relieving_date,
      };
      if (!f.body.trim() || f.body === autoBody.current) {
        next.body = tpl(next);
        autoBody.current = next.body;
      }
      return next;
    });
    setPickerOpen(false);
    setPickerQuery('');
  };

  const save = async () => {
    if (!form.recipient_name.trim()) { toast.error('Enter the recipient’s name'); return; }
    if (!form.body.trim()) { toast.error('Enter the letter content'); return; }
    setSaving(true);
    try {
      const payload = { ...form, letter_type: type };
      ['letter_id', 'ref_no', 'created_at', 'updated_at', 'created_by', 'created_by_name', 'is_deleted', 'updated_by',
        'email_log', 'last_emailed_at', 'last_emailed_to', '_openEmail'].forEach((k) => delete payload[k]);
      const res = form.letter_id
        ? await api.put(`/recruitment/offer-letters/${form.letter_id}`, payload)
        : await api.post('/recruitment/offer-letters', payload);
      toast.success(form.letter_id ? 'Letter updated' : `${meta.file} created · ${res.data?.ref_no || ''}`);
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
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {form.letter_id ? `Edit ${meta.one}` : `Create new ${meta.one}`}
            {form.ref_no && <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#6366f1]/10 text-[#6366f1]">{form.ref_no}</span>}
          </DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto] gap-6">
          {/* form */}
          <div className="space-y-4 min-w-0">
            {/* recipient picker */}
            <div className={`rounded-lg border ${borderColor} p-3 space-y-2`}>
              <div className="flex items-center justify-between">
                <Label className={textPrimary}>{type === 'offer' ? 'Select employee or approved hire' : 'Select current, past or new employee'}</Label>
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
                            {type !== 'offer' && (r.joining_date || r.relieving_date) && (
                              <span className={`block text-[11px] ${textSecondary}`}>
                                {r.joining_date ? `Joined ${formatLetterDate(r.joining_date)}` : ''}{r.relieving_date ? ` · Relieved ${formatLetterDate(r.relieving_date)}` : ''}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                  <p className={`text-xs ${textSecondary}`}>Or type the details below for someone not in the list.</p>
                </>
              ) : (
                <p className={`text-sm ${textSecondary}`}>
                  {form.source === 'manual' ? 'Entered manually' : form.source === 'onboarding' ? 'New hire' : 'Employee'}: <span className={textPrimary}>{form.recipient_name || '—'}</span>
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className={field}>
                <Label>Name *</Label>
                <Input value={form.recipient_name} onChange={(e) => set('recipient_name', e.target.value)} placeholder="Nirmalraj M" data-testid="offer-name" />
              </div>
              <div className={field}>
                <Label>Designation</Label>
                <RolePicker value={form.position} options={roleOptions} onChange={setRole} bgSecondary={bgSecondary} borderColor={borderColor} textSecondary={textSecondary} />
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
                <Label>{type === 'offer' ? 'Joining date (effective from)' : 'Joining date'}</Label>
                <Input type="date" value={form.joining_date || ''} onChange={(e) => set('joining_date', e.target.value)} data-testid="letter-joining" />
              </div>
              {type !== 'offer' && (
                <>
                  <div className={field}>
                    <Label>{type === 'relieving' ? 'Relieving / last working date' : 'Last working date'}</Label>
                    <Input type="date" value={form.relieving_date || ''} onChange={(e) => set('relieving_date', e.target.value)} data-testid="letter-relieving" />
                  </div>
                </>
              )}
              <div className={field}>
                <Label>Letter title</Label>
                <Input value={form.letter_title} onChange={(e) => set('letter_title', e.target.value.toUpperCase())} placeholder={type === 'offer' ? (settings.letter_title || LETTER_TITLES.offer) : LETTER_TITLES[type]} />
              </div>
            </div>

            <div className={field}>
              <div className="flex items-end justify-between gap-2">
                <Label>Letter content * <span className={`font-normal text-xs ${textSecondary}`}>
                  — template follows the name, designation and dates; edit freely or paste your own
                </span></Label>
                <Button type="button" size="sm" variant="outline" onClick={() => applyTemplate(false)} data-testid="letter-template-btn">
                  <Wand2 className="h-3.5 w-3.5 mr-1" /> Use template
                </Button>
              </div>
              {roleNotice && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/40 px-3 py-2 text-xs text-amber-800 dark:text-amber-300" data-testid="role-notice">
                  <span>Designation changed to <strong>{roleNotice}</strong>. Your edited text was kept.</span>
                  <button type="button" className="ml-auto font-semibold underline" onClick={() => applyTemplate(true)}>Update the letter for {roleNotice}</button>
                  <button type="button" className="opacity-70" onClick={() => setRoleNotice('')}>Keep my text</button>
                </div>
              )}
              <Textarea
                rows={16}
                value={form.body}
                onChange={(e) => set('body', e.target.value)}
                placeholder={type !== 'offer' ? 'Pick an employee above, or click “Use template”' : 'Dear Nirmalraj\nWe are pleased to offer you the position of **Graphic Designer at Drawlead,** effective from **10th December 2025**. …\nPosition\n• Job Title: Graphic Designer\n• Department: Creative / Marketing\nSalary & Benefits\n• Monthly Salary: ₹25,000 INR\n…'}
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
            {type === 'offer' && (
              <label className={`flex items-start gap-3 rounded-lg border ${borderColor} p-3 cursor-pointer`}>
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 accent-[#6366f1]"
                  checked={form.show_candidate_sign !== false}
                  onChange={(e) => set('show_candidate_sign', e.target.checked)}
                  data-testid="offer-candidate-sign"
                />
                <span>
                  <span className={`block text-sm font-medium ${textPrimary}`}>Candidate acceptance (signature block)</span>
                  <span className={`block text-xs ${textSecondary}`}>
                    Adds “Accepted by” on the right of the last page — signature line, {form.recipient_name || 'candidate name'}{form.position ? `, ${form.position}` : ''} and date.
                  </span>
                </span>
              </label>
            )}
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
            {form.letter_id ? 'Save changes' : `Create ${meta.one}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ------------------------------------------------------------------ viewer
const OfferLetterViewer = ({ letter, settings, onClose, onEdit, onEmailed }) => {
  const docRef = useRef(null);
  const [busy, setBusy] = useState(null);
  const [emailOpen, setEmailOpen] = useState(!!letter._openEmail);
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
        {emailOpen && (
          <OfferLetterEmailDialog
            letter={letter} settings={settings}
            getNodes={() => docRef.current?.pageNodes() || []}
            onClose={() => setEmailOpen(false)}
            onSent={(updated) => { setEmailOpen(false); onEmailed?.(updated); }}
          />
        )}
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <span className="flex flex-col">
              <span>{metaOf(letter).file} · {letter.recipient_name}</span>
              {letter.ref_no && (
                <span className="text-xs font-normal text-gray-500 font-mono" data-testid="letter-viewer-ref">
                  Ref No: {letter.ref_no}{letter.created_at ? ` · Issued ${formatStamp(letter.created_at)}` : ''}
                </span>
              )}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={onEdit} disabled={!!busy}><Pencil className="h-4 w-4 mr-1" /> Edit</Button>
              <Button size="sm" variant="outline" onClick={() => setEmailOpen(true)} disabled={!!busy} data-testid="offer-email-btn">
                <Mail className="h-4 w-4 mr-1" /> Send email
              </Button>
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


// ------------------------------------------------------------------ email
const emailTemplate = (letter, settings) => {
  const company = settings.company_name || 'Drawlead';
  const position = letter.position || 'the role';
  const signer = letter.signer_name || settings.signer_name || '';
  const title = letter.signer_title || settings.signer_title || '';
  const type = letter.letter_type || 'offer';
  const ref = letter.ref_no ? ` (Ref No: ${letter.ref_no})` : '';
  const BODY = {
    offer: [
      `We are delighted to offer you the position of ${position} at ${company}. Please find your offer letter${ref} attached to this email.`,
      '',
      'Kindly go through the letter and reply to this email to confirm your acceptance. If you have any questions, feel free to reach out to us.',
      '',
      'We look forward to welcoming you to the team.',
    ],
    experience: [
      `Please find attached your experience letter${ref} for your tenure as ${position} at ${company}.`,
      '',
      'Thank you for your valuable contributions to the team. We wish you all the very best in your future endeavours.',
    ],
    relieving: [
      `Please find attached your relieving letter${ref} confirming that you have been relieved from your duties as ${position} at ${company}.`,
      '',
      'Thank you for your contributions during your time with us. We wish you success in all your future endeavours.',
    ],
  };
  const SUBJECT = {
    offer: `Job Offer Letter – ${letter.position ? `${letter.position} | ` : ''}${company}`,
    experience: `Experience Letter – ${letter.recipient_name || ''} | ${company}`,
    relieving: `Relieving Letter – ${letter.recipient_name || ''} | ${company}`,
  };
  return {
    subject: SUBJECT[type] || SUBJECT.offer,
    message: [
      `Dear ${firstNameOf(letter.recipient_name)},`,
      '',
      `Greetings from ${company}!`,
      '',
      ...(BODY[type] || BODY.offer),
      '',
      'Regards,',
      signer,
      title,
      company,
    ].filter((line, i, arr) => !(line === '' && arr[i - 1] === '') && line !== undefined).join('\n').replace(/\n+$/, ''),
  };
};

const OfferLetterEmailDialog = ({ letter, settings, getNodes, onClose, onSent }) => {
  const tpl = useMemo(() => emailTemplate(letter, settings), [letter, settings]);
  const [to, setTo] = useState(letter.recipient_email || '');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState(tpl.subject);
  const [message, setMessage] = useState(tpl.message);
  const [sending, setSending] = useState(false);
  const [lookingUp, setLookingUp] = useState(!letter.recipient_email);

  // No email saved on the letter: fetch it from the person's onboarding / employee record.
  useEffect(() => {
    if (letter.recipient_email) return undefined;
    let alive = true;
    (async () => {
      try {
        const { data } = await api.get('/recruitment/offer-letters/recipients');
        const list = Array.isArray(data) ? data : (data?.recipients || []);
        const name = (letter.recipient_name || '').trim().toLowerCase();
        const hit = list.find((r) => letter.source_id && r.id === letter.source_id)
          || list.find((r) => (r.name || '').trim().toLowerCase() === name);
        if (alive && hit?.email) setTo((cur) => cur || hit.email);
      } catch { /* ignore — user can type it */ } finally {
        if (alive) setLookingUp(false);
      }
    })();
    return () => { alive = false; };
  }, [letter]);

  const send = async () => {
    if (!to.trim()) { toast.error('Enter the recipient’s email address'); return; }
    if (!subject.trim() || !message.trim()) { toast.error('Subject and message are required'); return; }
    const nodes = getNodes();
    if (!nodes.length) { toast.error('The letter preview is not ready yet'); return; }
    setSending(true);
    try {
      const pdf = await letterPdfBase64(nodes);
      const { data } = await api.post(`/recruitment/offer-letters/${letter.letter_id}/email`, {
        to, cc, subject, message, pdf_base64: pdf, file_name: fileNameFor(letter),
      });
      toast.success(`Offer letter emailed to ${to}`);
      onSent(data);
    } catch (e) {
      console.error(e);
      toast.error(e?.response?.data?.detail || 'Could not send the email');
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !sending && onClose()}>
      <DialogContent className="max-w-[620px] w-[96vw] max-h-[92vh] overflow-y-auto" data-testid="offer-email-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Mail className="h-5 w-5 text-[#6366f1]" /> Email {metaOf(letter).one}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>To</Label>
            <div className="relative">
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="candidate@email.com" data-testid="offer-email-to" />
              {lookingUp && <Loader2 className="h-4 w-4 animate-spin absolute right-3 top-3 text-gray-400" />}
            </div>
            {!lookingUp && !to && <p className="text-xs text-amber-600 mt-1">No email found for {letter.recipient_name} — please type it.</p>}
          </div>
          <div>
            <Label>CC <span className="text-xs font-normal text-gray-500">(optional, comma separated)</span></Label>
            <Input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="hr@drawlead.com" />
          </div>
          <div>
            <Label>Subject</Label>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} data-testid="offer-email-subject" />
          </div>
          <div>
            <Label>Message</Label>
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={13} className="text-sm" data-testid="offer-email-message" />
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-gray-200 dark:border-[#27272a] px-3 py-2 text-sm">
            <FileSignature className="h-4 w-4 text-red-500 shrink-0" />
            <span className="truncate">{fileNameFor(letter)}</span>
            <span className="ml-auto text-xs text-gray-500 shrink-0">PDF · attached automatically</span>
          </div>
          {letter.last_emailed_at && (
            <p className="text-xs text-gray-500">Last sent to {letter.last_emailed_to}.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={sending}>Cancel</Button>
          <Button onClick={send} disabled={sending || lookingUp} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="offer-email-send">
            {sending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
            {sending ? 'Sending…' : 'Send email'}
          </Button>
        </DialogFooter>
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
      const keys = ['company_address', 'company_email', 'company_phone', 'signer_name', 'signer_title', 'signer_email', 'regards_label',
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
              <div className="space-y-1"><Label>Phone <span className="text-xs font-normal text-gray-500">(payslip header)</span></Label><Input value={s.company_phone || ''} onChange={(e) => set('company_phone', e.target.value)} placeholder="+91 6383145061" /></div>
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
