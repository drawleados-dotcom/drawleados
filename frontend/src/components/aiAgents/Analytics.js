import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ExternalLink, Loader2, Pencil, RefreshCw, Sparkles, Upload } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../../utils/api';
import { useTheme } from '../../contexts/ThemeContext';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { Empty, errorText, PRIMARY, useStyles, when } from './shared';

// Months and dates are India time, the same as the server's.

const SERIES = '#6366f1'; // checked against both card colours
const METRICS = { impressions: 'Impressions', engagements: 'Engagements', new_followers: 'New followers' };
const FORMAT = { text: 'Text', image: 'Image', carousel: 'Carousel' };
const PERIODS = [
  ['this', 'This month', 0, 0], ['last', 'Last month', -1, -1], ['2', 'Last 2 months', -1, 0], ['3', 'Last 3 months', -2, 0],
  ['6', 'Last 6 months', -5, 0], ['12', 'Last 12 months', -11, 0], ['custom', 'Choose months'],
];
const NUMBER_FIELDS = [['impressions', 'Impressions'], ['reached', 'Members reached'], ['reactions', 'Likes and reactions'], ['comments', 'Comments'], ['reposts', 'Reposts']];
const LISTS = [['worked', 'What worked'], ['did_not_work', 'What did not work'], ['comment_themes', 'What people said'], ['next_month', 'For the next month']];

const thisMonth = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 7);
const addMonths = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const dayText = (d, opts = { day: 'numeric', month: 'short' }) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const monthText = (m) => dayText(`${m}-01`, { month: 'long', year: 'numeric' });
const num = (n) => (n == null ? '–' : n.toLocaleString('en-IN'));
const pct = (n) => (n == null ? '–' : `${n}%`);

const claudePrompt = (month, account) => `Use the Drawlead tools to analyse my LinkedIn posts of ${monthText(month)}${account ? `, account ${account}` : ''}.
Call ai_agents_analytics for ${month}. Look at the numbers, the posts, the comments and my replies. Then save the analysis with ai_agents_save_month_review and show me a short summary.`;

const Tile = ({ label, value, now, before, note }) => {
  const s = useStyles();
  const change = now != null && before ? Math.round((100 * (now - before)) / before) : null;
  return (
    <div className={`rounded-xl border p-4 ${s.card}`} data-testid={`tile-${label}`}>
      <p className={`text-sm ${s.muted}`}>{label}</p>
      <p className={`text-2xl font-semibold mt-1 ${s.text}`}>{value}</p>
      <p className={`text-xs mt-1 min-h-4 ${s.muted}`}>{change !== null ? `${change > 0 ? '▲ +' : change < 0 ? '▼ ' : ''}${change}% from before` : note}</p>
    </div>
  );
};

