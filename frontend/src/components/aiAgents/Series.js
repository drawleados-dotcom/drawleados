import React, { useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, Lock, Pencil, Plus, Trash2, Unlock } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { Empty, errorText, PRIMARY, useStyles } from './shared';

// A series is the same kind of post again and again. Each month can have a content calendar from every series.

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAILY = { kind: 'every', every: 1, days: [] };
const FORMATS = { instagram: [['reel', 'Reels (video)'], ['image', 'Images'], ['carousel', 'Carousels'], ['mixed', 'Mixed']], linkedin: [['text', 'Text'], ['image', 'Images'], ['carousel', 'Carousels'], ['mixed', 'Mixed']] };
const REPLY = {
  on: true, follow_first: true, replies: ['Sent you a message!', 'Check your messages!'],
  message: 'Thanks for your comment! Here is the link: {link}\n\nThis is an automatic message.',
  follow_message: 'Thanks for your comment! Please follow us first, then tap "I follow you" and I will send the link.',
};
const BLANK = { name: '', brief: '', style: '', claude_link: '', time: '18:00', pattern: DAILY };

export const scheduleText = ({ pattern: p, time }) => {
  const days = p.kind === 'weekdays' ? p.days.map((d) => WEEK[d]).join(', ') : p.every === 1 ? 'Every day' : p.every === 2 ? 'Every second day' : `Every ${p.every} days`;
  return `${days} at ${time}`;
};

const DayPicker = ({ value, onChange }) => {
  const s = useStyles();
  const pill = (on) => `text-sm px-3 py-1.5 rounded-md border ${on ? 'border-[#6366f1] text-[#6366f1] font-medium' : `${s.border} ${s.muted}`}`;
  const weekdays = value.kind === 'weekdays';
  const every = (n) => ({ kind: 'every', every: n, days: [] });
  const toggle = (d) => onChange({ kind: 'weekdays', every: 1, days: value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d].sort() });
  return (
    <div role="group" aria-label="Which days">
      <p className="text-sm font-medium">Which days</p>
      <div className="flex flex-wrap gap-2 mt-1">
        {[[1, 'Every day'], [2, 'Every 2nd day'], [3, 'Every 3rd day']].map(([n, label]) => (
          <button key={n} type="button" aria-pressed={!weekdays && value.every === n} className={pill(!weekdays && value.every === n)} onClick={() => onChange(every(n))}>{label}</button>
        ))}
        <button type="button" aria-pressed={weekdays} className={pill(weekdays)} onClick={() => onChange({ kind: 'weekdays', every: 1, days: value.days.length ? value.days : [5, 6] })}>Weekdays I choose</button>
      </div>
      {weekdays && <div className="flex flex-wrap gap-1.5 mt-2">{WEEK.map((w, d) => <button key={w} type="button" aria-pressed={value.days.includes(d)} className={pill(value.days.includes(d))} onClick={() => toggle(d)}>{w}</button>)}</div>}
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

const SeriesForm = ({ channel, account, item, onDone }) => {
  const s = useStyles();
  const insta = channel === 'instagram';
  const [form, setForm] = useState(() => ({ ...BLANK, format: insta ? 'reel' : 'text', reply: { ...REPLY, on: insta }, ...item }));
  const [busy, run] = useRun();
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setReply = (patch) => set({ reply: { ...form.reply, ...patch } });
  const save = async () => {
    const data = { ...form, channel, account: account || '', reply: { ...form.reply, replies: form.reply.replies.map((x) => x.trim()).filter(Boolean) } };
    const ok = await run(() => (item ? api.put(`/ai-agents/series/${item.series_id}`, data) : api.post('/ai-agents/series', data)), 'Saved and locked');
    if (ok) onDone();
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
      <label className={label}>Claude chat with the style
        <Input type="url" className={field} placeholder="https://claude.ai/chat/..." value={form.claude_link} onChange={(e) => set({ claude_link: e.target.value.trim() })} />
        <span className={`block mt-1 text-xs font-normal ${s.muted}`}>Optional. The Claude buttons open this chat, so new videos follow the ones made there.</span></label>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className={label}>Kind of post
          <select className={`mt-1 w-full h-9 rounded-md border px-2 text-sm font-normal ${s.input}`} value={form.format} onChange={(e) => set({ format: e.target.value })}>
            {FORMATS[channel].map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className={label}>Usual time (India)<Input type="time" className={field} value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>
      </div>
      <DayPicker value={form.pattern} onChange={(pattern) => set({ pattern })} />
      {insta && (
        <div className={`rounded-lg border p-3 space-y-3 ${s.border}`}>
          <div className="flex items-center justify-between gap-3">
            <div><p id="series-reply" className="text-sm font-medium">Send a link to people who comment</p>
              <p className={`text-sm ${s.muted}`}>Each post has its own keyword and link. It switches on when you approve the post.</p></div>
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
      <DialogFooter><Button className={PRIMARY} disabled={busy || !form.name.trim()} onClick={save}><Lock className="h-4 w-4 mr-1.5" />Save and lock</Button></DialogFooter>
    </div>
  );
};

export const SeriesDialog = ({ channel, account, series, onClose, onChanged }) => {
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
            <SeriesForm channel={channel} account={account} item={editing.series_id ? editing : null} onDone={() => { setEditing(null); onChanged(); }} />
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
    const data = { ...form, month, count: Number(form.count) || 0 };
    const r = await run(() => (calendar ? api.put(`/ai-agents/calendars/${calendar.calendar_id}`, data) : api.post(`/ai-agents/series/${id}/calendars`, data)),
      (d) => (calendar ? `Schedule changed. ${d.moved} ${d.moved === 1 ? 'post' : 'posts'} moved.` : `Content calendar added with ${d.dates.length} dates`));
    if (r) onSaved(r);
  };
  const last = `${month}-${String(new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate()).padStart(2, '0')}`;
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
            <DayPicker value={form.pattern} onChange={(pattern) => set({ pattern })} />
            <div className="grid sm:grid-cols-3 gap-3">
              <label className="block text-sm font-medium">Time (India)<Input type="time" className={`mt-1 font-normal ${s.input}`} value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>
              <label className="block text-sm font-medium">Start date<Input type="date" min={`${month}-01`} max={last} className={`mt-1 font-normal ${s.input}`} value={form.start} onChange={(e) => set({ start: e.target.value })} /></label>
              <label className="block text-sm font-medium">Number of posts<Input type="number" min="1" max="31" placeholder="Whole month" className={`mt-1 font-normal ${s.input}`} value={form.count} onChange={(e) => set({ count: e.target.value })} /></label>
            </div>
            <p className={`text-sm ${s.muted}`}>{calendar ? 'Posts that have not gone out move to the new days in the same order. Approved posts stay approved.' : 'Leave the start date empty to begin on the first open day.'}</p>
            <DialogFooter><Button className={PRIMARY} disabled={busy || !id || !form.time} onClick={save}>{calendar ? 'Move the posts' : 'Add content calendar'}</Button></DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
