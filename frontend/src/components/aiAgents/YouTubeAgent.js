import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, ExternalLink, List, Loader2, Pencil, Plus, Sparkles, Trash2, Youtube } from 'lucide-react';
import api, { API_BASE } from '../../utils/api';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import { addMonths, dayText, istNow, MonthGrid, monthText, openClaude, toInstant } from './ContentCalendar';
import ListEditor from './ListEditor';
import { Empty, errorText, PRIMARY, Tag, uploadVideo, useStyles, useAgentParams } from './shared';

// The YouTube channel: its calendar of Shorts and long videos, and the channel itself.
// Dates and times are India time, the same as the server's.

const STATUS = {
  draft: { label: 'Needs approval', color: '#b45309' },
  scheduled: { label: 'Approved', color: '#2563eb' },
  published: { label: 'On YouTube', color: '#15803d' },
  tested: { label: 'Test only, not posted', color: '#71717a' },
  failed: { label: 'Failed', color: '#dc2626' },
  check: { label: 'Check YouTube', color: '#dc2626' },
};
const NEEDS_VIDEO = { label: 'Needs a video', color: '#7c3aed' };
const badge = (p) => (p.status === 'draft' && !p.has_video ? NEEDS_VIDEO : STATUS[p.status] || STATUS.draft);
const KIND = { short: 'Short', long: 'Long video' };
const FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'short', label: 'Shorts', test: (p) => p.kind === 'short' },
  { key: 'long', label: 'Long videos', test: (p) => p.kind === 'long' },
  { key: 'video', label: 'Needs a video', test: (p) => p.status === 'draft' && !p.has_video },
  { key: 'draft', label: 'Needs approval', test: (p) => p.status === 'draft' && p.has_video },
  { key: 'problem', label: 'Problems', test: (p) => ['failed', 'check', 'tested'].includes(p.status) || !!p.warning },
];
const OPEN = ['draft', 'failed', 'tested'];
const MB = 1048576;
const sizeText = (n) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : `${Math.max(1, Math.round(n / MB))} MB`);
const isFuture = (p) => !!p.date && new Date(toInstant(p.date, p.time)) > new Date();
const canApprove = (p) => OPEN.includes(p.status) && p.has_video && isFuture(p);
const URL_BASE = '/ai-agents/youtube';
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

// A long video goes piece by piece through our server to YouTube. After a break it asks how far YouTube came.
const uploadLong = async (ytId, file, onProgress) => {
  const url = `${URL_BASE}/posts/${ytId}/direct`;
  const start = () => api.post(url, { name: file.name, size: file.size }).then((r) => r.data);
  let state = await start();
  let failed = 0;
  while (!state.done) {
    onProgress(Math.floor((100 * state.next) / file.size));
    try {
      state = (await api.put(`${url}/${state.next}`, file.slice(state.next, state.next + state.chunk), { headers: { 'Content-Type': 'application/octet-stream' } })).data; // eslint-disable-line no-await-in-loop
      failed = 0;
    } catch (e) {
      failed += 1;
      if (failed > 6 || (e.response && e.response.status !== 503)) throw e;
      await pause(2000 * 2 ** failed); // eslint-disable-line no-await-in-loop
      try { state = await start(); } catch (again) { if (again.response && again.response.status < 500) throw again; } // eslint-disable-line no-await-in-loop
    }
  }
};

const claudeMonth = (channel, month) => `Use the Drawlead tools to prepare my YouTube calendar for ${monthText(month)} on the channel "${channel}".
Call ai_agents_youtube for ${month} first. Write the title, description and tags of every Short that still needs approval, and save them with ai_agents_save_youtube. Then ask me how many long videos I want this month and about what, show me a short plan (date, title), and after I say yes save them too. YouTube descriptions must say where the link is, and never ask for a comment. I will approve everything in Drawlead OS.`;

// ============== EDIT ==============

const Progress = ({ value }) => {
  const s = useStyles();
  return <div className={`h-1.5 rounded mt-2 ${s.soft}`}><div className="h-1.5 rounded bg-[#6366f1]" style={{ width: `${value}%` }} /></div>;
};