const DailyChart = ({ data }) => {
  const s = useStyles();
  const { isDark } = useTheme();
  const [metric, setMetric] = useState('impressions');
  const ink = isDark ? '#a1a1aa' : '#4b5563';
  const line = isDark ? '#27272a' : '#e5e7eb';
  const surface = isDark ? '#18181b' : '#ffffff';
  // A missing day stays a gap; it is not a zero.
  const known = Object.fromEntries(data.days.map((d) => [d.date, d]));
  const rows = [];
  if (data.days.length) {
    const last = data.days[data.days.length - 1].date;
    for (let t = new Date(`${data.days[0].date}T00:00:00Z`); t.toISOString().slice(0, 10) <= last; t = new Date(t.getTime() + 86400000)) {
      const date = t.toISOString().slice(0, 10);
      rows.push({ date, value: known[date]?.[metric] ?? null, posts: data.posts.filter((p) => p.date === date) });
    }
  }
  const tip = ({ active, payload }) => {
    const r = active && payload?.[0]?.payload;
    return r ? (
      <div className={`rounded-lg border px-3 py-2 text-xs shadow-lg max-w-[240px] ${s.card} ${s.text}`}>
        <p className="text-sm font-semibold">{num(r.value)} <span className={`font-normal ${s.muted}`}>{METRICS[metric].toLowerCase()}</span></p>
        <p className={s.muted}>{dayText(r.date, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
        {r.posts.map((p) => <p key={p.url || p.post_id} className="mt-1">Posted: {p.title || 'a post outside the OS'}</p>)}
      </div>
    ) : null;
  };
  return (
    <section className={`rounded-xl border p-4 ${s.card}`}>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 className={`text-sm font-semibold mr-auto ${s.text}`}>{METRICS[metric]} per day</h2>
        <div className={`flex rounded-md border overflow-hidden ${s.border}`}>
          {Object.entries(METRICS).map(([k, name]) => (
            <button key={k} type="button" aria-pressed={metric === k} onClick={() => setMetric(k)} className={`text-xs px-2.5 py-1.5 ${metric === k ? `${s.soft} ${s.text} font-medium` : s.muted}`}>{name}</button>
          ))}
        </div>
      </div>
      {rows.some((r) => r.value !== null) ? (
        <>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke={line} />
                <XAxis dataKey="date" tickFormatter={(d) => dayText(d)} minTickGap={36} tick={{ fill: ink, fontSize: 12 }} tickLine={false} axisLine={{ stroke: line }} />
                <YAxis width={48} allowDecimals={false} tickFormatter={(n) => (n >= 10000 ? `${n / 1000}K` : n.toLocaleString('en-IN'))} tick={{ fill: ink, fontSize: 12 }} tickLine={false} axisLine={false} />
                <Tooltip content={tip} cursor={{ stroke: ink, strokeWidth: 1 }} />
                <Area type="linear" dataKey="value" stroke={SERIES} strokeWidth={2} fill={SERIES} fillOpacity={0.1} isAnimationActive={false}
                  dot={rows.length === 1 ? { r: 4, fill: SERIES } : false} activeDot={{ r: 5, fill: SERIES, stroke: surface, strokeWidth: 2 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <details className="mt-2">
            <summary className={`text-xs cursor-pointer ${s.muted}`}>Show as a table</summary>
            <div className="max-h-64 overflow-auto mt-2">
              <table className={`w-full text-xs tabular-nums ${s.text}`}>
                <thead><tr className={s.muted}><th className="text-left font-medium py-1">Date</th>{Object.values(METRICS).map((m) => <th key={m} className="text-right font-medium py-1">{m}</th>)}</tr></thead>
                <tbody>{[...data.days].reverse().map((d) => (
                  <tr key={d.date} className={`border-t ${s.border}`}><td className="py-1">{dayText(d.date)}</td>{Object.keys(METRICS).map((k) => <td key={k} className="text-right py-1">{num(d[k])}</td>)}</tr>
                ))}</tbody>
              </table>
            </div>
          </details>
        </>
      ) : <p className={`text-sm py-8 text-center ${s.muted}`}>No daily numbers for this period. Upload your LinkedIn file.</p>}
    </section>
  );
};

const Bars = ({ title, note, rows, children }) => {
  const s = useStyles();
  const top = Math.max(...rows.map((r) => r.value), 1);
  return (
    <section className={`rounded-xl border p-4 ${s.card}`}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className={`text-sm font-semibold ${s.text}`}>{title}</h2>{children}</div>
      {note && <p className={`text-xs mt-0.5 ${s.muted}`}>{note}</p>}
      <ul className="mt-3 space-y-3">
        {rows.map((r) => (
          <li key={r.name} title={r.more}>
            <div className={`flex justify-between gap-3 text-sm ${s.text}`}><span className="truncate">{r.name}</span><span className="tabular-nums shrink-0">{r.text}</span></div>
            <div className="h-2 mt-1"><div className="h-2 rounded-r" style={{ width: `${Math.max(1, (100 * r.value) / top)}%`, backgroundColor: SERIES }} /></div>
            {r.more && <p className={`text-xs mt-0.5 ${s.muted}`}>{r.more}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
};

const Audience = ({ audience }) => {
  const s = useStyles();
  const groups = [...new Set(audience.rows.map((r) => r.category))];
  const [group, setGroup] = useState(groups[0]);
  const chosen = groups.includes(group) ? group : groups[0];
  const rows = audience.rows.filter((r) => r.category === chosen).sort((a, b) => b.percent - a.percent).slice(0, 6);
  return (
    <Bars title="Who sees your posts" note={`From your file of ${when(audience.updated_at)}`} rows={rows.map((r) => ({ name: r.value, value: r.percent, text: `${r.percent}%` }))}>
      <select aria-label="Group by" className={`h-8 rounded-md border px-2 text-xs ${s.input}`} value={chosen} onChange={(e) => setGroup(e.target.value)}>{groups.map((g) => <option key={g}>{g}</option>)}</select>
    </Bars>
  );
};

const NumbersWindow = ({ post, onClose, onSaved }) => {
  const s = useStyles();
  const [form, setForm] = useState(() => Object.fromEntries(NUMBER_FIELDS.map(([k]) => [k, post.typed?.[k] ?? ''])));
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.put(`/ai-agents/posts/${post.post_id}/numbers`, Object.fromEntries(NUMBER_FIELDS.map(([k]) => [k, form[k] === '' ? null : Number(form[k])])));
      toast.success('Saved');
      onSaved();
    } catch (err) {
      toast.error(errorText(err, 'Could not save the numbers'));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-md`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>Numbers for this post</DialogTitle></DialogHeader>
        <form onSubmit={save} className="space-y-3">
          <p className={`text-sm ${s.muted}`}>Open the post on LinkedIn, press View analytics, and copy the numbers. Leave a box empty if you don't know it.</p>
          {NUMBER_FIELDS.map(([k, label]) => (
            <label key={k} className="flex items-center justify-between gap-3 text-sm">{label}
              <Input type="number" min="0" step="1" inputMode="numeric" className={`w-36 ${s.input}`} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
          ))}
          <DialogFooter><Button type="submit" className={PRIMARY} disabled={busy}>Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const PostsTable = ({ posts, onEdit }) => {
  const s = useStyles();
  const [format, setFormat] = useState('all');
  const [sort, setSort] = useState('date');
  const rows = posts.filter((p) => format === 'all' || p.format === format)
    .sort((a, b) => (sort === 'date' ? b.at.localeCompare(a.at) : (b[sort] ?? -1) - (a[sort] ?? -1)));
  const select = `h-8 rounded-md border px-2 text-xs ${s.input}`;
  return (
    <section className={`rounded-xl border p-4 ${s.card}`}>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <h2 className={`text-sm font-semibold mr-auto ${s.text}`}>Posts</h2>
        <select aria-label="Format" className={select} value={format} onChange={(e) => setFormat(e.target.value)}>
          <option value="all">All formats</option>{Object.entries(FORMAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Sort by" className={select} value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="date">Newest first</option><option value="impressions">Most impressions</option><option value="engagements">Most engagements</option><option value="rate">Best engagement rate</option><option value="saved_comments">Most comments saved</option></select>
      </div>
      {rows.length === 0 ? <p className={`text-sm py-6 text-center ${s.muted}`}>No posts here.</p> : (
        <div className="overflow-x-auto">
          <table className={`w-full min-w-[860px] text-sm ${s.text}`}>
            <thead><tr className={`text-xs ${s.muted}`}>
              <th className="text-left font-medium py-2">Post</th>
              {['Impressions', 'Reached', 'Likes', 'Comments', 'Reposts', 'Engagements', 'Rate', 'Replies done'].map((h) => <th key={h} className="text-right font-medium py-2 pl-3 whitespace-nowrap">{h}</th>)}<th />
            </tr></thead>
            <tbody className="tabular-nums">
              {rows.map((p) => (
                <tr key={p.post_id || p.url} className={`border-t ${s.border}`}>
                  <td className="py-2 max-w-[320px]">
                    <p className="truncate">{p.title || 'Posted outside the OS'}</p>
                    <p className={`text-xs ${s.muted}`}>{dayText(p.date)}, {p.time}{p.format && ` · ${FORMAT[p.format]}`}</p>
                  </td>
                  {['impressions', 'reached', 'reactions', 'comments', 'reposts', 'engagements'].map((k) => <td key={k} className="text-right pl-3">{num(p[k])}</td>)}
                  <td className="text-right pl-3">{pct(p.rate)}</td>
                  <td className="text-right pl-3">{p.saved_comments ? `${p.answered} of ${p.saved_comments}` : '–'}</td>
                  <td className="text-right pl-3 whitespace-nowrap">
                    {p.post_id && <Button variant="ghost" size="icon" aria-label={`Type numbers for ${p.title}`} title="Type the numbers" onClick={() => onEdit(p)}><Pencil className="h-4 w-4" /></Button>}
                    {p.url && <a href={p.url} target="_blank" rel="noopener noreferrer" aria-label="Open on LinkedIn" className="inline-flex p-2 align-middle"><ExternalLink className="h-4 w-4" /></a>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

const MonthReview = ({ entry, instant, busy, onWrite, claude, account }) => {
  const s = useStyles();
  const { month, review } = entry;
  const withClaude = () => {
    const text = claudePrompt(month, account);
    navigator.clipboard?.writeText(text).catch(() => {});
    window.open(`https://claude.ai/new?q=${encodeURIComponent(text)}`, '_blank', 'noopener');
    toast.success('Claude is open in a new tab. The request is also copied, in case the box is empty.');
  };
  const verb = review ? 'Regenerate' : 'Analyse';
  return (
    <section className={`rounded-xl border p-4 ${s.card} ${s.text}`} data-testid={`review-${month}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <h2 className="text-sm font-semibold">{monthText(month)} analysis</h2>
          <p className={`text-xs ${s.muted}`}>
            {review ? `${review.created_by === 'AI' ? 'Written' : 'Written by Claude'} ${when(review.created_at)}. ${entry.newer_data ? 'There is newer data: regenerate it.' : 'Claude uses it for the next month.'}`
              : entry.can_analyse ? 'Not analysed yet.' : 'No posts or numbers in this month yet.'}</p>
        </div>
        {entry.can_analyse && instant && (
          <Button size="sm" className={PRIMARY} disabled={!!busy} onClick={() => onWrite(month)}>
            {busy === month ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Sparkles className="h-4 w-4 mr-1.5" />}{busy === month ? 'Analysing' : verb}</Button>
        )}
        {claude && entry.can_analyse && <Button size="sm" variant={instant ? 'outline' : 'default'} className={instant ? s.outline : PRIMARY} onClick={withClaude}>{instant ? 'Use my Claude plan' : `${verb} with Claude`}</Button>}
      </div>
      {review && (
        <>
          <p className="text-sm mt-3 whitespace-pre-wrap break-words max-w-[80ch]">{review.summary}</p>
          <div className="grid md:grid-cols-2 gap-x-8 gap-y-4 mt-4">
            {LISTS.filter(([k]) => review[k]?.length).map(([k, title]) => (
              <div key={k}>
                <h3 className="text-sm font-medium">{title}</h3>
                <ul className={`list-disc pl-5 mt-1 space-y-1 text-sm ${s.muted}`}>{review[k].map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
};

const Analytics = ({ account, claude }) => {
  const id = account.ig_id;
  const s = useStyles();
  const [choice, setChoice] = useState('this');
  const [custom, setCustom] = useState(() => [addMonths(thisMonth(), -1), thisMonth()]);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [readAt, setReadAt] = useState(null);
  const [writing, setWriting] = useState('');
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState(null);
  const picker = useRef(null);
  const turn = useRef(0); // only the newest answer counts

  const preset = PERIODS.find((p) => p[0] === choice);
  const [start, end] = choice === 'custom' ? custom : [addMonths(thisMonth(), preset[2]), addMonths(thisMonth(), preset[3])];
  const load = useCallback(() => {
    turn.current += 1;
    const mine = turn.current;
    setLoading(true);
    return api.get('/ai-agents/analytics', { params: { start, end, account: id } })
      .then((r) => { if (mine === turn.current) { setData(r.data); setFailed(false); setReadAt(new Date()); } })
      .catch((e) => { if (mine === turn.current) { setFailed(true); toast.error(errorText(e, 'Could not load the numbers')); } })
      .finally(() => { if (mine === turn.current) setLoading(false); });
  }, [start, end, id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const back = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [load]);

  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const { data: r } = await api.post('/ai-agents/analytics/import', body, { params: { account: id }, headers: { 'Content-Type': 'multipart/form-data' } });
      toast.success(r.start ? `Numbers added: ${dayText(r.start)} to ${dayText(r.end)}, ${r.posts} ${r.posts === 1 ? 'post' : 'posts'}` : 'Numbers of one post added');
      load();
    } catch (e) {
      toast.error(errorText(e, 'Could not read the file'));
    } finally {
      setUploading(false);
      if (picker.current) picker.current.value = '';
    }
  };
  const write = async (month) => {
    setWriting(month);
    try {
      await api.post(`/ai-agents/analytics/${month}/review`, null, { params: { account: id } });
      toast.success('Analysis ready');
      load();
    } catch (e) {
      toast.error(errorText(e, 'The analysis could not be written. Please try again.'));
    } finally {
      setWriting('');
    }
  };

  const options = Array.from({ length: 24 }, (_, i) => addMonths(thisMonth(), -i));
  const setEdge = (i, value) => {
    const next = i ? [custom[0], value] : [value, custom[1]];
    if (next[0] > next[1]) next[1 - i] = value;
    if (addMonths(next[0], 11) < next[1]) next[1 - i] = addMonths(value, i ? -11 : 11);
    setCustom(next);
  };
  const select = `h-9 rounded-md border px-2 text-sm ${s.input}`;
  const t = data?.totals;
  const b = data?.before;
  const c = data?.comments;
  return (
    <div className="space-y-4" data-testid="analytics-tab">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Period" className={select} value={choice} onChange={(e) => setChoice(e.target.value)}>{PERIODS.map(([k, name]) => <option key={k} value={k}>{name}</option>)}</select>
        {choice === 'custom' && (
          <>
            <select aria-label="From month" className={select} value={start} onChange={(e) => setEdge(0, e.target.value)}>{options.map((m) => <option key={m} value={m}>{monthText(m)}</option>)}</select>
            <span className={`text-sm ${s.muted}`}>to</span>
            <select aria-label="To month" className={select} value={end} onChange={(e) => setEdge(1, e.target.value)}>{options.map((m) => <option key={m} value={m}>{monthText(m)}</option>)}</select>
          </>
        )}
        <Button variant="outline" className={s.outline} disabled={loading} onClick={load}><RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
        {readAt && <span className={`text-xs ${s.muted}`}>Updated {readAt.toLocaleTimeString([], { timeStyle: 'short' })}</span>}
        <input ref={picker} type="file" accept=".xlsx" className="hidden" aria-label="LinkedIn file" onChange={(e) => upload(e.target.files[0])} />
        <Button className={`sm:ml-auto ${PRIMARY}`} disabled={uploading} onClick={() => picker.current.click()}>
          {uploading ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Upload className="h-4 w-4 mr-1.5" />}Upload LinkedIn file</Button>
      </div>

      {!data ? (failed
        ? <Empty title="Could not load the numbers"><button type="button" className="text-[#6366f1] underline" onClick={load}>Try again</button></Empty>
        : <Loader2 className={`h-6 w-6 animate-spin mx-auto my-16 ${s.muted}`} />
      ) : (
        <div className={`space-y-4 ${loading ? 'opacity-60' : ''}`}>
          <div className={`text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>
            {data.known_until ? `Daily numbers are known until ${dayText(data.known_until, { day: 'numeric', month: 'long' })}. ` : 'No LinkedIn numbers yet. '}
            <details className="inline-block align-top"><summary className="cursor-pointer text-[#6366f1]">How to get the file</summary>
              <ol className="list-decimal pl-5 mt-1 space-y-0.5">
                <li>Open your LinkedIn profile on a computer and go to Analytics, then Post impressions.</li>
                <li>Choose the period, press Export, and save the Excel file.</li>
                <li>Upload it here. Uploading the same days again only updates them.</li>
              </ol>
              <p className={`mt-1 ${s.muted}`}>LinkedIn does not give these numbers to apps automatically without a separate approval.</p>
            </details>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <Tile label="Impressions" value={num(t.impressions)} now={t.impressions} before={b?.impressions} />
            <Tile label="Members reached" value={num(data.reach?.reached)} note={data.reach ? `${dayText(data.reach.start)} to ${dayText(data.reach.end)}` : ''} />
            <Tile label="Engagements" value={num(t.engagements)} now={t.engagements} before={b?.engagements} />
            <Tile label="Engagement rate" value={pct(t.rate)} note={b?.rate != null ? `${b.rate}% before` : ''} />
            <Tile label="New followers" value={num(t.new_followers)} now={t.new_followers} before={b?.new_followers} note={data.followers ? `${num(data.followers.total)} in total` : ''} />
            <Tile label="Comments answered" value={c.saved ? `${c.answered} of ${c.saved}` : '–'} note={c.possible_customers ? `${c.possible_customers} possible ${c.possible_customers === 1 ? 'customer' : 'customers'}` : ''} />
          </div>
          {b && <p className={`text-xs ${s.muted}`}>Before = {dayText(b.start)} to {dayText(b.end)}.</p>}
          <DailyChart data={data} />
          {data.months.map((m) => <MonthReview key={m.month} entry={m} instant={data.instant} busy={writing} onWrite={write} claude={claude} account={id && account.name} />)}
          {(data.formats.length > 0 || data.audience) && (
            <div className="grid md:grid-cols-2 gap-4">
              {data.formats.length > 0 && <Bars title="Average impressions per post, by format" rows={data.formats.map((f) => ({
                name: FORMAT[f.format], value: f.avg_impressions, text: num(f.avg_impressions), more: `${f.posts} ${f.posts === 1 ? 'post' : 'posts'}, engagement rate ${pct(f.rate)}` }))} />}
              {data.audience && <Audience audience={data.audience} />}
            </div>
          )}
          <PostsTable posts={data.posts} onEdit={setEditing} />
        </div>
      )}
      {editing && <NumbersWindow post={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
};

export default Analytics;
