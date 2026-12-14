import React, { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Badge } from '../ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { toast } from 'sonner';
import { CreditCard, Download, Printer, Mail, Send, Edit, Trash2, RefreshCw, CheckCircle2, Loader2, FileText, Save, X } from 'lucide-react';
import { buildPayslipPdf, payslipFileName, payslipFigures, fmtSalaryDate, isFinalPayslip, money as fmtMoney } from './payslipPdf';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Letterhead details (address, email, phone, logo, signature, colours) are shared
// with Recruitment > Letter settings, so the payslip matches the offer letters.
let settingsCache = null;
const useLetterhead = () => {
  const [s, setS] = useState(settingsCache);
  useEffect(() => {
    if (settingsCache) return;
    api.get('/recruitment/letterhead')
      .then((r) => { settingsCache = r.data; setS(r.data); })
      .catch(() => setS({ company_name: 'Drawlead' }));
  }, []);
  return s;
};

const firstNameOf = (name) => {
  const parts = (name || '').replace(/^(mr|mrs|ms|miss|dr)\.?\s+/i, '').split(/\s+/).filter(Boolean);
  return parts.find((p) => p.replace(/\./g, '').length > 2) || parts[0] || 'there';
};

const money = (n) => `₹${fmtMoney(n)}`;

/**
 * View Payslip: shows the actual payslip PDF (real text, drawn by payslipPdf.js)
 * plus status actions, Edit details (live), Print, Download PDF and Email.
 */