const Editor = ({ post, channel, categories, month, onClose, onSaved }) => {
  const s = useStyles();
  const [form, setForm] = useState(() => {
    const today = istNow().slice(0, 10);
    const next = month > today.slice(0, 7) ? `${month}-01` : new Date(Date.parse(today) + 864e5).toISOString().slice(0, 10);
    const line = post.kind === 'long' ? channel.long_line : channel.short_line;
    return {
      title: post.title || '', description: post.yt_id ? post.description : line, link: post.link || '', tags: (post.tags || []).join(', '), notes: post.notes || '',
      category: post.category || channel.category, playlist_id: post.playlist_id || '', for_kids: !!post.for_kids, ai_content: !!post.ai_content,
      date: post.yt_id ? post.date || '' : post.date || next, time: post.time || channel.post_times[0],
    };
  });
  const [video, setVideo] = useState(null); // Short: a finished upload. Long: the chosen file.
  const [thumb, setThumb] = useState(undefined);
  const [lists, setLists] = useState(null);
  const [step, setStep] = useState(''); // what is running
  const [progress, setProgress] = useState(0);
  const made = useRef(post.yt_id || ''); // a new video is created once, also when its upload has to be tried again
  const long = post.kind === 'long';
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  useEffect(() => {
    api.get(`${URL_BASE}/channels/${channel.channel_id}/playlists`).then((r) => setLists(r.data)).catch(() => setLists([]));
  }, [channel.channel_id]);
  useEffect(() => {
    if (!step) return undefined;
    const stay = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', stay);
    return () => window.removeEventListener('beforeunload', stay);
  }, [step]);

  const upload = async (file, kind, done) => {
    if (!file) return;
    if (kind === 'video' && long) { setVideo(file); return; }
    const most = kind === 'video' ? 300 : 10;
    if (file.size > most * MB) { toast.error(`${kind === 'video' ? 'A Short' : 'The thumbnail'} can have at most ${most} MB`); return; }
    setStep(kind);
    setProgress(0);
    try {
      done(await uploadVideo(file, setProgress, kind));
    } catch (e) {
      toast.error(errorText(e, 'The upload stopped. Please try again.'));
    } finally {
      setStep('');
    }
  };
  const save = async (approve) => {
    setStep('save');
    const data = {
      kind: post.kind, channel: channel.channel_id, title: form.title, description: form.description, link: form.link, notes: form.notes, category: form.category, playlist_id: form.playlist_id,
      for_kids: form.for_kids, ai_content: form.ai_content, tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean), planned_at: form.date ? toInstant(form.date, form.time || '18:00') : null,
      ...(!long && video && { media_id: video.media_id }), ...(thumb !== undefined && { thumb_id: thumb ? thumb.media_id : '' }),
    };
    try {
      let { data: saved } = await (made.current ? api.put(`${URL_BASE}/posts/${made.current}`, data) : api.post(`${URL_BASE}/posts`, data));
      made.current = saved.yt_id;
      if (long && video) {
        setStep('long');
        setProgress(0);
        await uploadLong(saved.yt_id, video, setProgress);
        saved = (await api.get(`${URL_BASE}/posts/${saved.yt_id}`)).data;
      }
      if (approve) {
        const { data: r } = await api.post(`${URL_BASE}/approve`, { items: [{ yt_id: saved.yt_id, rev: saved.rev }] });
        if (r.skipped.length) toast.error(`Saved, but not approved: ${r.skipped[0].reason}`);
        else toast.success('Saved and approved');
      } else toast.success(saved.status === 'scheduled' ? 'Saved. It stays approved.' : post.status === 'scheduled' ? 'Saved. Approve it again to put it back on the schedule.' : 'Saved');
      onSaved(saved);
    } catch (e) {
      toast.error(errorText(e, step === 'long' ? 'The upload stopped. Press Save to go on where it stopped.' : 'Could not save the video. Please try again.'));
      setStep('');
    }
  };
  const busy = !!step;
  const label = `block text-sm ${s.text}`;
  const select = `mt-1 w-full h-9 rounded-md border px-2 text-sm ${s.input}`;
  const box = `rounded-lg border p-3 ${s.border}`;
  const file = 'mt-2 text-sm max-w-full';
  const has = video || post.has_video;
  const picture = thumb === undefined ? post.thumb : thumb;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-2xl max-h-[90vh] overflow-y-auto`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{post.yt_id ? 'Edit' : 'New'} {KIND[post.kind]}</DialogTitle></DialogHeader>
        <label className={label}>Title
          <Input className={`mt-1 ${s.input}`} maxLength={100} value={form.title} onChange={(e) => set({ title: e.target.value })} />
          <span className={`text-xs ${s.muted}`}>{form.title.length} / 100</span></label>
        <div className="grid grid-cols-2 gap-3">
          <label className={label}>Date<Input type="date" className={`mt-1 ${s.input}`} value={form.date} onChange={(e) => set({ date: e.target.value })} /></label>
          <label className={label}>Time (India)<Input type="time" className={`mt-1 ${s.input}`} value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>
        </div>
        <div className={box}>
          <p className="text-sm font-medium">Video</p>
          <p className={`text-sm mt-0.5 break-words ${s.muted}`}>
            {step === 'video' || step === 'long' ? `Uploading ${progress}%. Keep this page open.`
              : video ? `${video.name} (${sizeText(video.size)})${long ? '. The upload starts when you press Save.' : ''}`
                : post.unfinished ? `${post.unfinished.name} is not finished. Choose the same file to go on where it stopped.`
                  : post.has_video ? `${post.video?.name || 'The video'} is in. Choose a file to replace it.`
                    : long ? 'MP4 or MOV. It goes straight to YouTube as a private video. Over 15 minutes the channel must be verified by phone on YouTube.'
                      : 'MP4 or MOV, upright 9:16, up to 3 minutes and 300 MB. Use the YouTube version: it says the link is in the channel bio.'}</p>
          {step === 'video' || step === 'long' ? <Progress value={progress} />
            : <input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" aria-label="Video file" className={file} disabled={busy} onChange={(e) => upload(e.target.files[0], 'video', setVideo)} />}
        </div>
        <div className={box}>
          <p className="text-sm font-medium">Thumbnail</p>
          <p className={`text-sm mt-0.5 break-words ${s.muted}`}>{step === 'thumbnail' ? `Uploading ${progress}%` : picture ? picture.name : `JPG or PNG, at most 10 MB. ${long ? '1280 x 720 looks best.' : '1080 x 1920 looks best.'} Without one YouTube takes a picture from the video.`}</p>
          <div className="flex flex-wrap items-center gap-2">
            <input type="file" accept="image/png,image/jpeg" aria-label="Thumbnail file" className={file} disabled={busy} onChange={(e) => upload(e.target.files[0], 'thumbnail', setThumb)} />
            {picture && <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={() => setThumb(null)}>Remove</Button>}
          </div>
        </div>
        <label className={label}>Description
          <Textarea rows={8} className={`mt-1 ${s.input}`} value={form.description} onChange={(e) => set({ description: e.target.value })} />
          <span className={`text-xs ${s.muted}`}>{'{link}'} becomes the link below.{long ? '' : ' A link in a Short\'s description can\'t be clicked, so also put it on your YouTube channel profile.'}</span></label>
        <label className={label}>Link
          <Input type="url" placeholder={channel.default_link || 'https://'} className={`mt-1 ${s.input}`} value={form.link} onChange={(e) => set({ link: e.target.value.trim() })} />
          {channel.default_link && <span className={`text-xs break-all ${s.muted}`}>Empty: {channel.default_link}</span>}</label>
        <label className={label}>Tags, separated by commas
          <Input className={`mt-1 ${s.input}`} value={form.tags} onChange={(e) => set({ tags: e.target.value })} /></label>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className={label}>Category
            <select className={select} value={form.category} onChange={(e) => set({ category: e.target.value })}>{Object.entries(categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className={label}>Playlist
            <select className={select} value={form.playlist_id} onChange={(e) => set({ playlist_id: e.target.value })}>
              <option value="">None</option>
              {form.playlist_id && !lists?.some((x) => x.playlist_id === form.playlist_id) && <option value={form.playlist_id}>Chosen playlist</option>}
              {(lists || []).map((x) => <option key={x.playlist_id} value={x.playlist_id}>{x.title}</option>)}
            </select></label>
        </div>
        <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={form.ai_content} onCheckedChange={(v) => set({ ai_content: !!v })} />
          <span>Shows realistic people, places or events made or changed with AI. YouTube then puts a label on the video.</span></label>
        <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={form.for_kids} onCheckedChange={(v) => set({ for_kids: !!v })} /><span>Made for children</span></label>
        <label className={label}>Script or notes (only for you)
          <Textarea rows={4} className={`mt-1 ${s.input}`} value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        <DialogFooter className="gap-2">
          <Button variant="outline" className={s.outline} disabled={busy || !form.title.trim()} onClick={() => save(false)}>{step === 'save' && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Save</Button>
          <Button className={PRIMARY} disabled={busy || !form.title.trim() || !form.date || !has} onClick={() => save(true)}><Check className="h-4 w-4 mr-1.5" />Save and approve</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ============== VIEW ==============

const Thumb = ({ post, className = '' }) => {
  const [url, setUrl] = useState('');
  const { yt_id: id, thumb } = post;
  const media = thumb?.media_id;
  useEffect(() => {
    if (!media) return undefined;
    let made = '';
    let gone = false;
    api.get(`${URL_BASE}/posts/${id}/thumbnail`, { params: { v: media }, responseType: 'blob' }).then((r) => { if (!gone) { made = URL.createObjectURL(r.data); setUrl(made); } }).catch(() => {});
    return () => { gone = true; setUrl(''); if (made) URL.revokeObjectURL(made); };
  }, [id, media]);
  return url ? <img src={url} alt="Thumbnail" className={`rounded-md object-cover ${className}`} /> : null;
};

const Player = ({ post }) => {
  const s = useStyles();
  const [src, setSrc] = useState('');
  const here = post.video?.status === 'ready';
  useEffect(() => {
    let gone = false;
    setSrc('');
    if (here) api.post(`${URL_BASE}/posts/${post.yt_id}/video-link`).then((r) => !gone && setSrc(new URL(r.data.path, API_BASE.startsWith('http') ? API_BASE : window.location.origin).href)).catch(() => {});
    return () => { gone = true; };
  }, [post.yt_id, post.rev, here]);
  if (src) return <video src={src} controls playsInline preload="metadata" className="aspect-[9/16] w-full max-w-[260px] mx-auto rounded-md bg-black" />;
  return <p className={`rounded-md p-4 text-sm text-center ${s.soft} ${s.muted}`}>{post.video_id ? 'The video is on YouTube.' : here ? 'Loading the video' : 'No video yet'}</p>;
};

const Viewer = ({ post, testMode, onClose, onEdit, onApprove, reload }) => {
  const s = useStyles();
  const [busy, setBusy] = useState(false);
  const act = async (call, done, close) => {
    setBusy(true);
    try {
      await call();
      toast.success(done);
      if (close) onClose();
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Please try again.'));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const base = `${URL_BASE}/posts/${post.yt_id}`;
  const st = badge(post);
  const remove = () => window.confirm(`Delete this video from the calendar?${post.video_id ? ' It stays on YouTube as a private video.' : ''} This can't be undone.`) && act(() => api.delete(base), 'Deleted', true);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-4xl max-h-[92vh] overflow-y-auto`} aria-describedby={undefined} data-testid="youtube-viewer">
        <DialogHeader><DialogTitle className="pr-6 text-left leading-snug break-words">{post.title}</DialogTitle></DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Tag color={st.color}>{st.label}</Tag>
          <span className={s.muted}>{post.date ? `${dayText(post.date, { weekday: 'long', day: 'numeric', month: 'long' })}, ${post.time}` : 'No date yet'}</span>
          <span className={s.muted}>{KIND[post.kind]}{post.from_instagram ? ', from Instagram' : ''}</span>
        </div>
        {post.status === 'scheduled' && <p className={`text-sm ${s.muted}`}>{testMode ? 'Test mode is on, so it will not reach YouTube.' : post.synced ? 'YouTube has the video and makes it public at this time.' : post.kind === 'short' && !post.video_id ? 'It goes to YouTube as a private video about 3 hours before its time.' : 'YouTube gets the date in a minute.'}</p>}
        {post.error && <p className="text-sm text-red-500 break-words">{post.error}</p>}
        {post.warning && <p className="text-sm text-amber-600 break-words">{post.warning}</p>}
        <div className="grid md:grid-cols-[280px_1fr] gap-5">
          <div className="space-y-3"><Player post={post} /><Thumb post={post} className="w-full max-w-[260px] mx-auto" /></div>
          <div className="min-w-0 text-sm space-y-3">
            <p className="whitespace-pre-wrap break-words">{post.text || 'No description yet'}</p>
            {post.tags.length > 0 && <p className={`break-words ${s.muted}`}>Tags: {post.tags.join(', ')}</p>}
            {post.notes && <details><summary className="cursor-pointer font-medium">Script or notes</summary><p className={`mt-1 whitespace-pre-wrap break-words ${s.muted}`}>{post.notes}</p></details>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          {post.url && <Button asChild variant="outline" className={s.outline}><a href={post.url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4 mr-1.5" />{post.status === 'published' ? 'Open video' : 'Open in YouTube Studio'}</a></Button>}
          {post.status === 'check' && <>
            <Button variant="outline" className={s.outline} disabled={busy} onClick={() => act(() => api.post(`${base}/resolve`, { is_live: false }), 'Back in the calendar')}>It is not public</Button>
            <Button className={PRIMARY} disabled={busy} onClick={() => act(() => api.post(`${base}/resolve`, { is_live: true }), 'Saved')}>It is public</Button></>}
          {[...OPEN, 'scheduled'].includes(post.status) && <>
            <Button variant="outline" className={s.outline} disabled={busy} onClick={remove}><Trash2 className="h-4 w-4 mr-1.5" />Delete</Button>
            <Button variant="outline" className={s.outline} disabled={busy} onClick={() => onEdit(post)}><Pencil className="h-4 w-4 mr-1.5" />Edit</Button></>}
          {post.status === 'scheduled' && <Button variant="outline" className={s.outline} disabled={busy} onClick={() => act(() => api.post(`${base}/unschedule`), 'Approval removed. The video stays private.')}>Remove approval</Button>}
          {canApprove(post) && <Button className={PRIMARY} disabled={busy} onClick={() => onApprove([post])}><Check className="h-4 w-4 mr-1.5" />Approve</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
};

// ============== CALENDAR ==============

const Calendar = ({ channel, info, onChanged, claude }) => {
  const s = useStyles();
  const [params, setParams] = useAgentParams();
  const month = /^20\d\d-(0[1-9]|1[0-2])$/.test(params.get('month') || '') ? params.get('month') : info.month;
  const [posts, setPosts] = useState(null);
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('list');
  const [picked, setPicked] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const wanted = useRef(month);
  wanted.current = month;
  const id = channel.channel_id;
  const load = useCallback(() => {
    api.get(`${URL_BASE}/posts`, { params: { month, channel: id } })
      .then((r) => { if (wanted.current === month) setPosts(r.data); onChanged?.(); })
      .catch((e) => { if (wanted.current === month) { setPosts((p) => p || []); toast.error(errorText(e, 'Could not load the videos')); } });
  }, [month, id]); // eslint-disable-line react-hooks/exhaustive-deps -- onChanged only refreshes the cards above
  useEffect(() => { setPosts(null); setPicked([]); load(); }, [load]);
  // Claude and the scheduler change things in the background.
  useEffect(() => {
    const back = () => document.visibilityState === 'visible' && load();
    const timer = setInterval(back, 30000);
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); };
  }, [load]);
  const goMonth = (m) => setParams({ tab: 'youtube', view: 'calendar', channel: id, month: m });

  const all = posts || [];
  const { test } = FILTERS.find((f) => f.key === filter);
  const shown = all.filter(test);
  const undated = shown.filter((p) => !p.date);
  const days = [...new Set(shown.filter((p) => p.date).map((p) => p.date))].sort();
  const ready = all.filter((p) => p.status === 'draft' && canApprove(p));
  const selectable = shown.filter(canApprove);
  const selected = selectable.filter((p) => picked.includes(p.yt_id));
  const open = all.find((p) => p.yt_id === openId);
  const toWrite = all.some((p) => p.status === 'draft') || !all.length;
  const isPast = month < istNow().slice(0, 7);

  const approve = async (list) => {
    setBusy(true);
    try {
      const { data: r } = await api.post(`${URL_BASE}/approve`, { items: list.map((p) => ({ yt_id: p.yt_id, rev: p.rev })) });
      if (r.approved) toast.success(r.approved === 1 ? 'Approved' : `${r.approved} videos approved`);
      if (r.skipped.length) toast.error(`${r.skipped.length === 1 ? 'Not approved' : `${r.skipped.length} were not approved`}: ${r.skipped[0].reason}`);
      setPicked([]);
    } catch (e) {
      toast.error(errorText(e, 'Could not approve. Please try again.'));
    } finally {
      setBusy(false);
      load();
    }
  };
  const approveMany = (list) => window.confirm(`Approve ${list.length} ${list.length === 1 ? 'video' : 'videos'}? ${channel.test_mode ? 'Test mode is on, so they will not reach YouTube.' : `Each one goes public on ${channel.title} at its date and time.`}`) && approve(list);
  const row = (p) => {
    const st = badge(p);
    return (
      <div key={p.yt_id} className={`flex items-start gap-3 py-3 border-t first:border-t-0 ${s.border}`} data-testid={`video-${p.yt_id}`}>
        <Checkbox aria-label={`Select ${p.title}`} className="mt-1 shrink-0" checked={selected.includes(p)} disabled={!canApprove(p)} onCheckedChange={(v) => setPicked((ids) => (v ? [...ids, p.yt_id] : ids.filter((x) => x !== p.yt_id)))} />
        <button type="button" onClick={() => setOpenId(p.yt_id)} className="flex items-start gap-3 min-w-0 flex-1 text-left">
          <Thumb post={p} className="w-14 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs ${s.muted}`}>
              {p.time && <span className="tabular-nums">{p.time}</span>}<Tag color={st.color}>{st.label}</Tag><span>{KIND[p.kind]}</span>
              {p.from_instagram && <span>From Instagram</span>}{p.unfinished && <span>Upload not finished</span>}{p.status === 'scheduled' && p.synced && <span>Date set on YouTube</span>}
            </span>
            <span className={`block text-sm font-medium mt-1 break-words ${s.text}`}>{p.title}</span>
            <span className={`text-sm line-clamp-2 break-words ${p.error ? 'text-red-500' : s.muted}`}>{p.error || p.warning || p.text}</span>
          </span>
        </button>
        {canApprove(p) ? <Button size="sm" variant="outline" className={`shrink-0 ${s.outline}`} disabled={busy} onClick={() => approve([p])}><Check className="h-4 w-4 sm:mr-1.5" /><span className="sr-only sm:not-sr-only">Approve</span></Button>
          : p.status === 'draft' && !p.has_video && <Button size="sm" variant="outline" className={`shrink-0 ${s.outline}`} onClick={() => setEditing(p)}><Plus className="h-4 w-4 sm:mr-1.5" /><span className="sr-only sm:not-sr-only">Add video</span></Button>}
      </div>
    );
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" className={s.outline} aria-label="Previous month" onClick={() => goMonth(addMonths(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <h2 className={`text-lg font-semibold min-w-[9.5rem] text-center ${s.text}`}>{monthText(month)}</h2>
        <Button variant="outline" size="icon" className={s.outline} aria-label="Next month" onClick={() => goMonth(addMonths(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" className={s.outline} onClick={() => setEditing({ kind: 'short' })}><Plus className="h-4 w-4 mr-1.5" />Short</Button>
          <Button variant="outline" className={s.outline} onClick={() => setEditing({ kind: 'long' })}><Plus className="h-4 w-4 mr-1.5" />Long video</Button>
          {claude && !isPast && posts && toWrite && <Button className={PRIMARY} onClick={() => openClaude(claudeMonth(channel.title, month))}><Sparkles className="h-4 w-4 mr-1.5" />Write {dayText(`${month}-01`, { month: 'long' })} with Claude</Button>}
        </div>
      </div>
      {posts === null ? <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} /> : !all.length ? (
        <Empty title={`No videos for ${monthText(month)}`}>{channel.ig_id ? 'When you approve reels in Instagram Agent, they appear here for the same dates.' : 'Choose an Instagram account in Account to copy its approved reels, or add a video here.'}</Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => {
              const n = all.filter(f.test).length;
              return (n > 0 || f.key === 'all') && <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => { setFilter(f.key); setPicked([]); }}
                className={`text-sm px-3 py-1 rounded-full border ${filter === f.key ? 'bg-[#6366f1] border-[#6366f1] text-white' : `${s.border} ${s.muted}`}`}>{f.label} {n}</button>;
            })}
            <div className={`flex ml-auto rounded-md border overflow-hidden ${s.border}`}>
              {[['list', List, 'List'], ['month', CalendarDays, 'Month']].map(([key, Icon, name]) => (
                <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)} className={`flex items-center gap-1.5 text-sm px-3 py-1.5 ${view === key ? `${s.soft} ${s.text} font-medium` : s.muted}`}><Icon className="h-4 w-4" />{name}</button>
              ))}
            </div>
          </div>
          <div className={`flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 sticky top-0 z-10 ${s.card}`}>
            {view === 'list' && selectable.length > 0 && <label className={`flex items-center gap-2 text-sm ${s.text}`}>
              <Checkbox checked={selected.length > 0 && selected.length === selectable.length} onCheckedChange={(v) => setPicked(v ? selectable.map((p) => p.yt_id) : [])} />{selected.length ? `${selected.length} selected` : 'Select all'}</label>}
            <div className="ml-auto">
              {selected.length > 0 ? <Button size="sm" className={PRIMARY} disabled={busy} onClick={() => approveMany(selected)}><Check className="h-4 w-4 mr-1.5" />Approve selected</Button>
                : ready.length > 0 ? <Button size="sm" className={PRIMARY} disabled={busy} onClick={() => approveMany(ready)}><Check className="h-4 w-4 mr-1.5" />Approve all {ready.length}</Button>
                  : <span className={`text-sm ${s.muted}`}>No finished video is waiting for approval.</span>}
            </div>
          </div>
          {undated.length > 0 && <section className={`rounded-xl border px-4 py-1 ${s.card}`}><h3 className={`text-sm font-semibold pt-3 ${s.text}`}>No date yet</h3>{undated.map(row)}</section>}
          {view === 'month' ? <MonthGrid month={month} posts={shown.map((p) => ({ ...p, post_id: p.yt_id, topic: p.title }))} empty={[]} onOpen={setOpenId} badgeOf={badge} /> : days.map((date) => (
            <section key={date} className={`rounded-xl border px-4 py-1 sm:flex sm:gap-5 ${s.card}`}>
              <h3 className={`shrink-0 sm:w-16 pt-3 ${s.text}`}><span className="text-2xl font-semibold tabular-nums leading-none">{Number(date.slice(8))}</span>
                <span className={`text-xs ml-1.5 sm:ml-0 sm:block sm:mt-1 ${s.muted}`}>{dayText(date, { weekday: 'long' })}</span></h3>
              <div className="min-w-0 flex-1">{shown.filter((p) => p.date === date).map(row)}</div>
            </section>
          ))}
          {!shown.length && <Empty title="No videos here">Choose another filter.</Empty>}
        </>
      )}
      {open && !editing && <Viewer post={open} testMode={channel.test_mode} onClose={() => setOpenId(null)} onEdit={setEditing} onApprove={approve} reload={load} />}
      {editing && <Editor key={editing.yt_id || editing.kind} post={editing} channel={channel} categories={info.categories} month={month} onClose={() => { setEditing(null); load(); }}
        onSaved={(p) => { setEditing(null); if (p.date && p.date.slice(0, 7) !== month) { setOpenId(null); goMonth(p.date.slice(0, 7)); } load(); }} />}
    </div>
  );
};

