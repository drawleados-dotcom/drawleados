import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import axios from 'axios';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Label } from '../components/ui/label';
import { Checkbox } from '../components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '../components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Loader2, CheckCircle2, FileWarning, Briefcase } from 'lucide-react';

const API_BASE = `${process.env.REACT_APP_BACKEND_URL}/api`;

// Always light-themed (same reason as PublicFormPage): applicants' OS dark
// mode must not turn inputs white-on-white.
const FIELD_CLASS = 'text-gray-900 bg-white placeholder:text-gray-400';

const isEmpty = (v) => (Array.isArray(v) ? v.length === 0 : v === undefined || v === null || String(v).trim() === '');

function clientError(field, value) {
  if (isEmpty(value)) return field.required ? 'This field is required' : '';
  const v = String(value).trim();
  if (field.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return 'Enter a valid email address';
  if (field.type === 'phone' && !(v.replace(/\D/g, '').length >= 7 && v.replace(/\D/g, '').length <= 15)) return 'Enter a valid mobile number';
  if (field.type === 'url' && !/^https?:\/\/\S+$/i.test(v)) return 'Enter a full link starting with https://';
  return '';
}

const PublicApplicationPage = () => {
  const { token } = useParams();
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [form, setForm] = useState(null);
  const [answers, setAnswers] = useState({});
  const [errors, setErrors] = useState({});
  const [website, setWebsite] = useState(''); // honeypot
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    let cancelled = false;
    axios.get(`${API_BASE}/recruitment/public/apply/${token}`)
      .then((res) => { if (!cancelled) { setForm(res.data); document.title = `Apply — ${res.data.title}`; } })
      .catch(() => { if (!cancelled) setNotFound(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [token]);

  const shell = (children) => (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
      <div className="bg-white border border-gray-200 rounded-xl p-8 max-w-md w-full text-center">{children}</div>
    </div>
  );

  if (loading) {
    return <div className="min-h-screen bg-gray-50 flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#6366f1]" /></div>;
  }
  if (notFound || !form) {
    return shell(<>
      <FileWarning className="h-8 w-8 text-gray-400 mx-auto mb-3" />
      <p className="text-gray-900 font-medium mb-1">Application link not available</p>
      <p className="text-sm text-gray-500">This link may be incorrect, or the position has been removed.</p>
    </>);
  }
  if (submitted) {
    return shell(<>
      <CheckCircle2 className="h-10 w-10 text-[#22c55e] mx-auto mb-3" />
      <p className="text-gray-900 font-medium mb-1">Application submitted</p>
      <p className="text-sm text-gray-500">Thank you for applying for {form.title}. Our team will review your application and get in touch.</p>
    </>);
  }

  const fields = form.fields || [];

  const setAnswer = (id, value) => {
    setAnswers((prev) => ({ ...prev, [id]: value }));
    setErrors((prev) => (prev[id] ? { ...prev, [id]: undefined } : prev));
  };
  const toggleOption = (id, option, checked) => {
    const current = Array.isArray(answers[id]) ? answers[id] : [];
    setAnswer(id, checked ? [...current, option] : current.filter((o) => o !== option));
  };

  const submit = async (e) => {
    e.preventDefault();
    setSubmitError('');
    const nextErrors = {};
    for (const f of fields) {
      if (f.type === 'section_heading') continue;
      const err = clientError(f, answers[f.field_id]);
      if (err) nextErrors[f.field_id] = err;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) {
      document.getElementById(`field-${Object.keys(nextErrors)[0]}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setSubmitting(true);
    try {
      await axios.post(`${API_BASE}/recruitment/public/apply/${token}`, { answers, website });
      setSubmitted(true);
      window.scrollTo({ top: 0 });
    } catch (err) {
      const detail = err.response?.data?.detail;
      if (detail && typeof detail === 'object' && detail.errors) {
        setErrors(detail.errors);
        setSubmitError(detail.message || 'Please fix the highlighted fields.');
      } else {
        setSubmitError(typeof detail === 'string' ? detail : 'Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderField = (field) => {
    if (field.type === 'section_heading') {
      return <h2 key={field.field_id} className="text-base font-semibold text-gray-900 pt-4 border-t border-gray-100 first:border-0 first:pt-0">{field.label}</h2>;
    }
    const id = field.field_id;
    const value = answers[id];
    const error = errors[id];
    const textInput = (type) => (
      <Input type={type} value={value || ''} placeholder={field.placeholder} onChange={(e) => setAnswer(id, e.target.value)} className={FIELD_CLASS} />
    );
    return (
      <div key={id} id={`field-${id}`} className="space-y-1.5">
        <Label className="text-sm text-gray-800">{field.label}{field.required && <span className="text-[#ef4444]"> *</span>}</Label>
        {field.type === 'short_text' && textInput('text')}
        {field.type === 'email' && textInput('email')}
        {field.type === 'phone' && textInput('tel')}
        {field.type === 'url' && textInput('url')}
        {field.type === 'number' && textInput('number')}
        {field.type === 'date' && textInput('date')}
        {field.type === 'long_text' && (
          <Textarea value={value || ''} placeholder={field.placeholder} rows={3} onChange={(e) => setAnswer(id, e.target.value)} className={FIELD_CLASS} />
        )}
        {field.type === 'dropdown' && (
          <Select value={value || ''} onValueChange={(v) => setAnswer(id, v)}>
            <SelectTrigger className={FIELD_CLASS}><SelectValue placeholder="Select an option" /></SelectTrigger>
            <SelectContent>{(field.options || []).map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {field.type === 'radio' && (
          <RadioGroup value={value || ''} onValueChange={(v) => setAnswer(id, v)}>
            {(field.options || []).map((o, i) => (
              <label key={o} className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                <RadioGroupItem value={o} id={`${id}-${i}`} /> {o}
              </label>
            ))}
          </RadioGroup>
        )}
        {field.type === 'checkbox' && (
          <div className="space-y-1.5">
            {(field.options || []).map((o) => (
              <label key={o} className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                <Checkbox checked={Array.isArray(value) && value.includes(o)} onCheckedChange={(c) => toggleOption(id, o, !!c)} /> {o}
              </label>
            ))}
          </div>
        )}
        {error && <p className="text-xs text-[#ef4444]">{error}</p>}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-gray-50 py-10 px-4">
      <div className="max-w-xl mx-auto">
        <div className="bg-white border border-gray-200 rounded-xl p-6 md:p-8">
          <div className="flex items-start gap-3 mb-4">
            <div className="h-10 w-10 rounded-lg bg-[#6366f1]/10 flex items-center justify-center shrink-0"><Briefcase className="h-5 w-5 text-[#6366f1]" /></div>
            <div>
              <p className="text-xs uppercase tracking-wide text-gray-400">Job application</p>
              <h1 className="text-xl font-semibold text-gray-900">{form.title}</h1>
              {form.department && <p className="text-sm text-gray-500">{form.department}</p>}
            </div>
          </div>
          {form.description && <p className="text-sm text-gray-600 whitespace-pre-line mb-3">{form.description}</p>}
          {form.intro && <p className="text-sm text-gray-600 whitespace-pre-line mb-3">{form.intro}</p>}

          {!form.accepting ? (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">
              This position is no longer accepting applications.
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-5 mt-6">
              {fields.map(renderField)}
              {/* Honeypot: hidden from people, bots fill it in. */}
              <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
              {submitError && <p className="text-sm text-[#ef4444]">{submitError}</p>}
              <Button type="submit" disabled={submitting} className="w-full bg-[#6366f1] hover:bg-[#4f46e5] text-white">
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Submit application'}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default PublicApplicationPage;
