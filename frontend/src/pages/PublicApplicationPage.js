import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Checkbox } from '../components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import {
  Loader2, CheckCircle2, FileWarning, Briefcase, Check, ChevronLeft, ChevronRight, UploadCloud, FileText, X, Lock,
} from 'lucide-react';

const API_BASE = `${process.env.REACT_APP_BACKEND_URL}/api`;

// Always light-themed (as PublicFormPage): applicants' OS dark mode must not
// turn inputs white-on-white.
const INPUT = 'h-11 text-[15px] text-gray-900 bg-white border-gray-300 placeholder:text-gray-400 focus-visible:ring-[#6366f1]';
// Short inputs share a row on wider screens; these always take the full width.
const FULL_WIDTH = new Set(['long_text', 'checkbox', 'radio', 'file', 'url']);
const UPLOAD_EXT = ['pdf', 'doc', 'docx'];
const MAX_UPLOAD = 5 * 1024 * 1024;

const isEmpty = (v) => (Array.isArray(v) ? v.length === 0 : v === undefined || v === null || String(v).trim() === '');
const fmtSize = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function clientError(field, value) {
  if (isEmpty(value)) return field.required ? (field.type === 'file' ? 'Please upload a file' : 'This field is required') : '';
  if (field.type === 'file') return '';
  const v = String(value).trim();
  const digits = v.replace(/\D/g, '');
  if (field.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Enter a valid email address';
  if (field.type === 'phone' && (digits.length < 7 || digits.length > 15)) return 'Enter a valid mobile number';
  if (field.type === 'url' && !/^https?:\/\/\S+$/i.test(v)) return 'Enter a full link starting with https://';
  return '';
}

// Section headings split the form into steps; questions before the first
// heading form their own first step.
function buildSteps(fields) {
  const steps = [];
  for (const f of fields) {
    if (f.type === 'section_heading') steps.push({ title: f.label, fields: [] });
    else {
      if (!steps.length) steps.push({ title: 'Your details', fields: [] });
      steps[steps.length - 1].fields.push(f);
    }
  }
  return steps.filter((s) => s.fields.length);
}

function FileField({ token, field, value, onChange, error }) {
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const upload = async (file) => {
    if (!file) return;
    setUploadError('');
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (!UPLOAD_EXT.includes(ext)) { setUploadError('Upload a PDF or Word document (.pdf, .doc, .docx)'); return; }
    if (file.size > MAX_UPLOAD) { setUploadError('The file is larger than 5 MB'); return; }
    setUploading(true);
    try {
      const res = await axios.post(`${API_BASE}/recruitment/public/apply/${token}/upload`, file, {
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      });
      onChange(res.data);
    } catch (e) {
      setUploadError(e.response?.data?.detail || 'Upload failed. Please try again.');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  if (value?.file_id) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-[#6366f1]/30 bg-[#6366f1]/5 p-3">
        <div className="h-10 w-10 rounded-lg bg-white border border-[#6366f1]/20 flex items-center justify-center shrink-0"><FileText className="h-5 w-5 text-[#6366f1]" /></div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-gray-900 truncate">{value.filename}</p>
          <p className="text-xs text-gray-500">{fmtSize(value.size)} · Uploaded</p>
        </div>
        <button type="button" onClick={() => onChange(null)} className="p-2 rounded-lg text-gray-500 hover:bg-white hover:text-gray-900" aria-label="Remove file"><X className="h-4 w-4" /></button>
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); upload(e.dataTransfer.files?.[0]); }}
        disabled={uploading}
        className={`w-full rounded-xl border-2 border-dashed px-4 py-7 text-center transition-colors ${dragOver ? 'border-[#6366f1] bg-[#6366f1]/5' : error || uploadError ? 'border-[#ef4444]/60 bg-red-50/40' : 'border-gray-300 hover:border-[#6366f1] hover:bg-gray-50'}`}
      >
        {uploading ? <Loader2 className="h-7 w-7 mx-auto text-[#6366f1] animate-spin" /> : <UploadCloud className="h-7 w-7 mx-auto text-[#6366f1]" />}
        <p className="mt-2 text-sm font-medium text-gray-900">{uploading ? 'Uploading…' : <>Click to upload <span className="font-normal text-gray-500">or drag and drop</span></>}</p>
        <p className="text-xs text-gray-500 mt-0.5">PDF, DOC or DOCX · up to 5 MB</p>
      </button>
      <input ref={inputRef} type="file" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden" onChange={(e) => upload(e.target.files?.[0])} aria-label={field.label} />
      {uploadError && <p className="text-xs text-[#ef4444] mt-1.5">{uploadError}</p>}
    </>
  );
}

