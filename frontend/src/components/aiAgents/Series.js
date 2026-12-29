import React, { useState } from 'react';
import { toast } from 'sonner';
import { CalendarDays, ChevronLeft, Lock, Pencil, Plus, Trash2, Unlock } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { Empty, errorText, PRIMARY, uploadVideo, useStyles } from './shared';

// A series is the same kind of post again and again. Each month can have a content calendar from every series.

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAILY = { kind: 'every', every: 1, days: [] };
const FORMATS = { instagram: [['reel', 'Reels (video)'], ['image', 'Images'], ['carousel', 'Carousels'], ['mixed', 'Mixed']], linkedin: [['text', 'Text'], ['image', 'Images'], ['carousel', 'Carousels'], ['mixed', 'Mixed']] };
const REPLY = {
  on: true, follow_first: true, replies: ['Sent you a message!', 'Check your messages!'],
  message: 'Thanks for your comment! Here is the link: {link}\n\nThis is an automatic message.',
  follow_message: 'Thanks for your comment! Please follow us first, then tap "I follow you" and I will send the link.',
};
const BLANK = { name: '', brief: '', style: '', reel_prompt: '', reel_kit: '', claude_link: '', time: '18:00', pattern: DAILY };

export const scheduleText = ({ pattern: p, time }) => {
  const days = p.kind === 'dates' ? `On ${p.dates.map((d) => Number(d.slice(8))).join(', ')}` : p.kind === 'weekdays' ? p.days.map((d) => WEEK[d]).join(', ') : p.every === 1 ? 'Every day' : p.every === 2 ? 'Every second day' : `Every ${p.every} days`;
  return `${days} at ${time}`;
};

const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10); // India
const lastDay = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();

