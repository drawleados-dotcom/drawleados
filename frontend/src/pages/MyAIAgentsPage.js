import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  BarChart3, Sparkles, ListTodo, Building2, FileText, Settings as SettingsIcon, Copy, Check, X, Pencil, Plus,
  ExternalLink, Loader2, Linkedin, Trash2, AlertTriangle, MessageSquareReply, Search,
} from 'lucide-react';
import Layout from '../components/Layout';
import api from '../utils/api';
import Analytics from '../components/aiAgents/Analytics';
import ContentCalendar from '../components/aiAgents/ContentCalendar';
import { copyText, errorText, when, useStyles, PRIMARY, Tag, Empty } from '../components/aiAgents/shared';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { Switch } from '../components/ui/switch';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../components/ui/dialog';

const TABS = [
  { key: 'today', label: 'Today', icon: ListTodo },
  { key: 'prospects', label: 'Prospects', icon: Building2 },
  { key: 'posts', label: 'LinkedIn Posts', icon: FileText },
  { key: 'analytics', label: 'Analytics', icon: BarChart3 },
  { key: 'settings', label: 'Settings', icon: SettingsIcon },
];
const STAGES = ['New', 'Researched', 'Drafted', 'Contacted', 'Replied', 'Booked', 'Not fit', 'Opted out'];
const STAGE_COLOR = {
  New: '#71717a', Researched: '#3b82f6', Drafted: '#8b5cf6', Contacted: '#d97706',
  Replied: '#0d9488', Booked: '#16a34a', 'Not fit': '#71717a', 'Opted out': '#dc2626',
};
const KIND = {
  connect_note: { label: 'Connection note', max: 300 },
  message: { label: 'Message', max: 1900 },
  comment: { label: 'Comment', max: 1200 },
  reply: { label: 'Reply', max: 1900 },
};
const LINKEDIN_ERRORS = {
  denied: 'LinkedIn sign-in was cancelled',
  invalid_state: 'The sign-in link expired. Please try again.',
};

// ============== DRAFT (used in Today and in the company window) ==============