// ============== ACCOUNT ==============

export const signIn = async () => {
  try {
    window.location.href = (await api.get('/oauth/youtube/connect')).data.authorization_url;
  } catch (e) {
    toast.error(errorText(e, 'Could not start the YouTube sign-in'));
  }
};

export const Account = ({ channel, info, onChanged }) => {
  const s = useStyles();
  const [form, setForm] = useState(channel);
  const [busy, setBusy] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const save = async (data, done) => {
    setBusy(true);
    try {
      const res = await api.put(`${URL_BASE}/channels/${channel.channel_id}`, data);
      toast.success(done);
      set(Object.fromEntries(Object.keys(data).map((k) => [k, res.data[k]])));
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };
  const setLive = (v) => (!v || window.confirm(`Turn on live posting? Videos you approve will really go public on ${channel.title}.`)) && save({ live_posting: v }, v ? 'Live posting is on' : 'Test mode is on. Videos that had a date on YouTube stay private.');
  const disconnect = async () => {
    if (!window.confirm(`Disconnect ${channel.title}? Approved videos cannot go out until you connect again.`)) return;
    try {
      await api.post('/oauth/youtube/disconnect', null, { params: { channel: channel.channel_id } });
      toast.success(`${channel.title} disconnected`);
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not disconnect'));
    }
  };
  const box = `rounded-xl border p-5 space-y-5 ${s.card}`;
  const label = `block text-sm font-medium ${s.text}`;
  const select = `mt-1 w-full h-9 rounded-md border px-2 text-sm font-normal ${s.input}`;
  const hint = `block mt-1 text-xs font-normal ${s.muted}`;
  const own = ['default_link', 'short_line', 'long_line', 'category', 'post_times', 'about', 'content_plan'];
  return (
    <div className="space-y-5 max-w-3xl">
      <div className={box}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className={`text-sm font-medium ${s.text}`}>YouTube channel</p>
            <p className={`text-sm ${channel.connected ? s.muted : 'text-red-500'}`}>{channel.connected ? `Connected as ${channel.title}` : `The sign-in of ${channel.title} has ended. Press Reconnect.`}</p></div>
          <div className="flex gap-2"><Button variant="outline" className={s.outline} onClick={disconnect}>Disconnect</Button>
            <Button className={PRIMARY} onClick={signIn}><Youtube className="h-4 w-4 mr-1.5" />Reconnect</Button></div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div><p id="yt-live" className={`text-sm font-medium ${s.text}`}>Live posting</p><p className={`text-sm ${s.muted}`}>Off means test mode: no approved video goes public. A long video you upload still goes to YouTube, but stays private.</p></div>
          <Switch aria-labelledby="yt-live" checked={form.live_posting} disabled={busy} onCheckedChange={setLive} />
        </div>
        <label className={label}>Copy approved reels from
          <select className={select} value={form.ig_id} disabled={busy} onChange={(e) => save({ ig_id: e.target.value }, 'Saved')}>
            <option value="">No Instagram account</option>{form.ig_id && !info.instagram_accounts.some((a) => a.ig_id === form.ig_id) && <option value={form.ig_id}>An account outside this project</option>}{info.instagram_accounts.map((a) => <option key={a.ig_id} value={a.ig_id}>@{a.name}</option>)}</select>
          <span className={hint}>Each reel you approve there appears here as a Short for the same date and time. Only the plan is copied: the YouTube video is a different file.</span></label>
      </div>
      <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>Content</h2>
        <label className={label}>Usual link<Input type="url" className={`mt-1 font-normal ${s.input}`} value={form.default_link} onChange={(e) => set({ default_link: e.target.value.trim() })} />
          <span className={hint}>Used when a video has no link of its own.</span></label>
        <label className={label}>First line of a Short's description<Input className={`mt-1 font-normal ${s.input}`} maxLength={300} value={form.short_line} onChange={(e) => set({ short_line: e.target.value })} />
          <span className={hint}>Links there can't be clicked. Add your link to the channel profile in YouTube Studio, Customization.</span></label>
        <label className={label}>Link line of a long video<Input className={`mt-1 font-normal ${s.input}`} maxLength={300} value={form.long_line} onChange={(e) => set({ long_line: e.target.value })} /></label>
        <label className={label}>Usual category<select className={select} value={form.category} onChange={(e) => set({ category: e.target.value })}>{Object.entries(info.categories).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <ListEditor label="Posting times" hint="India time, 24-hour, such as 18:00." items={form.post_times} onChange={(v) => set({ post_times: v })} placeholder="Add a time" />
        <label className={label}>Who speaks on this channel?<Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form.about} onChange={(e) => set({ about: e.target.value })} /></label>
        <label className={label}>What to post about<Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form.content_plan} onChange={(e) => set({ content_plan: e.target.value })} /></label>
        <Button className={PRIMARY} disabled={busy} onClick={() => save(Object.fromEntries(own.map((k) => [k, form[k]])), 'Saved')}>Save</Button>
      </div>
    </div>
  );
};