// One month only: the one that is open in the calendar.
const DateGrid = ({ month, picked, onChange }) => {
  const s = useStyles();
  const first = new Date(`${month}-01T00:00:00Z`);
  const all = Array.from({ length: lastDay(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const open = all.filter((d) => d >= today());
  const toggle = (d) => onChange(picked.includes(d) ? picked.filter((x) => x !== d) : [...picked, d].sort());
  return (
    <div className={`mt-2 rounded-lg border p-3 max-w-sm ${s.border}`} data-testid="date-grid">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-sm font-medium">{first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</span>
        <button type="button" className="text-sm text-[#6366f1]" onClick={() => onChange(picked.length ? [] : open)}>{picked.length ? 'Clear' : 'Select all'}</button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEK.map((w) => <span key={w} className={`text-xs py-1 ${s.muted}`}>{w}</span>)}
        {Array.from({ length: (first.getUTCDay() + 6) % 7 }, (_, i) => <span key={`x${i}`} />)}
        {all.map((d) => {
          const on = picked.includes(d);
          return (
            <button key={d} type="button" aria-pressed={on} aria-label={d} disabled={d < today() && !on} onClick={() => toggle(d)}
              className={`h-9 rounded-md text-sm tabular-nums disabled:opacity-30 ${on ? 'bg-[#6366f1] text-white font-medium' : `${s.soft} ${s.text}`}`}>{Number(d.slice(8))}</button>
          );
        })}
      </div>
      <p className={`text-xs mt-2 ${s.muted}`}>{picked.length === 0 ? 'Click the dates you want.' : `${picked.length} ${picked.length === 1 ? 'date' : 'dates'} chosen: ${picked.map((d) => Number(d.slice(8))).join(', ')}`}</p>
    </div>
  );
};

// `month` = dates can be picked one by one in that month.
const DayPicker = ({ value, onChange, month }) => {
  const s = useStyles();
  const pill = (on) => `text-sm px-3 py-1.5 rounded-md border ${on ? 'border-[#6366f1] text-[#6366f1] font-medium' : `${s.border} ${s.muted}`}`;
  const weekdays = value.kind === 'weekdays';
  const byDate = value.kind === 'dates';
  const every = (n) => ({ kind: 'every', every: n, days: [] });
  const toggle = (d) => onChange({ kind: 'weekdays', every: 1, days: value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d].sort() });
  return (
    <div role="group" aria-label="Which days">
      <p className="text-sm font-medium">Which days</p>
      <div className="flex flex-wrap gap-2 mt-1">
        {[[1, 'Every day'], [2, 'Every 2nd day'], [3, 'Every 3rd day']].map(([n, label]) => (
          <button key={n} type="button" aria-pressed={value.kind === 'every' && value.every === n} className={pill(value.kind === 'every' && value.every === n)} onClick={() => onChange(every(n))}>{label}</button>
        ))}
        <button type="button" aria-pressed={weekdays} className={pill(weekdays)} onClick={() => onChange({ kind: 'weekdays', every: 1, days: value.days?.length ? value.days : [5, 6] })}>Weekdays I choose</button>
        {month && <button type="button" aria-pressed={byDate} className={`inline-flex items-center gap-1.5 ${pill(byDate)}`} data-testid="choose-dates" onClick={() => !byDate && onChange({ kind: 'dates', every: 1, days: [], dates: [] })}><CalendarDays className="h-4 w-4" />Choose dates</button>}
      </div>
      {weekdays && <div className="flex flex-wrap gap-1.5 mt-2">{WEEK.map((w, d) => <button key={w} type="button" aria-pressed={value.days.includes(d)} className={pill(value.days.includes(d))} onClick={() => toggle(d)}>{w}</button>)}</div>}
      {byDate && <DateGrid month={month} picked={value.dates} onChange={(dates) => onChange({ ...value, dates })} />}
    </div>
  );
};

const useRun = () => {
  const [busy, setBusy] = useState(false);
  const run = async (call, done) => {
    setBusy(true);
    try {
      const r = await call();
      if (done) toast.success(typeof done === 'function' ? done(r.data) : done);
      return r.data;
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Please try again.'));
      return null;
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
};

const KitField = ({ saved, progress, setProgress, onChange }) => {
  const s = useStyles();
  const pick = async (file) => {
    if (!file) return;
    if (file.size > 50 * 1048576) { toast.error('The reel kit can have at most 50 MB'); return; }
    setProgress(0);
    try {
      onChange((await uploadVideo(file, setProgress, 'kit')).media_id);
    } catch (e) {
      toast.error(errorText(e, 'The upload stopped. Please try again.'));
    } finally {
      setProgress(null);
    }
  };
  return (
    <div>
      <p className="text-sm font-medium">Reel kit</p>
      <p className={`text-sm ${s.muted}`}>{progress !== null ? `Uploading ${progress}%` : saved ? 'The kit is uploaded. Choose a file to replace it.' : 'The zip with your logo, sounds and scripts, at most 50 MB.'}</p>
      {progress === null && (
        <div className="flex flex-wrap items-center gap-2 mt-2">
          <input type="file" accept=".zip,application/zip" aria-label="Reel kit file" className="text-sm max-w-full" onChange={(e) => pick(e.target.files[0])} />
          {saved && <button type="button" className="text-sm text-[#6366f1]" onClick={() => onChange('')}>Remove kit</button>}
        </div>
      )}
    </div>
  );
};

const SeriesForm = ({ channel, account, month, item, onDone }) => {
  const s = useStyles();
  const insta = channel === 'instagram';
  const [form, setForm] = useState(() => ({ ...BLANK, format: insta ? 'reel' : 'text', reply: { ...REPLY, on: insta }, ...item }));
  const [busy, run] = useRun();
  const [kitProgress, setKitProgress] = useState(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setReply = (patch) => set({ reply: { ...form.reply, ...patch } });
  const byDate = form.pattern.kind === 'dates';
  const save = async () => {
    // Picked dates belong to one month, so they become that month's content calendar. The series itself stays "every day".
    const data = { ...form, ...(byDate && { pattern: DAILY }), channel, account: account || '', reply: { ...form.reply, replies: form.reply.replies.map((x) => x.trim()).filter(Boolean) } };
    const ok = await run(() => (item ? api.put(`/ai-agents/series/${item.series_id}`, data) : api.post('/ai-agents/series', data)), 'Saved and locked');
    if (!ok) return;
    let cal = null;
    if (byDate) cal = await run(() => api.post(`/ai-agents/series/${ok.series_id}/calendars`, { month, pattern: form.pattern, time: form.time }), (d) => `Content calendar added with ${d.dates.length} dates`);
    onDone(cal);
  };
  const label = 'block text-sm font-medium';
  const field = `mt-1 font-normal ${s.input}`;
  return (
    <div className="space-y-4">
      <label className={label}>Name<Input className={field} placeholder="E-commerce" maxLength={60} value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
      <label className={label}>What is every post about?
        <Textarea rows={3} className={field} placeholder="Each day another industry: how an online shop helps it, with a small demo shop." value={form.brief} onChange={(e) => set({ brief: e.target.value })} /></label>
      <label className={label}>Style
        <Textarea rows={3} className={field} placeholder="How the video looks and sounds: length, colours, music, voice, words on screen." value={form.style} onChange={(e) => set({ style: e.target.value })} /></label>
      {insta && ['reel', 'mixed'].includes(form.format) && (
        <>
          <label className={label}>Reel prompt
            <Textarea rows={6} className={field} placeholder="Paste the prompt you use in Claude to make a reel" value={form.reel_prompt} onChange={(e) => set({ reel_prompt: e.target.value })} />
            <span className={`block mt-1 text-xs font-normal ${s.muted}`}>Claude makes every reel of this series with this prompt and kit.</span></label>
          <KitField saved={form.reel_kit} progress={kitProgress} setProgress={setKitProgress} onChange={(id) => set({ reel_kit: id })} />
        </>
      )}
      <label className={label}>Claude chat with the style
        <Input type="url" className={field} placeholder="https://claude.ai/chat/..." value={form.claude_link} onChange={(e) => set({ claude_link: e.target.value.trim() })} />
        <span className={`block mt-1 text-xs font-normal ${s.muted}`}>Optional. The Claude buttons open this chat, so new videos follow the ones made there.</span></label>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className={label}>Kind of post
          <select className={`mt-1 w-full h-9 rounded-md border px-2 text-sm font-normal ${s.input}`} value={form.format} onChange={(e) => set({ format: e.target.value })}>
            {FORMATS[channel].map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className={label}>Usual time (India)<Input type="time" className={field} value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>
      </div>
      <DayPicker value={form.pattern} onChange={(pattern) => set({ pattern })} month={item ? '' : month} />
      {byDate && <p className={`text-sm ${s.muted}`}>Saving also adds a content calendar with these dates.</p>}
      {insta && (
        <div className={`rounded-lg border p-3 space-y-3 ${s.border}`}>
          <div className="flex items-center justify-between gap-3">
            <div><p id="series-reply" className="text-sm font-medium">Send a link to people who comment</p>
              <p className={`text-sm ${s.muted}`}>Any comment gets it, also an emoji. Each post still has its own word and link. It switches on when you approve the post.</p></div>
            <Switch aria-labelledby="series-reply" checked={form.reply.on} onCheckedChange={(on) => setReply({ on })} />
          </div>
          {form.reply.on && (
            <>
              <label className={label}>Message with the link
                <Textarea rows={3} className={field} value={form.reply.message} onChange={(e) => setReply({ message: e.target.value })} />
                <span className={`block mt-1 text-xs font-normal ${s.muted}`}>{'{link}'} becomes the link of the post.</span></label>
              <label className={label}>Public reply, one per line
                <Textarea rows={2} className={field} value={form.reply.replies.join('\n')} onChange={(e) => setReply({ replies: e.target.value.split('\n') })} /></label>
              <div className="flex items-center justify-between gap-3">
                <p id="series-follow" className="text-sm font-medium">Ask to follow first</p>
                <Switch aria-labelledby="series-follow" checked={form.reply.follow_first} onCheckedChange={(v) => setReply({ follow_first: v })} />
              </div>
              {form.reply.follow_first && <Textarea rows={2} aria-label="Message that asks to follow" className={s.input} value={form.reply.follow_message} onChange={(e) => setReply({ follow_message: e.target.value })} />}
            </>
          )}
        </div>
      )}
      <DialogFooter><Button className={PRIMARY} disabled={busy || kitProgress !== null || !form.name.trim() || (byDate && !form.pattern.dates.length)} onClick={save}><Lock className="h-4 w-4 mr-1.5" />Save and lock</Button></DialogFooter>
    </div>
  );
};

export const SeriesDialog = ({ channel, account, month, series, onClose, onChanged, onCalendar }) => {
  const s = useStyles();
  const [editing, setEditing] = useState(series.length ? null : {});
  const [busy, run] = useRun();
  const lock = async (x, locked) => { await run(() => api.post(`/ai-agents/series/${x.series_id}/lock`, { locked })); onChanged(); };
  const remove = async (x) => {
    if (!window.confirm(`Delete the series ${x.name}?`)) return;
    await run(() => api.delete(`/ai-agents/series/${x.series_id}`), 'Deleted');
    onChanged();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-2xl max-h-[90vh] overflow-y-auto`} aria-describedby={undefined} data-testid="series-dialog">
        <DialogHeader><DialogTitle>{!editing ? 'Series' : editing.series_id ? `Edit ${editing.name}` : 'New series'}</DialogTitle></DialogHeader>
        {editing ? (
          <>
            {series.length > 0 && <button type="button" className={`inline-flex items-center gap-1 text-sm justify-self-start ${s.muted}`} onClick={() => setEditing(null)}><ChevronLeft className="h-4 w-4" />All series</button>}
            <SeriesForm channel={channel} account={account} month={month} item={editing.series_id ? editing : null} onDone={(cal) => { setEditing(null); onChanged(); if (cal) onCalendar(cal); }} />
          </>
        ) : (
          <>
            {series.length === 0 && <Empty title="No series yet">Set one up, such as E-commerce, OS or Automation.</Empty>}
            <ul>
              {series.map((x) => (
                <li key={x.series_id} className={`flex flex-wrap items-center gap-2 py-3 border-t first:border-t-0 ${s.border}`}>
                  <span className="min-w-0 flex-1 basis-48"><span className="block text-sm font-medium break-words">{x.name}</span><span className={`text-xs ${s.muted}`}>{scheduleText(x)}. {x.locked ? 'Locked' : 'Unlocked'}</span></span>
                  {x.locked ? <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={() => lock(x, false)}><Unlock className="h-4 w-4 mr-1.5" />Unlock to edit</Button> : (
                    <>
                      <Button size="sm" variant="outline" className={s.outline} onClick={() => setEditing(x)}><Pencil className="h-4 w-4 mr-1.5" />Edit</Button>
                      <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={() => lock(x, true)}><Lock className="h-4 w-4 mr-1.5" />Lock</Button>
                      <Button size="icon" variant="ghost" aria-label={`Delete ${x.name}`} disabled={busy} onClick={() => remove(x)}><Trash2 className="h-4 w-4" /></Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <DialogFooter><Button className={PRIMARY} onClick={() => setEditing({})}><Plus className="h-4 w-4 mr-1.5" />New series</Button></DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

// Add a content calendar to a month, or change the days and time of one.
export const CalendarDialog = ({ month, monthName, calendar, series, used, onClose, onSaved, onSeries }) => {
  const s = useStyles();
  const free = series.filter((x) => x.locked && !used.includes(x.series_id));
  const [id, setId] = useState(calendar?.series_id || free[0]?.series_id || '');
  const from = calendar || free.find((x) => x.series_id === id);
  const [form, setForm] = useState(() => ({ start: calendar?.start || '', count: calendar?.count || '', time: from?.time || '18:00', pattern: from?.pattern || DAILY }));
  const [busy, run] = useRun();
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const choose = (x) => { setId(x.series_id); set({ time: x.time, pattern: x.pattern }); };
  const save = async () => {
    const data = { ...form, month, ...(byDate ? { start: '', count: 0 } : { count: Number(form.count) || 0 }) };
    const r = await run(() => (calendar ? api.put(`/ai-agents/calendars/${calendar.calendar_id}`, data) : api.post(`/ai-agents/series/${id}/calendars`, data)),
      (d) => (calendar ? `Schedule changed. ${d.moved} ${d.moved === 1 ? 'post' : 'posts'} moved.` : `Content calendar added with ${d.dates.length} dates`));
    if (r) onSaved(r);
  };
  const last = `${month}-${lastDay(month)}`;
  const byDate = form.pattern.kind === 'dates';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-xl max-h-[90vh] overflow-y-auto`} aria-describedby={undefined} data-testid="calendar-dialog">
        <DialogHeader><DialogTitle>{calendar ? `Change schedule: ${calendar.name}` : `Add content calendar for ${monthName}`}</DialogTitle></DialogHeader>
        {!calendar && free.length === 0 ? (
          <Empty title={series.length ? 'Every locked series is already in this month' : 'No series yet'}>
            <button type="button" className="text-[#6366f1] underline" onClick={onSeries}>{series.length ? 'Open series' : 'Set up a series first'}</button></Empty>
        ) : (
          <div className="space-y-4">
            {!calendar && (
              <div role="group" aria-label="Series"><p className="text-sm font-medium">Series</p>
                <div className="flex flex-wrap gap-2 mt-1">{free.map((x) => (
                  <button key={x.series_id} type="button" aria-pressed={id === x.series_id} onClick={() => choose(x)}
                    className={`text-sm px-3 py-1.5 rounded-md border ${id === x.series_id ? 'border-[#6366f1] text-[#6366f1] font-medium' : `${s.border} ${s.text}`}`}>{x.name}</button>))}</div></div>
            )}
            <DayPicker value={form.pattern} onChange={(pattern) => set({ pattern })} month={month} />
            <div className="grid sm:grid-cols-3 gap-3">
              <label className="block text-sm font-medium">Time (India)<Input type="time" className={`mt-1 font-normal ${s.input}`} value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>
              {!byDate && <label className="block text-sm font-medium">Start date<Input type="date" min={`${month}-01`} max={last} className={`mt-1 font-normal ${s.input}`} value={form.start} onChange={(e) => set({ start: e.target.value })} /></label>}
              {!byDate && <label className="block text-sm font-medium">Number of posts<Input type="number" min="1" max="31" placeholder="Whole month" className={`mt-1 font-normal ${s.input}`} value={form.count} onChange={(e) => set({ count: e.target.value })} /></label>}
            </div>
            {!(byDate && !calendar) && <p className={`text-sm ${s.muted}`}>{calendar ? 'Posts that have not gone out move to the new days in the same order. Approved posts stay approved.' : 'Leave the start date empty to begin on the first open day.'}</p>}
            <DialogFooter><Button className={PRIMARY} disabled={busy || !id || !form.time || (byDate && !form.pattern.dates.length)} onClick={save}>{calendar ? 'Move the posts' : 'Add content calendar'}</Button></DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