const DraftCard = ({ draft, prospectId, linkedinUrl, header, onChanged }) => {
  const s = useStyles();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  const kind = KIND[draft.kind] || KIND.message;
  const base = `/ai-agents/prospects/${prospectId}/messages/${draft.message_id}`;

  const act = async (call, done) => {
    setBusy(true);
    try {
      const res = await call();
      toast.success(done);
      setEditing(false);
      onChanged?.(res.data);
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`rounded-xl border p-4 ${s.card}`} data-testid={`draft-${draft.message_id}`}>
      {header}
      <p className={`text-xs font-medium mb-1 ${s.muted}`}>{kind.label}</p>
      {draft.context && <p className={`text-xs mb-2 p-2 rounded ${s.soft} ${s.muted}`}>On their post: {draft.context}</p>}
      {editing ? (
        <>
          <Textarea aria-label={`Edit ${kind.label}`} value={body} onChange={(e) => setBody(e.target.value)} rows={6} className={s.input} />
          <p className={`text-xs mt-1 ${body.length > kind.max ? 'text-red-500' : s.muted}`}>{body.length} / {kind.max}</p>
        </>
      ) : (
        <p className={`text-sm whitespace-pre-wrap break-words ${s.text}`}>{draft.body}</p>
      )}
      <div className="flex flex-wrap gap-2 mt-3">
        {editing ? (
          <>
            <Button size="sm" className={PRIMARY} disabled={busy || !body.trim() || body.length > kind.max}
              onClick={() => act(() => api.put(base, { body }), 'Saved')}>Save</Button>
            <Button size="sm" variant="outline" className={s.outline} onClick={() => { setBody(draft.body); setEditing(false); }}>Cancel</Button>
          </>
        ) : (
          <>
            <Button size="sm" className={PRIMARY} onClick={() => copyText(draft.body)}><Copy className="h-4 w-4 mr-1.5" />Copy</Button>
            {linkedinUrl && (
              <Button size="sm" variant="outline" className={s.outline} asChild>
                <a href={linkedinUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4 mr-1.5" />Open LinkedIn</a>
              </Button>
            )}
            <Button size="sm" variant="outline" className={s.outline} disabled={busy}
              onClick={() => act(() => api.post(`${base}/sent`), 'Marked as sent')}><Check className="h-4 w-4 mr-1.5" />Mark as sent</Button>
            <Button size="sm" variant="outline" className={s.outline} onClick={() => { setBody(draft.body); setEditing(true); }}><Pencil className="h-4 w-4 mr-1.5" />Edit</Button>
            <Button size="sm" variant="outline" className={s.outline} disabled={busy}
              onClick={() => act(() => api.post(`${base}/reject`), 'Draft rejected')}><X className="h-4 w-4 mr-1.5" />Reject</Button>
          </>
        )}
      </div>
    </div>
  );
};

// ============== TODAY ==============

const TodayTab = ({ data, reload, openProspect, goTo }) => {
  const s = useStyles();
  const stats = [
    ['Companies', Object.values(data.counts).reduce((a, b) => a + b, 0)],
    ['Contacted', data.contacted],
    ['Replied', data.replied],
    ['Reply rate', data.contacted ? `${Math.round((data.replied / data.contacted) * 100)}%` : '–'],
    ['Booked', data.counts.Booked || 0],
  ];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {stats.map(([label, value]) => (
          <div key={label} className={`rounded-xl border p-4 ${s.card}`}>
            <p className={`text-xs ${s.muted}`}>{label}</p>
            <p className={`text-2xl font-semibold tabular-nums ${s.text}`}>{value}</p>
          </div>
        ))}
      </div>

      {(data.posts_to_review > 0 || data.posts_problem > 0) && (
        <button type="button" onClick={() => goTo('posts')} className={`w-full text-left rounded-xl border p-4 text-sm ${s.card} ${s.text}`}>
          {data.posts_problem > 0 && <span className="text-red-500 font-medium">{data.posts_problem} post(s) need attention. </span>}
          {data.posts_to_review > 0 && <span>{data.posts_to_review} post(s) waiting for your approval. </span>}
          <span className="text-[#6366f1] font-medium">Open posts</span>
        </button>
      )}

      {data.comments_waiting > 0 && (
        <button type="button" onClick={() => goTo('posts', data.comments_month)} className={`w-full text-left rounded-xl border p-4 text-sm ${s.card} ${s.text}`}>
          <span>{data.comments_waiting} {data.comments_waiting === 1 ? 'comment is' : 'comments are'} waiting for your reply on LinkedIn. </span>
          <span className="text-[#6366f1] font-medium">Open posts</span>
        </button>
      )}

      <div>
        <h2 className={`text-base font-semibold mb-3 ${s.text}`}>To send on LinkedIn ({data.actions.length})</h2>
        {data.actions.length === 0 ? (
          <Empty title="Nothing to send right now">New drafts from Claude show up here for you to check and send.</Empty>
        ) : (
          <div className="grid lg:grid-cols-2 gap-4">
            {data.actions.map((a) => (
              <DraftCard key={a.message_id} draft={a} prospectId={a.prospect_id} linkedinUrl={a.linkedin_url} onChanged={reload}
                header={(
                  <button type="button" className="text-left mb-2 block" onClick={() => openProspect(a.prospect_id)}>
                    <span className={`text-sm font-semibold hover:underline ${s.text}`}>{a.contact_name || a.company}</span>
                    <span className={`block text-xs ${s.muted}`}>
                      {[a.contact_name && a.contact_title, a.contact_name && a.company, a.country, a.score != null && `Score ${a.score}`].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                )} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

// ============== PROSPECTS ==============

const NEW_COMPANY = [
  ['company', 'Company name *'], ['website', 'Website *'], ['country', 'Country'], ['industry', 'Industry'],
  ['contact_name', 'Contact person'], ['contact_title', 'Their role'], ['linkedin_url', 'LinkedIn link'],
];

const AddProspect = ({ open, onClose, onAdded }) => {
  const s = useStyles();
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.post('/ai-agents/prospects', form);
      toast.success('Company added');
      setForm({});
      onAdded(res.data.prospect_id);
    } catch (err) {
      toast.error(errorText(err, 'Could not add the company'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-h-[90vh] overflow-y-auto`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>Add a company</DialogTitle></DialogHeader>
        <form onSubmit={save} className="space-y-3">
          {NEW_COMPANY.map(([key, label]) => (
            <label key={key} className="block text-sm">{label}
              <Input className={`mt-1 ${s.input}`} value={form[key] || ''} required={label.endsWith('*')}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            </label>
          ))}
          <DialogFooter><Button type="submit" className={PRIMARY} disabled={busy}>Add company</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const ProspectWindow = ({ id, onClose, onChanged }) => {
  const s = useStyles();
  const [p, setP] = useState(null);
  const [inbound, setInbound] = useState('');
  const [draft, setDraft] = useState({ kind: 'message', body: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setP(null);
    setInbound('');
    setDraft({ kind: 'message', body: '' });
    if (id) {
      api.get(`/ai-agents/prospects/${id}`).then((r) => live && setP(r.data)).catch((e) => {
        if (live) { toast.error(errorText(e, 'Could not open this company')); onClose(); }
      });
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const update = (data) => { setP(data); onChanged(); };
  const act = async (call, done) => {
    setBusy(true);
    try {
      update((await call()).data);
      toast.success(done);
      return true;
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Please try again.'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const setStage = (stage) => {
    if (stage === 'Opted out' && !window.confirm(`Mark ${p.company} as opted out? This is permanent: they can never be contacted from here again.`)) return;
    act(() => api.patch(`/ai-agents/prospects/${id}`, { stage }), `Moved to ${stage}`);
  };
  const remove = async () => {
    if (!window.confirm(`Delete ${p.company} and its conversation?`)) return;
    try {
      await api.delete(`/ai-agents/prospects/${id}`);
      toast.success('Deleted');
      onChanged();
      onClose();
    } catch (e) {
      toast.error(errorText(e, 'Could not delete'));
    }
  };

  const closed = p && (p.stage === 'Not fit' || p.stage === 'Opted out');
  const heading = `text-sm font-semibold mb-2 ${s.text}`;
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-3xl max-h-[90vh] overflow-y-auto`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{p?.company || 'Loading'}</DialogTitle></DialogHeader>
        {!p ? <Loader2 className="h-6 w-6 animate-spin mx-auto my-10" /> : (
          <div className="space-y-6 min-w-0">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <select aria-label="Stage" value={p.stage} disabled={busy || p.stage === 'Opted out'} onChange={(e) => setStage(e.target.value)}
                className={`rounded-md border px-2 py-1.5 text-sm ${s.input}`}>
                {STAGES.map((x) => <option key={x}>{x}</option>)}
              </select>
              <a href={p.website} target="_blank" rel="noopener noreferrer" className="text-[#6366f1] hover:underline">{p.domain}</a>
              {p.linkedin_url && <a href={p.linkedin_url} target="_blank" rel="noopener noreferrer" className="text-[#6366f1] hover:underline">LinkedIn</a>}
              {p.stage !== 'Opted out' && (
                <button type="button" onClick={remove} className="ml-auto text-red-500 inline-flex items-center gap-1"><Trash2 className="h-4 w-4" />Delete</button>
              )}
            </div>
            <p className={`text-sm ${s.muted}`}>
              {[p.contact_name && [p.contact_name, p.contact_title].filter(Boolean).join(', '), p.country, p.industry, `Size: ${p.company_size}`, p.public_email].filter(Boolean).join(' · ')}
            </p>

            {p.score != null && (
              <section>
                <h3 className={heading}>Fit score: {p.score} / 100</h3>
                <p className="text-sm whitespace-pre-wrap">{p.score_reasons}</p>
              </section>
            )}
            {p.problems.length > 0 && (
              <section>
                <h3 className={heading}>Problems we may solve</h3>
                <ul className="list-disc pl-5 text-sm space-y-1">{p.problems.map((x) => <li key={x}>{x}</li>)}</ul>
              </section>
            )}
            {p.facts.length > 0 && (
              <section>
                <h3 className={heading}>Facts and sources</h3>
                <ul className="list-disc pl-5 text-sm space-y-1">
                  {p.facts.map((f, i) => (
                    <li key={i}>{f.fact} <a href={f.source_url} target="_blank" rel="noopener noreferrer" className="text-[#6366f1] hover:underline">Source</a></li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h3 className={heading}>Conversation</h3>
              <div className="space-y-3">
                {p.messages.filter((m) => m.status !== 'rejected').length === 0 && <p className={`text-sm ${s.muted}`}>No messages yet.</p>}
                {p.messages.filter((m) => m.status !== 'rejected').map((m) => (m.status === 'draft' ? (
                  <DraftCard key={m.message_id} draft={m} prospectId={id} linkedinUrl={p.linkedin_url} onChanged={update} />
                ) : (
                  <div key={m.message_id} className={`rounded-xl p-3 text-sm ${s.soft} ${m.direction === 'in' ? 'mr-8' : 'ml-8'}`}>
                    <p className={`text-xs mb-1 ${s.muted}`}>{m.direction === 'in' ? 'They wrote' : `You sent (${KIND[m.kind]?.label})`} · {when(m.sent_at || m.created_at)}</p>
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                  </div>
                )))}
              </div>
            </section>

            {!closed && (
              <section className="grid md:grid-cols-2 gap-4">
                <div>
                  <h3 className={heading}>Paste their reply</h3>
                  <Textarea aria-label="Their reply" rows={4} className={s.input} value={inbound} onChange={(e) => setInbound(e.target.value)} />
                  <Button size="sm" className={`mt-2 ${PRIMARY}`} disabled={busy || !inbound.trim()}
                    onClick={async () => { if (await act(() => api.post(`/ai-agents/prospects/${id}/inbound`, { body: inbound }), 'Reply saved')) setInbound(''); }}>
                    <MessageSquareReply className="h-4 w-4 mr-1.5" />Save reply
                  </Button>
                </div>
                <div>
                  <h3 className={heading}>Write your own draft</h3>
                  <Textarea aria-label="Your draft" rows={4} className={s.input} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
                  <div className="flex gap-2 mt-2">
                    <select aria-label="Draft type" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                      className={`rounded-md border px-2 text-sm ${s.input}`}>
                      {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                    </select>
                    <Button size="sm" className={PRIMARY} disabled={busy || !draft.body.trim() || draft.body.length > KIND[draft.kind].max}
                      onClick={async () => { if (await act(() => api.post(`/ai-agents/prospects/${id}/messages`, draft), 'Draft saved')) setDraft({ ...draft, body: '' }); }}>Save draft</Button>
                  </div>
                </div>
              </section>
            )}
            <p className={`text-xs ${s.muted}`}>Their booking link: <button type="button" className="underline break-all" onClick={() => copyText(p.booking_link)}>{p.booking_link}</button></p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

const ProspectsTab = ({ counts, openProspect, version }) => {
  const s = useStyles();
  const [rows, setRows] = useState(null);
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api.get('/ai-agents/prospects', { params: { stage, search } })
        .then((r) => live && setRows(r.data))
        .catch((e) => { if (live) { setRows([]); toast.error(errorText(e, 'Could not load companies')); } });
    }, search ? 300 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [stage, search, version]);

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {['', ...STAGES].map((x) => (
          <button key={x || 'all'} type="button" onClick={() => setStage(x)} aria-pressed={stage === x}
            className={`text-sm px-3 py-1.5 rounded-full border ${stage === x ? 'bg-[#6366f1] border-[#6366f1] text-white' : `${s.border} ${s.muted}`}`}>
            {x || 'All'} <span className="tabular-nums">{x ? counts[x] || 0 : total}</span>
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <div className="relative flex-1 max-w-md">
          <Search className={`h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 ${s.muted}`} />
          <Input aria-label="Search companies" placeholder="Search company, country, industry" className={`pl-9 ${s.input}`} value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Button className={PRIMARY} onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1.5" />Add company</Button>
      </div>
      {rows === null ? <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} /> : rows.length === 0 ? (
        <Empty title="No companies here">{total ? 'Try another stage or search.' : 'Ask Claude to find companies, or add one yourself.'}</Empty>
      ) : (
        <div className={`rounded-xl border overflow-x-auto ${s.card}`}>
          <table className="w-full text-sm">
            <thead><tr className={`text-left text-xs ${s.muted}`}>
              {['Company', 'Contact', 'Country', 'Score', 'Stage', 'Added'].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.prospect_id} className={`border-t ${s.border}`}>
                  <td className="px-4 py-3">
                    <button type="button" className={`font-medium text-left hover:underline ${s.text}`} onClick={() => openProspect(r.prospect_id)}>{r.company}</button>
                    <span className={`block text-xs ${s.muted}`}>{r.domain}</span>
                  </td>
                  <td className={`px-4 py-3 ${s.muted}`}>{r.contact_name || '–'}{r.contact_title && <span className="block text-xs">{r.contact_title}</span>}</td>
                  <td className={`px-4 py-3 ${s.muted}`}>{r.country || '–'}</td>
                  <td className={`px-4 py-3 tabular-nums ${s.text}`}>{r.score ?? '–'}</td>
                  <td className="px-4 py-3"><Tag color={STAGE_COLOR[r.stage]}>{r.stage}</Tag></td>
                  <td className={`px-4 py-3 whitespace-nowrap ${s.muted}`}>{new Date(r.created_at).toLocaleDateString([], { day: 'numeric', month: 'short' })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddProspect open={adding} onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); openProspect(id, true); }} />
    </div>
  );
};

// ============== SETTINGS ==============

// A list the owner can add to, edit and remove from.
const ListEditor = ({ label, hint, items, onChange, placeholder, multiline }) => {
  const s = useStyles();
  const [text, setText] = useState('');
  const add = () => {
    const v = text.trim();
    if (v && !items.includes(v)) onChange([...items, v]);
    setText('');
  };
  const Field = multiline ? Textarea : Input;
  return (
    <div>
      <p className={`text-sm font-medium ${s.text}`}>{label}</p>
      {hint && <p className={`text-xs ${s.muted}`}>{hint}</p>}
      <div className={`mt-2 gap-2 ${multiline ? 'grid' : 'grid sm:grid-cols-2'}`}>
        {items.map((item, i) => (
          <div key={i} className="flex gap-1 items-start">
            <Field aria-label={`${label} ${i + 1}`} value={item} rows={multiline ? 2 : undefined} className={s.input}
              onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${item || 'entry'}`} className={`shrink-0 ${s.muted}`}
              onClick={() => onChange(items.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
          </div>
        ))}
      </div>
      <div className="flex gap-2 mt-2">
        <Input aria-label={`Add to ${label}`} placeholder={placeholder} value={text} className={s.input} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button type="button" variant="outline" className={s.outline} onClick={add} disabled={!text.trim()}><Plus className="h-4 w-4 mr-1" />Add</Button>
      </div>
    </div>
  );
};

const SettingsTab = ({ linkedin, onChanged }) => {
  const s = useStyles();
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get('/ai-agents/settings').then((r) => setForm(r.data)).catch((e) => toast.error(errorText(e, 'Could not load settings')));
  }, []);
  if (!form) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;

  const set = (k) => (v) => setForm({ ...form, [k]: v });
  const save = async (data, done) => {
    setBusy(true);
    try {
      const res = await api.put('/ai-agents/settings', data);
      toast.success(done);
      onChanged();
      return res.data;
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
      return null;
    } finally {
      setBusy(false);
    }
  };
  // The switches save at once and leave unsaved text below alone.
  const toggle = async (key, value, done) => {
    if (key === 'live_posting' && value && !window.confirm('Turn on live posting? Posts you approve will really go out on your LinkedIn profile.')) return;
    const saved = await save({ [key]: value }, done);
    if (saved) setForm((f) => ({ ...f, [key]: saved[key], test_mode: saved.test_mode }));
  };
  const saveAll = async () => {
    const { agents_enabled, live_posting, test_mode, ...rest } = form;
    const saved = await save({ ...rest, daily_prospect_limit: Number(rest.daily_prospect_limit) || 0, daily_ai_limit_usd: Number(rest.daily_ai_limit_usd) || 0 }, 'Settings saved');
    if (saved) setForm(saved);
  };
  const connect = async () => {
    try {
      const res = await api.get('/oauth/linkedin/connect', { params: { return_to: 'my-ai-agents' } });
      window.location.href = res.data.authorization_url;
    } catch (e) {
      toast.error(errorText(e, 'Could not start the LinkedIn sign-in'));
    }
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect LinkedIn? Scheduled posts cannot go out until you connect again.')) return;
    try {
      await api.post('/oauth/linkedin/disconnect');
      toast.success('LinkedIn disconnected');
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not disconnect'));
    }
  };

  const box = `rounded-xl border p-5 space-y-5 ${s.card}`;
  const field = (key, label, extra = {}) => (
    <label className={`block text-sm font-medium ${s.text}`}>{label}
      <Input className={`mt-1 font-normal ${s.input}`} value={form[key]} onChange={(e) => set(key)(e.target.value)} {...extra} />
    </label>
  );
  const area = (key, label) => (
    <label className={`block text-sm font-medium ${s.text}`}>{label}
      <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form[key]} onChange={(e) => set(key)(e.target.value)} />
    </label>
  );
  return (
    <div className="space-y-5 max-w-3xl">
      <div className={box}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className={`text-sm font-medium ${s.text}`}>LinkedIn account</p>
            <p className={`text-sm ${s.muted}`}>{linkedin.connected ? `Connected as ${linkedin.name} until ${when(linkedin.expires_at)}` : 'Not connected'}</p>
          </div>
          <div className="flex gap-2">
            {linkedin.connected && <Button variant="outline" className={s.outline} onClick={disconnect}>Disconnect</Button>}
            <Button className={PRIMARY} onClick={connect}><Linkedin className="h-4 w-4 mr-1.5" />{linkedin.connected ? 'Reconnect' : 'Connect LinkedIn'}</Button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p id="live-posting" className={`text-sm font-medium ${s.text}`}>Live posting</p>
            <p className={`text-sm ${s.muted}`}>Off means test mode: approved posts do not reach LinkedIn.</p>
            {form.live_posting && form.test_mode && <p className="text-sm text-red-500">The server is holding everything in test mode.</p>}
          </div>
          <Switch aria-labelledby="live-posting" checked={form.live_posting} disabled={busy} onCheckedChange={(v) => toggle('live_posting', v, v ? 'Live posting is on' : 'Test mode is on')} />
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p id="agents-on" className={`text-sm font-medium ${s.text}`}>Agents</p>
            <p className={`text-sm ${s.muted}`}>Off means Claude cannot add companies or drafts.</p>
          </div>
          <Switch aria-labelledby="agents-on" checked={form.agents_enabled} disabled={busy} onCheckedChange={(v) => toggle('agents_enabled', v, v ? 'Agents are on' : 'Agents are off')} />
        </div>
      </div>

      <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>What we sell and to whom</h2>
        <ListEditor label="Services" items={form.services} onChange={set('services')} placeholder="Add a service" />
        {area('business_info', 'About the business')}
        <ListEditor label="Target industries" items={form.industries} onChange={set('industries')} placeholder="Add an industry" />
        {field('company_size', 'Target company size')}
        <ListEditor label="Countries" items={form.countries} onChange={set('countries')} placeholder="Add a country" />
        <ListEditor multiline label="Client results" hint="Only real results you can stand behind. If this is empty, Claude makes no claims about results."
          items={form.proof_points} onChange={set('proof_points')} placeholder="Add a client result" />
      </div>

      <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>LinkedIn posts</h2>
        <ListEditor label="Posting times" hint="India time, 24-hour, such as 09:30. Two times means two posts a day."
          items={form.post_times} onChange={set('post_times')} placeholder="Add a time" />
        {area('content_plan', 'What to post about')}
      </div>

      <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>How the agents work</h2>
        {area('voice', 'Writing style')}
        {field('daily_prospect_limit', 'New companies per day', { type: 'number', min: 1, max: 100 })}
        {field('daily_ai_limit_usd', 'AI spending limit per day, in US dollars (for comment replies written in the app; 0 turns it off)', { type: 'number', min: 0, max: 50, step: 0.5 })}
        {field('booking_url', 'Booking link')}
        {field('alert_email', 'Send alerts to', { type: 'email', placeholder: 'Empty: your login email' })}
      </div>
      <Button className={PRIMARY} disabled={busy} onClick={saveAll}>Save settings</Button>
    </div>
  );
};

// ============== PAGE ==============

const MyAIAgentsPage = () => {
  const s = useStyles();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'today';
  const goTo = useCallback((key, month) => setParams(month ? { tab: key, month } : { tab: key }), [setParams]);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  const [openId, setOpenId] = useState(null);

  const load = useCallback(() => {
    api.get('/ai-agents/overview').then((r) => { setData(r.data); setFailed(false); }).catch(() => setFailed(true));
    setVersion((v) => v + 1);
  }, []);
  useEffect(() => { load(); }, [load]);

  // Back from the LinkedIn sign-in.
  useEffect(() => {
    const err = params.get('linkedin_error');
    if (!err && !params.get('linkedin_connected')) return;
    if (err) toast.error(LINKEDIN_ERRORS[err] || 'LinkedIn sign-in failed. Please try again.');
    else toast.success('LinkedIn connected');
    setParams({ tab: 'settings' }, { replace: true });
  }, [params, setParams]);

  return (
    <Layout>
      <div className="p-4 sm:p-6" data-testid="my-ai-agents-page">
        <div className="flex items-center gap-3 mb-5">
          <div className="p-2 rounded-lg bg-[#6366f1]/20"><Sparkles className="h-6 w-6 text-[#6366f1]" /></div>
          <div>
            <h1 className={`text-xl font-bold ${s.text}`}>My AI Agents</h1>
            <p className={`text-sm ${s.muted}`}>Claude finds companies and writes drafts. You check and send.</p>
          </div>
        </div>
        <div role="tablist" className={`flex gap-1 border-b mb-5 overflow-x-auto ${s.border}`}>
          {TABS.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => goTo(key)} data-testid={`agents-tab-${key}`}
              className={`flex items-center gap-1.5 px-3 py-2 text-sm whitespace-nowrap border-b-2 ${tab === key ? 'border-[#6366f1] text-[#6366f1] font-medium' : `border-transparent ${s.muted}`}`}>
              <Icon className="h-4 w-4" />{label}
            </button>
          ))}
        </div>

        {!data ? (failed
          ? <Empty title="Could not load My AI Agents"><button type="button" className="text-[#6366f1] underline" onClick={load}>Try again</button></Empty>
          : <Loader2 className={`h-6 w-6 animate-spin mx-auto my-16 ${s.muted}`} />
        ) : (
          <>
            {(!data.agents_enabled || data.test_mode) && (
              <div className={`flex items-center gap-2 text-sm rounded-lg px-3 py-2 mb-5 ${s.soft} ${s.text}`}>
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                <span>{[!data.agents_enabled && 'Agents are switched off.', data.test_mode && 'Test mode: approved posts do not reach LinkedIn.'].filter(Boolean).join(' ')}</span>
              </div>
            )}
            {tab === 'today' && <TodayTab data={data} reload={load} openProspect={setOpenId} goTo={goTo} />}
            {tab === 'prospects' && <ProspectsTab counts={data.counts} version={version} openProspect={(id, added) => { setOpenId(id); if (added) load(); }} />}
            {tab === 'posts' && <ContentCalendar data={data} onChanged={load} />}
            {tab === 'analytics' && <Analytics />}
            {tab === 'settings' && <SettingsTab linkedin={data.linkedin} onChanged={load} />}
          </>
        )}
      </div>
      <ProspectWindow id={openId} onClose={() => setOpenId(null)} onChanged={load} />
    </Layout>
  );
};

export default MyAIAgentsPage;