const YouTubeAgent = ({ inProject = false, onChanged, claude = true }) => {
  const s = useStyles();
  const [params, setParams] = useAgentParams();
  const [info, setInfo] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => { api.get(URL_BASE).then((r) => { setInfo(r.data); setFailed(false); }).catch(() => setFailed(true)); }, []);
  useEffect(() => { load(); }, [load]);
  if (!info) return failed ? <Empty title="Could not load YouTube Agent"><button type="button" className="text-[#6366f1] underline" onClick={load}>Try again</button></Empty> : <Loader2 className={`h-6 w-6 animate-spin mx-auto my-16 ${s.muted}`} />;
  const channel = info.channels.find((c) => c.channel_id === params.get('channel')) || info.channels[0];
  const view = params.get('view') === 'account' && !inProject ? 'account' : 'calendar';
  if (!channel) {
    return (
      <div className={`rounded-xl border p-5 max-w-3xl space-y-3 ${s.card}`}>
        <p className={`text-sm font-medium ${s.text}`}>Connect your YouTube channel</p>
        {info.set_up ? <p className={`text-sm ${s.muted}`}>Google asks which channel to use. It starts in test mode, so nothing goes public until you turn on Live posting.</p>
          : <p className={`text-sm break-words ${s.muted}`}>The Google app is not set up on the server yet. Its redirect address must be {info.redirect_uri}</p>}
        <Button className={PRIMARY} disabled={!info.set_up} onClick={signIn} data-testid="connect-youtube"><Youtube className="h-4 w-4 mr-1.5" />Connect YouTube</Button>
      </div>
    );
  }
  const go = (v, id = channel.channel_id) => setParams({ tab: 'youtube', view: v, channel: id });
  return (
    <div className="space-y-5">
      {channel.test_mode && <div className={`flex items-center gap-2 text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}><AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" /><span>Test mode: approved videos do not go public on {channel.title}. {inProject ? 'A Super Admin can turn on Live posting in Accounts.' : 'Turn on Live posting in Account.'}</span></div>}
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="YouTube channel">
        {info.channels.map((c) => (
          <button key={c.channel_id} type="button" aria-pressed={c === channel} onClick={() => go(view, c.channel_id)}
            className={`inline-flex items-center gap-2 max-w-full rounded-lg border px-3 py-1.5 text-sm ${c === channel ? 'border-[#6366f1] text-[#6366f1] font-medium' : `${s.border} ${s.text}`}`}>
            <Youtube className="h-4 w-4 shrink-0" /><span className="truncate">{c.title}</span>
            <span className={`text-xs font-normal ${c.connected ? s.muted : 'text-red-500'}`}>{!c.connected ? 'Reconnect' : c.test_mode ? 'Test mode' : 'Live'}</span></button>
        ))}
        {!inProject && <Button size="sm" variant="outline" className={s.outline} onClick={signIn}><Plus className="h-4 w-4 mr-1.5" />Add channel</Button>}
      </div>
      {!inProject && <nav className="flex gap-1" aria-label="YouTube">
        {[['calendar', 'Calendar'], ['account', 'Account']].map(([key, name]) => (
          <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => go(key)} data-testid={`youtube-${key}`} className={`text-sm px-3 py-1.5 rounded-md ${view === key ? `${s.soft} ${s.text} font-medium` : s.muted}`}>{name}</button>
        ))}
      </nav>}
      {!channel.connected && view !== 'account' && <p className={`text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>{channel.title} is not connected any more, so videos cannot go out. {inProject ? 'A Super Admin can connect it in Accounts.' : <button type="button" className="text-[#6366f1] font-medium" onClick={() => go('account')}>Open Account</button>}</p>}
      {view === 'calendar' ? <Calendar key={channel.channel_id} channel={channel} info={info} onChanged={onChanged} claude={claude} /> : <Account key={channel.channel_id} channel={channel} info={info} onChanged={load} />}
    </div>
  );
};

export default YouTubeAgent;