export default function PayslipViewDialog({
  payslip, employee = {}, onClose, onChanged,
  getStatusColor, getStatusLabel,
  onDelete, onRegenerate, onSendToCeo, onCeoDecision,
  readOnly = false,        // employee view (My Profile): view, print and download only
}) {
  const settings = useLetterhead();
  const [ps, setPs] = useState(payslip);
  const [busy, setBusy] = useState(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [edit, setEdit] = useState(null);       // details form while editing; the PDF preview follows it
  const [saving, setSaving] = useState(false);
  const [pdfUrl, setPdfUrl] = useState(null);
  const [pdfError, setPdfError] = useState(false);
  const pdfRef = useRef(null);
  const frameRef = useRef(null);

  const update = (next) => { setPs(next); onChanged?.(next); };

  // Payslip ID (employee ID - month - year - running number) is assigned on first view.
  useEffect(() => {
    setPs(payslip);
    if (!payslip?.payslip_id || payslip.payslip_code) return;
    api.post(`/hr/admin/payslip/${payslip.payslip_id}/code`).then((r) => update(r.data)).catch(() => {});
  }, [payslip?.payslip_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const view = useMemo(() => (ps && edit ? previewFromForm(ps, edit) : ps), [ps, edit]);

  // (Re)build the PDF whenever the payslip or the edit form changes (debounced while typing).
  useEffect(() => {
    if (!view || !settings) return undefined;
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const pdf = await buildPayslipPdf(view, settings, employee);
        if (!alive) return;
        pdfRef.current = pdf;
        const url = URL.createObjectURL(pdf.output('blob'));
        setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return url; });
        setPdfError(false);
      } catch (e) {
        console.error(e);
        if (alive) setPdfError(true);
      }
    }, edit ? 400 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [view, settings]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return null; }); }, []);

  if (!ps) return null;
  const p = view;
  const status = ps.status;
  const locked = readOnly || ['paid', 'partially_paid'].includes(status);

  const startEdit = () => setEdit(formFromPayslip(ps, employee));
  const saveEdit = async () => {
    setSaving(true);
    try {
      const { data } = await api.put(`/hr/admin/payslip/${ps.payslip_id}/details`, formPayload(edit));
      toast.success('Payslip updated');
      setEdit(null);
      update(data);
    } catch (e) {
      toast.error(e?.response?.data?.detail || 'Could not update the payslip');
    } finally {
      setSaving(false);
    }
  };

  const download = async () => {
    setBusy('pdf');
    try {
      const pdf = pdfRef.current || await buildPayslipPdf(p, settings, employee);
      pdf.save(payslipFileName(p));
      toast.success('Payslip downloaded');
    } catch (e) {
      console.error(e);
      toast.error('Could not create the PDF — please try again');
    } finally {
      setBusy(null);
    }
  };
  const print = () => {
    try {
      frameRef.current.contentWindow.focus();
      frameRef.current.contentWindow.print();
    } catch {
      window.open(pdfUrl, '_blank', 'noopener');   // browsers that block printing an embedded PDF
    }
  };

  const ready = !!pdfUrl && !busy && !edit;
  const close = () => !busy && !saving && onClose();
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-[1120px] w-[96vw] max-h-[96vh] overflow-y-auto" data-testid="payslip-view-modal">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
            <CreditCard className="h-5 w-5 text-[#32b46f]" />
            Payslip — {MONTHS[(p.month || 1) - 1]} {p.year}
            {!readOnly && getStatusColor && <Badge className={getStatusColor(status)}>{getStatusLabel ? getStatusLabel(status) : status}</Badge>}
            {ps.payslip_code && <span className="font-mono text-xs px-2 py-0.5 rounded bg-[#32b46f]/10 text-[#1f7a4a] dark:text-[#5fd394]" data-testid="payslip-code">{ps.payslip_code}</span>}
            {!readOnly && ps.last_emailed_at && (
              <span className="text-xs font-normal text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                <Mail className="h-3.5 w-3.5" /> Emailed to {ps.last_emailed_to}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        {edit && <DetailsForm form={edit} setForm={setEdit} saving={saving} onCancel={() => setEdit(null)} onSave={saveEdit} />}

        <div className="rounded-lg bg-gray-200 dark:bg-[#09090b] p-2">
          {pdfUrl ? (
            <iframe
              ref={frameRef}
              title="Payslip PDF"
              src={`${pdfUrl}#toolbar=0&navpanes=0&view=FitH`}
              className="w-full rounded bg-white"
              style={{ aspectRatio: '297 / 214', maxHeight: '76vh', border: 0 }}
              data-testid="payslip-pdf-preview"
            />
          ) : (
            <div className="h-64 flex items-center justify-center text-sm text-gray-500">
              {pdfError ? 'Could not build the payslip PDF — please refresh and try again.' : <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Preparing payslip…</>}
            </div>
          )}
        </div>

        <DialogFooter className="mt-2 flex-wrap gap-2 sm:justify-start">
          <Button variant="outline" onClick={close} className="sm:mr-auto">Close</Button>

          {!readOnly && status === 'draft' && (
            <>
              {onDelete && (
                <Button onClick={() => onDelete(ps)} variant="ghost" className="text-red-500 hover:bg-red-500/10" data-testid="view-modal-delete-btn">
                  <Trash2 className="h-4 w-4 mr-2" /> Delete
                </Button>
              )}
              {onRegenerate && (
                <Button onClick={() => onRegenerate(ps)} variant="outline" data-testid="view-modal-regen-btn">
                  <RefreshCw className="h-4 w-4 mr-2" /> Regenerate
                </Button>
              )}
            </>
          )}
          {!locked && !edit && (
            <Button onClick={startEdit} variant="outline" data-testid="view-modal-edit-btn">
              <Edit className="h-4 w-4 mr-2" /> Edit details
            </Button>
          )}
          {!readOnly && status === 'draft' && onSendToCeo && (
            <Button onClick={() => onSendToCeo(ps)} variant="outline" className="border-[#6366f1] text-[#6366f1]" data-testid="view-modal-send-ceo-btn">
              <Send className="h-4 w-4 mr-2" /> Send to CEO Review
            </Button>
          )}
          {!readOnly && status === 'ceo_review' && onCeoDecision && (
            <Button onClick={() => onCeoDecision(ps)} className="bg-emerald-600 hover:bg-emerald-700 text-white" data-testid="view-modal-ceo-approve-btn">
              <CheckCircle2 className="h-4 w-4 mr-2" /> CEO Approve / Reject
            </Button>
          )}

          <Button variant="outline" onClick={print} disabled={!ready}>
            <Printer className="h-4 w-4 mr-2" /> Print
          </Button>
          {!readOnly && (
            <Button variant="outline" onClick={() => setEmailOpen(true)} disabled={!ready} data-testid="payslip-email-btn">
              <Mail className="h-4 w-4 mr-2" /> Email
            </Button>
          )}
          <Button onClick={download} disabled={!ready} className="bg-[#32b46f] hover:bg-[#2a9a5f] text-white" data-testid="payslip-view-download">
            {busy === 'pdf' ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Download className="h-4 w-4 mr-2" />}
            {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}
          </Button>
        </DialogFooter>

        {emailOpen && (
          <PayslipEmailDialog
            payslip={p}
            employee={employee}
            settings={settings || {}}
            getPdf={() => pdfRef.current}
            onClose={() => setEmailOpen(false)}
            onSent={(updated) => { setEmailOpen(false); update(updated); }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PayslipEmailDialog({ payslip: p, employee, settings, getPdf, onClose, onSent }) {
  const month = `${MONTHS[(p.month || 1) - 1]} ${p.year}`;
  const company = settings.company_name || 'Drawlead';
  const f = payslipFigures(p);
  const draft = !isFinalPayslip(p);
  const [to, setTo] = useState(employee.email || p.employee_email || p.email || '');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState(`Payslip – ${month} | ${company}`);
  const [message, setMessage] = useState([
    `Dear ${firstNameOf(p.employee_name || employee.name)},`,
    '',
    `Greetings from ${company}!`,
    '',
    `Please find attached your payslip for ${month}.`,
    '',
    `Net pay: ${money(f.net)}`,
    `Salary date: ${fmtSalaryDate(p.salary_date)}`,
    '',
    'If you have any questions about your salary, please reply to this email or contact HR.',
    '',
    'Regards,',
    p.authorized_by || settings.signer_name || 'Vinoth Kumar Babu',
    p.authorized_title || 'CEO & FOUNDER',
    company,
  ].join('\n'));
  const [sending, setSending] = useState(false);

  const send = async () => {
    if (!to.trim()) { toast.error('Enter the employee’s email address'); return; }
    if (draft && !window.confirm('This payslip is not approved yet — the PDF carries a DRAFT mark. Send it anyway?')) return;
    const doc = getPdf();
    if (!doc) { toast.error('The payslip PDF is not ready yet'); return; }
    setSending(true);
    try {
      const pdf = doc.output('datauristring').split(',')[1];
      const { data } = await api.post(`/hr/admin/payslip/${p.payslip_id}/email`, {
        to, cc, subject, message, pdf_base64: pdf, file_name: payslipFileName(p),
      });
      toast.success(`Payslip emailed to ${to}`);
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
      <DialogContent className="max-w-[620px] w-[96vw] max-h-[92vh] overflow-y-auto" data-testid="payslip-email-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Mail className="h-5 w-5 text-[#32b46f]" /> Email payslip</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>To</Label>
            <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="employee@email.com" data-testid="payslip-email-to" />
            {!to && <p className="text-xs text-amber-600 mt-1">No email on file for this employee — please type it.</p>}
          </div>
          <div>
            <Label>CC <span className="text-xs font-normal text-gray-500">(optional, comma separated)</span></Label>
            <Input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="hr@drawlead.com" />
          </div>
          <div>
            <Label>Subject</Label>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </div>
          <div>
            <Label>Message</Label>
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={13} className="text-sm" />
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-gray-200 dark:border-[#27272a] px-3 py-2 text-sm">
            <FileText className="h-4 w-4 text-red-500 shrink-0" />
            <span className="truncate">{payslipFileName(p)}</span>
            <span className="ml-auto text-xs text-gray-500 shrink-0">PDF · attached automatically</span>
          </div>
          {draft && <p className="text-xs text-amber-600">Not approved yet — the attached PDF will show a faint DRAFT mark.</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={sending}>Cancel</Button>
          <Button onClick={send} disabled={sending} className="bg-[#32b46f] hover:bg-[#2a9a5f] text-white" data-testid="payslip-email-send">
            {sending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
            {sending ? 'Sending…' : 'Send email'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ edit details
const n = (v) => (v === '' || v == null ? '' : String(v));
function formFromPayslip(p, employee = {}) {
  const f = payslipFigures(p);
  return {
    employee_name: p.employee_name || employee.name || '',
    employee_id: p.employee_id || employee.employee_id || '',
    department: p.department || employee.department || '',
    designation: p.designation || p.employee_designation || employee.designation || '',
    salary_date: fmtSalaryDate(p.salary_date) === '--' ? '' : fmtSalaryDate(p.salary_date),
    authorized_by: p.authorized_by || 'Vinoth Kumar Babu',
    authorized_title: p.authorized_title || 'CEO & FOUNDER',
    total_working_days: n(f.totalWD), days_absent: n(f.absent), paid_leaves: n(f.paidLeave), extra_days: n(f.extra),
    gross_salary: n(f.gross), net_salary: n(f.net), net_manual: false,
  };
}
const autoNet = (form) => {
  const wd = Number(form.total_working_days) || 0;
  if (!wd) return 0;
  const g = Number(form.gross_salary) || 0;
  return Math.round((g / wd) * (wd - (Number(form.days_absent) || 0) + (Number(form.extra_days) || 0)) * 100) / 100;
};
function formPayload(form) {
  return {
    employee_name: form.employee_name, employee_id: form.employee_id, department: form.department,
    designation: form.designation, salary_date: form.salary_date,
    authorized_by: form.authorized_by, authorized_title: form.authorized_title,
    total_working_days: Number(form.total_working_days) || 0, days_absent: Number(form.days_absent) || 0,
    paid_leaves: Number(form.paid_leaves) || 0, extra_days: Number(form.extra_days) || 0,
    gross_salary: Number(form.gross_salary) || 0,
    net_salary: form.net_manual ? Number(form.net_salary) || 0 : null,
  };
}
/** What the payslip will look like after saving (drives the live preview). */
function previewFromForm(p, form) {
  const body = formPayload(form);
  const wd = body.total_working_days;
  return {
    ...p, ...body, attendance: undefined, calculation: undefined,
    per_day_salary: wd ? body.gross_salary / wd : 0,
    net_salary: form.net_manual ? body.net_salary : autoNet(form),
  };
}

function DetailsForm({ form, setForm, saving, onCancel, onSave }) {
  const set = (k) => (e) => setForm((f) => {
    const next = { ...f, [k]: e.target.value };
    if (k === 'net_salary') next.net_manual = true;
    else if (!next.net_manual) next.net_salary = String(autoNet(next));
    return next;
  });
  const F = ({ k, label, type = 'text', placeholder, span }) => (
    <div className={span ? 'col-span-2' : ''}>
      <Label className="text-xs">{label}</Label>
      <Input type={type} value={form[k]} onChange={set(k)} placeholder={placeholder} className="h-9" min={type === 'number' ? 0 : undefined} step={type === 'number' ? 'any' : undefined} data-testid={`payslip-edit-${k}`} />
    </div>
  );
  return (
    <div className="rounded-lg border border-[#32b46f]/30 bg-[#32b46f]/5 p-3 space-y-3" data-testid="payslip-edit-form">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {F({ k: 'employee_name', label: 'Employee name' })}
        {F({ k: 'employee_id', label: 'Employee ID' })}
        {F({ k: 'department', label: 'Department' })}
        {F({ k: 'salary_date', label: 'Salary date (DD/MM/YYYY)', placeholder: '10/09/2025' })}
        {F({ k: 'total_working_days', label: 'Total working days', type: 'number' })}
        {F({ k: 'days_absent', label: 'Absent', type: 'number' })}
        {F({ k: 'paid_leaves', label: 'Paid leave', type: 'number' })}
        {F({ k: 'extra_days', label: 'Extra days', type: 'number' })}
        {F({ k: 'gross_salary', label: 'Total salary (₹)', type: 'number' })}
        <div>
          <Label className="text-xs">Net pay (₹) {form.net_manual && (
            <button type="button" className="ml-1 text-[#6366f1] underline" onClick={() => setForm((f) => ({ ...f, net_manual: false, net_salary: String(autoNet(f)) }))}>auto</button>
          )}</Label>
          <Input type="number" value={form.net_salary} onChange={set('net_salary')} className="h-9" min={0} step="any" data-testid="payslip-edit-net_salary" />
        </div>
        {F({ k: 'authorized_by', label: 'Authorized by' })}
        {F({ k: 'authorized_title', label: 'Title' })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-gray-500 mr-auto">
          Net pay = per day × (working days − absent + extra days), unless you type it. The preview below updates as you edit.
        </p>
        <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}><X className="h-4 w-4 mr-1" /> Cancel</Button>
        <Button size="sm" onClick={onSave} disabled={saving} className="bg-[#32b46f] hover:bg-[#2a9a5f] text-white" data-testid="payslip-edit-save">
          {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />} Save changes
        </Button>
      </div>
    </div>
  );
}