const PublicApplicationPage = () => {
  const { token } = useParams();
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [form, setForm] = useState(null);
  const [answers, setAnswers] = useState({});
  const [errors, setErrors] = useState({});
  const [step, setStep] = useState(0);
  const [website, setWebsite] = useState(''); // honeypot
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const topRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    axios.get(`${API_BASE}/recruitment/public/apply/${token}`)
      .then((res) => { if (!cancelled) { setForm(res.data); document.title = `Apply — ${res.data.title}`; } })
      .catch(() => { if (!cancelled) setNotFound(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [token]);

  const steps = useMemo(() => buildSteps(form?.fields || []), [form]);

  const background = (children) => (
    <div className="min-h-screen bg-[#f5f6fb]">
      <div className="h-56 sm:h-64 bg-gradient-to-br from-[#4338ca] via-[#6366f1] to-[#8b5cf6]" />
      <div className="-mt-44 sm:-mt-52 px-4 pb-12">{children}</div>
    </div>
  );
  const message = (icon, title, text) => background(
    <div className="max-w-md mx-auto bg-white rounded-2xl shadow-xl shadow-indigo-900/10 p-8 text-center">
      {icon}
      <h1 className="text-lg font-semibold text-gray-900 mb-1">{title}</h1>
      <p className="text-sm text-gray-500 leading-relaxed">{text}</p>
    </div>,
  );

  if (loading) {
    return background(<div className="flex justify-center pt-24"><Loader2 className="h-7 w-7 animate-spin text-white" /></div>);
  }
  if (notFound || !form) {
    return message(<FileWarning className="h-10 w-10 text-gray-400 mx-auto mb-3" />, 'Application link not available', 'This link may be incorrect, or the position has been removed.');
  }
  if (submitted) {
    return message(
      <div className="h-14 w-14 rounded-full bg-green-50 flex items-center justify-center mx-auto mb-4"><CheckCircle2 className="h-8 w-8 text-[#22c55e]" /></div>,
      'Application submitted',
      `Thank you for applying for ${form.title}. Our team will review your application and get in touch with you soon.`,
    );
  }

  const current = steps[step] || { title: '', fields: [] };
  const isLast = step === steps.length - 1;

  const setAnswer = (id, value) => {
    setAnswers((prev) => ({ ...prev, [id]: value }));
    setErrors((prev) => (prev[id] ? { ...prev, [id]: undefined } : prev));
  };
  const toggleOption = (id, option, checked) => {
    const list = Array.isArray(answers[id]) ? answers[id] : [];
    setAnswer(id, checked ? [...list, option] : list.filter((o) => o !== option));
  };
  const scrollTop = () => topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const answerValue = (f) => (f.type === 'file' ? answers[f.field_id]?.file_id : answers[f.field_id]);

  const validateStep = (stepFields) => {
    const next = {};
    for (const f of stepFields) {
      const err = clientError(f, answerValue(f));
      if (err) next[f.field_id] = err;
    }
    setErrors((prev) => ({ ...prev, ...next }));
    const first = Object.keys(next)[0];
    if (first) document.getElementById(`field-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return !first;
  };

  const goNext = () => {
    if (!validateStep(current.fields)) return;
    setStep((s) => s + 1);
    scrollTop();
  };
  const goBack = () => { setStep((s) => Math.max(0, s - 1)); scrollTop(); };

  const submit = async (e) => {
    e.preventDefault();
    if (!isLast) { goNext(); return; }
    setSubmitError('');
    if (!validateStep(current.fields)) return;
    setSubmitting(true);
    try {
      const payload = {};
      for (const s of steps) for (const f of s.fields) payload[f.field_id] = answerValue(f);
      await axios.post(`${API_BASE}/recruitment/public/apply/${token}`, { answers: payload, website });
      setSubmitted(true);
      window.scrollTo({ top: 0 });
    } catch (err) {
      const detail = err.response?.data?.detail;
      if (detail && typeof detail === 'object' && detail.errors) {
        setErrors(detail.errors);
        // Jump back to the first step that has a problem.
        const firstBad = steps.findIndex((s) => s.fields.some((f) => detail.errors[f.field_id]));
        if (firstBad >= 0) setStep(firstBad);
        setSubmitError(detail.message || 'Please fix the highlighted fields.');
        scrollTop();
      } else {
        setSubmitError(typeof detail === 'string' ? detail : 'Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderField = (field) => {
    const id = field.field_id;
    const value = answers[id];
    const error = errors[id];
    const errCls = error ? 'border-[#ef4444] focus-visible:ring-[#ef4444]' : '';
    const textInput = (type, extra = {}) => (
      <Input id={id} type={type} value={value || ''} placeholder={field.placeholder} onChange={(e) => setAnswer(id, e.target.value)} className={`${INPUT} ${errCls}`} aria-invalid={!!error} {...extra} />
    );
    return (
      <div key={id} id={`field-${id}`} className={`space-y-1.5 ${FULL_WIDTH.has(field.type) ? 'sm:col-span-2' : ''}`}>
        <label htmlFor={id} className="block text-sm font-medium text-gray-800">
          {field.label}{field.required ? <span className="text-[#ef4444]"> *</span> : <span className="text-gray-400 font-normal"> (optional)</span>}
        </label>
        {field.type === 'short_text' && textInput('text')}
        {field.type === 'email' && textInput('email', { autoComplete: 'email' })}
        {field.type === 'phone' && textInput('tel', { autoComplete: 'tel', inputMode: 'tel' })}
        {field.type === 'url' && textInput('url', { inputMode: 'url' })}
        {field.type === 'number' && textInput('number', { inputMode: 'numeric' })}
        {field.type === 'date' && textInput('date')}
        {field.type === 'long_text' && (
          <Textarea id={id} value={value || ''} placeholder={field.placeholder} rows={3} onChange={(e) => setAnswer(id, e.target.value)} className={`text-[15px] text-gray-900 bg-white border-gray-300 placeholder:text-gray-400 ${errCls}`} />
        )}
        {field.type === 'dropdown' && (
          <Select value={value || ''} onValueChange={(v) => setAnswer(id, v)}>
            <SelectTrigger id={id} className={`${INPUT} ${errCls}`}><SelectValue placeholder="Select an option" /></SelectTrigger>
            <SelectContent>{(field.options || []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {field.type === 'radio' && (
          <RadioGroup value={value || ''} onValueChange={(v) => setAnswer(id, v)} className="grid sm:grid-cols-2 gap-2">
            {(field.options || []).map((o, i) => (
              <label key={o} className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm cursor-pointer transition-colors ${value === o ? 'border-[#6366f1] bg-[#6366f1]/5 text-gray-900' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                <RadioGroupItem value={o} id={`${id}-${i}`} /> {o}
              </label>
            ))}
          </RadioGroup>
        )}
        {field.type === 'checkbox' && (
          <div className="grid sm:grid-cols-2 gap-2">
            {(field.options || []).map((o) => {
              const checked = Array.isArray(value) && value.includes(o);
              return (
                <label key={o} className={`flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm cursor-pointer transition-colors ${checked ? 'border-[#6366f1] bg-[#6366f1]/5 text-gray-900' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                  <Checkbox checked={checked} onCheckedChange={(c) => toggleOption(id, o, !!c)} /> {o}
                </label>
              );
            })}
          </div>
        )}
        {field.type === 'file' && <FileField token={token} field={field} value={value} onChange={(v) => setAnswer(id, v)} error={error} />}
        {error && <p className="text-xs text-[#ef4444]">{error}</p>}
      </div>
    );
  };

  return background(
    <div className="max-w-2xl mx-auto" ref={topRef}>
      {/* Header on the coloured band */}
      <div className="text-white mb-6 sm:mb-8 px-1">
        <div className="flex items-center gap-3">
          <div className="h-12 w-12 rounded-xl bg-white/15 ring-1 ring-white/25 flex items-center justify-center shrink-0"><Briefcase className="h-6 w-6" /></div>
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.14em] text-white/70">Drawlead · Careers</p>
            <h1 className="text-2xl sm:text-3xl font-semibold leading-tight truncate">{form.title}</h1>
          </div>
        </div>
        {form.department && <span className="inline-block mt-3 rounded-full bg-white/15 ring-1 ring-white/25 px-3 py-0.5 text-xs">{form.department}</span>}
      </div>

      <div className="bg-white rounded-2xl shadow-xl shadow-indigo-900/10 overflow-hidden">
        {(form.description || form.intro) && (
          <div className="px-6 sm:px-8 pt-6 pb-5 border-b border-gray-100 space-y-2">
            {form.description && <p className="text-sm text-gray-600 whitespace-pre-line leading-relaxed">{form.description}</p>}
            {form.intro && <p className="text-sm text-gray-600 whitespace-pre-line leading-relaxed">{form.intro}</p>}
          </div>
        )}

        {!form.accepting ? (
          <div className="p-6 sm:p-8">
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">This position is no longer accepting applications.</div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate>
            {/* Stepper */}
            {steps.length > 1 && (
              <div className="px-6 sm:px-8 pt-6">
                <ol className="flex items-center">
                  {steps.map((s, i) => {
                    const done = i < step;
                    const active = i === step;
                    return (
                      <li key={s.title + i} className={`flex items-center ${i < steps.length - 1 ? 'flex-1' : ''}`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`h-8 w-8 rounded-full flex items-center justify-center text-sm font-semibold shrink-0 transition-colors ${done ? 'bg-[#6366f1] text-white' : active ? 'bg-[#6366f1] text-white ring-4 ring-[#6366f1]/15' : 'bg-gray-100 text-gray-500'}`}>
                            {done ? <Check className="h-4 w-4" /> : i + 1}
                          </span>
                          <span className={`hidden sm:block text-sm truncate ${active ? 'font-semibold text-gray-900' : done ? 'text-gray-700' : 'text-gray-400'}`}>{s.title}</span>
                        </div>
                        {i < steps.length - 1 && <div className={`flex-1 h-0.5 mx-3 rounded ${done ? 'bg-[#6366f1]' : 'bg-gray-200'}`} />}
                      </li>
                    );
                  })}
                </ol>
                <p className="sm:hidden text-xs text-gray-500 mt-3">Step {step + 1} of {steps.length}</p>
              </div>
            )}

            <div className="px-6 sm:px-8 pt-6 pb-2">
              <h2 className="text-lg font-semibold text-gray-900">{current.title}</h2>
              <p className="text-sm text-gray-500 mt-0.5">Fields marked <span className="text-[#ef4444]">*</span> are required.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-5 mt-6">
                {current.fields.map(renderField)}
              </div>
              {/* Honeypot: hidden from people, bots fill it in. */}
              <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
              {submitError && <p className="mt-5 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-[#b91c1c]">{submitError}</p>}
            </div>

            <div className="px-6 sm:px-8 py-5 mt-4 border-t border-gray-100 bg-gray-50/60 flex items-center justify-between gap-3">
              {step > 0 ? (
                <button type="button" onClick={goBack} className="inline-flex items-center gap-1 h-11 px-4 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50">
                  <ChevronLeft className="h-4 w-4" /> Back
                </button>
              ) : <span />}
              <button type="submit" disabled={submitting} className="inline-flex items-center justify-center gap-1 h-11 min-w-[150px] px-5 rounded-lg bg-[#6366f1] text-sm font-semibold text-white shadow-sm hover:bg-[#4f46e5] disabled:opacity-60">
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : isLast ? 'Submit application' : <>Next <ChevronRight className="h-4 w-4" /></>}
              </button>
            </div>
          </form>
        )}
      </div>

      <p className="flex items-center justify-center gap-1.5 text-xs text-gray-400 mt-6">
        <Lock className="h-3 w-3" /> Your details are shared only with Drawlead's hiring team.
      </p>
    </div>,
  );
};

export default PublicApplicationPage;
