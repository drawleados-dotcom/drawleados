import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, ExternalLink, List, Loader2, MessageCircle, Pencil, Plus, Sparkles, Trash2, X,
} from 'lucide-react';
import api, { API_BASE } from '../../utils/api';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';
import PostComments from './PostComments';
import { Empty, errorText, PRIMARY, Tag, useStyles } from './shared';

// Dates and times here are always India time, the same as the server's.

const CHANNEL = {
  linkedin: { name: 'LinkedIn', max: 3000, formats: ['text', 'image', 'carousel'] },
  instagram: { name: 'Instagram', max: 2200, formats: ['image', 'carousel', 'reel'] },
};
const VIDEO_MAX = 300 * 1024 * 1024;
const STATUS = {
  draft: { label: 'Needs approval', color: '#b45309' },
  making: { label: 'Making the reel', color: '#7c3aed' },
  scheduled: { label: 'Approved', color: '#2563eb' },
  publishing: { label: 'Posting now', color: '#2563eb' },
  published: { label: 'Posted', color: '#15803d' },
  tested: { label: 'Test only, not posted', color: '#71717a' },
  failed: { label: 'Failed', color: '#dc2626' },
  check: { label: 'Check your profile', color: '#dc2626' },
};
const FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'draft', label: 'Needs approval', test: (p) => p.status === 'draft' },
  { key: 'making', label: 'Making', test: (p) => p.status === 'making' },
  { key: 'scheduled', label: 'Approved', test: (p) => ['scheduled', 'publishing'].includes(p.status) },
  { key: 'published', label: 'Posted', test: (p) => p.status === 'published' },
  { key: 'problem', label: 'Problems', test: (p) => ['failed', 'check', 'tested'].includes(p.status) },
];
const FORMAT = { text: 'Text', image: 'Image', carousel: 'Carousel', reel: 'Reel' };
const THEMES = { dark: 'Dark', light: 'Light', green: 'Green' };
const EDITABLE = ['draft', 'making', 'scheduled', 'failed', 'tested'];

const istNow = () => new Date(Date.now() + 5.5 * 3600000).toISOString(); // "2027-01-05T09:30..." in India
const toInstant = (date, time) => `${date}T${time}:00+05:30`;
const isFuture = (p) => !!p.date && new Date(toInstant(p.date, p.time)) > new Date();
const utcDay = (date) => new Date(`${date}T00:00:00Z`);
const dayText = (date, opts) => utcDay(date).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const monthText = (month) => dayText(`${month}-01`, { month: 'long', year: 'numeric' });
const addMonths = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const byTime = (a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);

const reelNote = (channel) => (channel === 'instagram' ? ' For each reel save only the plan: title, caption and video script. Do not make any video yet; I approve the plan first.' : '');
const where = (channel, account) => `channel ${channel}${account ? ` and account ${account}` : ''}`;
const whose = (channel, account) => `${CHANNEL[channel].name}${account ? ` (${account})` : ''}`;
const fillPrompt = (channel, account, month, dates) => `Use the Drawlead tools to complete my ${whose(channel, account)} content calendar for ${monthText(month)}.
Call ai_agents_calendar for ${month} with ${where(channel, account)} first. These days have no post yet, Saturdays and Sundays included: ${dates.join(', ')}. Write a post for every one of them and leave the posts I already have as they are. Match their style and mix of formats, and do not repeat their topics. Show me a short plan (date, title, format), and after I say yes save them all with ai_agents_save_posts, ${where(channel, account)}.${reelNote(channel)} Then check that no day is left empty.`;
const claudePrompt = (channel, account, month) => `Use the Drawlead tools to write my ${whose(channel, account)} content calendar for ${monthText(month)}.
Call ai_agents_calendar for ${month} with ${where(channel, account)} first. I want a post on every day of the month, Saturdays and Sundays included. Ask me your questions in one message, show me the plan, and after I say yes write every post (${CHANNEL[channel].formats.join(', ')}) and save them all with ai_agents_save_posts, ${where(channel, account)}.${reelNote(channel)} I will approve them in Drawlead OS.`;

const reelPrompt = (account) => `Use the Drawlead tools to make my approved Instagram reels${account ? ` for account ${account}` : ''}.
Call ai_agents_next_reel${account ? ` with account ${account}` : ''}. Make that reel with the reel_prompt it returns and save it with ai_agents_save_reel. Then call ai_agents_next_reel again and go on, without asking me in between, until no reel is left. At the end tell me which reel numbers are done.`;
const openClaude = (text) => {
  navigator.clipboard?.writeText(text).catch(() => {});
  window.open(`https://claude.ai/new?q=${encodeURIComponent(text)}`, '_blank', 'noopener');
  toast.success('Claude is open in a new tab. The request is also copied, in case the box is empty.');
};
const isPlan = (p) => p.format === 'reel' && p.video?.status !== 'ready'; // approved before its video exists

// The server draws the slide; it needs our login, so it can't be a plain <img src>.
const SlideImage = ({ post, index = 0, width, className = '' }) => {
  const s = useStyles();
  const box = useRef(null);
  const [seen, setSeen] = useState(false);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const watch = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); watch.disconnect(); } }, { rootMargin: '300px' });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    if (!seen) return undefined;
    let made = '';
    let gone = false;
    setUrl('');
    setFailed(false);
    api.get(`/ai-agents/posts/${post.post_id}/slides/${index}`, { params: { w: width, v: `${post.rev}${post.sign}` }, responseType: 'blob' })
      .then((r) => { if (!gone) { made = URL.createObjectURL(r.data); setUrl(made); } })
      .catch(() => !gone && setFailed(true));
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [seen, post.post_id, post.rev, post.sign, index, width]);
  return (
    <div ref={box} className={`aspect-[4/5] rounded-md overflow-hidden flex items-center justify-center ${s.soft} ${className}`}>
      {url ? <img src={url} alt={post.slides[index]?.heading || `Slide ${index + 1}`} className="w-full h-full object-cover" />
        : failed ? <span className={`text-xs p-1 text-center ${s.muted}`}>No preview</span>
          : <Loader2 className={`h-4 w-4 animate-spin ${s.muted}`} />}
    </div>
  );
};

// ============== EDIT ==============

const blankSlide = () => ({ heading: '', text: '', points: '' });
const toForm = (post, month, channel) => {
  const today = istNow().slice(0, 10);
  const tomorrow = new Date(utcDay(today).getTime() + 86400000).toISOString().slice(0, 10);
  const first = month > today.slice(0, 7) ? `${month}-01` : tomorrow;
  return {
    topic: post.topic || '', body: post.body || '', format: post.format || CHANNEL[channel].formats[0], theme: post.theme || 'dark',
    date: post.post_id ? post.date || '' : post.date || first, time: post.time || '09:30',
    video: post.video || null, script: post.video_script || '',
    slides: (post.slides || (channel === 'instagram' ? [blankSlide()] : [])).map((x) => ({ ...x, points: (x.points || []).join('\n') })),
  };
};

// A file can be larger than one request may be, so it goes up in pieces.
export const uploadVideo = async (file, onProgress, kind = 'video') => {
  const { data: m } = await api.post('/ai-agents/media', { name: file.name, size: file.size, kind });
  const count = Math.ceil(file.size / m.chunk);
  for (let n = 0; n < count; n += 1) {
    const send = () => api.put(`/ai-agents/media/${m.media_id}/${n}`, file.slice(n * m.chunk, (n + 1) * m.chunk), { headers: { 'Content-Type': 'application/octet-stream' } });
    try {
      await send();
    } catch (e) {
      if (e.response && e.response.status < 500) throw e;
      await send(); // the same piece again does no harm
    }
    onProgress(Math.round((100 * (n + 1)) / count));
  }
  const { data: video } = await api.post(`/ai-agents/media/${m.media_id}/finish`);
  return { ...video, media_id: m.media_id };
};

const VideoField = ({ video, onChange, onBusy }) => {
  const s = useStyles();
  const [progress, setProgress] = useState(null);
  const pick = async (file) => {
    if (!file) return;
    if (file.size > VIDEO_MAX) { toast.error('The video can have at most 300 MB'); return; }
    setProgress(0);
    onBusy(true);
    try {
      onChange(await uploadVideo(file, setProgress));
    } catch (e) {
      toast.error(errorText(e, 'The upload stopped. Please try again.'));
    } finally {
      setProgress(null);
      onBusy(false);
    }
  };
  return (
    <div className={`rounded-lg border p-3 ${s.border}`}>
      <p className="text-sm font-medium">Video</p>
      <p className={`text-sm mt-0.5 break-words ${s.muted}`}>
        {progress !== null ? `Uploading ${progress}%` : video?.status === 'ready' ? `${video.name} (${Math.max(1, Math.round(video.size / 1048576))} MB)`
          : video?.status === 'fetching' ? 'Getting the video from the link Claude gave' : video?.status === 'failed' ? video.error : 'MP4 or MOV, 3 seconds to 15 minutes, at most 300 MB. Upright 9:16 looks best.'}</p>
      {progress !== null ? <div className={`h-1.5 rounded mt-2 ${s.soft}`}><div className="h-1.5 rounded bg-[#6366f1]" style={{ width: `${progress}%` }} /></div> : (
        <input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" aria-label="Video file" className="mt-2 text-sm max-w-full" onChange={(e) => pick(e.target.files[0])} />
      )}
    </div>
  );
};

const PostEditor = ({ post, month, channel, account, onClose, onSaved }) => {
  const s = useStyles();
  const [form, setForm] = useState(() => toForm(post, month, channel));
  const POST_MAX = CHANNEL[channel].max;
  const [busy, setBusy] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setFormat = (format) => {
    const need = { image: 1, carousel: 2 }[format] || 0;
    const slides = [...form.slides];
    while (slides.length < need) slides.push(blankSlide());
    set({ format, slides });
  };
  const setSlide = (i, patch) => set({ slides: form.slides.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  const shown = ['text', 'reel'].includes(form.format) ? [] : form.format === 'image' ? form.slides.slice(0, 1) : form.slides;
  const save = async () => {
    setBusy(true);
    const data = {
      channel, account, topic: form.topic, body: form.body, format: form.format, theme: form.theme,
      ...(form.format === 'reel' && { video_script: form.script, ...(form.video?.media_id && { video_id: form.video.media_id }) }),
      planned_at: form.date ? toInstant(form.date, form.time || '09:30') : null,
      slides: shown.map((x) => ({ ...x, points: x.points.split('\n').map((t) => t.trim()).filter(Boolean) })),
    };
    try {
      const res = await (post.post_id ? api.put(`/ai-agents/posts/${post.post_id}`, data) : api.post('/ai-agents/posts', data));
      toast.success(post.status === 'scheduled' ? 'Saved. Approve it again to put it back on the schedule.' : 'Saved');
      onSaved(res.data);
    } catch (e) {
      toast.error(errorText(e, 'Could not save the post'));
    } finally {
      setBusy(false);
    }
  };
  const label = `block text-sm ${s.text}`;
  const select = `mt-1 w-full h-9 rounded-md border px-2 text-sm ${s.input}`;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-2xl max-h-[90vh] overflow-y-auto`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{post.post_id ? 'Edit post' : 'New post'}</DialogTitle></DialogHeader>
        <label className={label}>Title
          <Input className={`mt-1 ${s.input}`} value={form.topic} onChange={(e) => set({ topic: e.target.value })} /></label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <label className={label}>Date
            <Input type="date" className={`mt-1 ${s.input}`} value={form.date} onChange={(e) => set({ date: e.target.value })} /></label>
          <label className={label}>Time (India)
            <Input type="time" className={`mt-1 ${s.input}`} value={form.time} onChange={(e) => set({ time: e.target.value })} /></label>
          <label className={label}>Format
            <select className={select} value={form.format} onChange={(e) => setFormat(e.target.value)}>
              {CHANNEL[channel].formats.map((k) => <option key={k} value={k}>{FORMAT[k]}</option>)}
            </select></label>
          {shown.length > 0 && (
            <label className={label}>Colour
              <select className={select} value={form.theme} onChange={(e) => set({ theme: e.target.value })}>
                {Object.entries(THEMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>
          )}
        </div>
        {form.format === 'reel' && <VideoField video={form.video} onBusy={setBusy} onChange={(video) => set({ video })} />}
        <label className={label}>{channel === 'instagram' ? 'Caption' : 'Post'}
          <Textarea rows={10} className={`mt-1 ${s.input}`} value={form.body} onChange={(e) => set({ body: e.target.value })} /></label>
        <p className={`text-xs ${form.body.length > POST_MAX ? 'text-red-500' : s.muted}`}>{form.body.length} / {POST_MAX}</p>
        {form.format === 'reel' && (
          <label className={label}>Video script (only for you)
            <Textarea rows={5} className={`mt-1 ${s.input}`} value={form.script} onChange={(e) => set({ script: e.target.value })} /></label>
        )}
        {shown.map((slide, i) => (
          <div key={i} className={`rounded-lg border p-3 space-y-2 ${s.border}`}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">{form.format === 'image' ? 'Picture' : `Slide ${i + 1}`}</span>
              {form.format === 'carousel' && shown.length > 2 && (
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove slide ${i + 1}`}
                  onClick={() => set({ slides: form.slides.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></Button>
              )}
            </div>
            <Input aria-label={`Slide ${i + 1} heading`} placeholder="Heading" maxLength={90} className={s.input} value={slide.heading} onChange={(e) => setSlide(i, { heading: e.target.value })} />
            <Textarea aria-label={`Slide ${i + 1} text`} placeholder="Text" rows={2} maxLength={240} className={s.input} value={slide.text} onChange={(e) => setSlide(i, { text: e.target.value })} />
            <Textarea aria-label={`Slide ${i + 1} points`} placeholder="Numbered points, one per line (up to 5)" rows={3} className={s.input} value={slide.points} onChange={(e) => setSlide(i, { points: e.target.value })} />
          </div>
        ))}
        {form.format === 'carousel' && shown.length < 10 && (
          <Button type="button" variant="outline" className={s.outline} onClick={() => set({ slides: [...form.slides, blankSlide()] })}><Plus className="h-4 w-4 mr-1.5" />Add slide</Button>
        )}
        <DialogFooter><Button className={PRIMARY} disabled={busy || !form.body.trim() || form.body.length > POST_MAX} onClick={save}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ============== VIEW ==============

const VideoPlayer = ({ post }) => {
  const s = useStyles();
  const status = post.video?.status;
  const [src, setSrc] = useState('');
  useEffect(() => {
    let gone = false;
    setSrc('');
    if (status === 'ready') {
      api.post(`/ai-agents/posts/${post.post_id}/video-link`).then((r) => !gone && setSrc(new URL(r.data.path, API_BASE.startsWith('http') ? API_BASE : window.location.origin).href)).catch(() => {});
    }
    return () => { gone = true; };
  }, [post.post_id, post.rev, status]);
  const note = { ready: 'Loading the video', fetching: 'Getting the video', failed: post.video?.error, removed: 'The video is on Instagram' }[status] || 'No video yet';
  return (
    <div className={`aspect-[9/16] w-full max-w-[260px] mx-auto rounded-md overflow-hidden flex items-center justify-center ${s.soft}`}>
      {src ? <video src={src} controls playsInline preload="metadata" className="w-full h-full object-contain" /> : <span className={`text-sm p-4 text-center ${s.muted}`}>{note}</span>}
    </div>
  );
};

const ChangeReel = ({ busy, onSend }) => {
  const s = useStyles();
  const [text, setText] = useState('');
  return (
    <details className="mt-4"><summary className="cursor-pointer font-medium">Ask for a change</summary>
      <Textarea aria-label="What should change in this reel" rows={3} maxLength={2000} className={`mt-2 ${s.input}`} placeholder="Example: slower voice, and show the price earlier" value={text} onChange={(e) => setText(e.target.value)} />
      <p className={`text-xs mt-1 ${s.muted}`}>The reel comes off the schedule. When Claude has made the new video, it goes back on by itself.</p>
      <Button size="sm" variant="outline" className={`mt-2 ${s.outline}`} disabled={busy || !text.trim()} onClick={() => onSend(text)}>Save the change</Button>
    </details>
  );
};

const PostViewer = ({ post, position, onMove, onClose, onEdit, onApprove, reload }) => {
  const s = useStyles();
  const [, setParams] = useSearchParams();
  const [slide, setSlide] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setSlide(0); }, [post.post_id]);
  const st = STATUS[post.status] || STATUS.draft;
  const base = `/ai-agents/posts/${post.post_id}`;
  const count = post.slides.length;
  const index = Math.min(slide, Math.max(0, count - 1));
  const act = async (call, done, close) => {
    setBusy(true);
    try {
      await call();
      if (done) toast.success(done);
      if (close) onClose();
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Please try again.'));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const canApprove = ['draft', 'failed', 'tested'].includes(post.status);
  const { name } = CHANNEL[post.channel];
  const noVideo = isPlan(post);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text} max-w-4xl max-h-[92vh] overflow-y-auto`} aria-describedby={undefined} data-testid="post-viewer">
        <DialogHeader>
          <DialogTitle className="pr-6 text-left leading-snug">{post.topic || 'Post without a title'}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Tag color={st.color}>{st.label}</Tag>
          <span className={s.muted}>{post.date ? `${dayText(post.date, { weekday: 'long', day: 'numeric', month: 'long' })}, ${post.time}` : 'No date yet'}</span>
          <span className={s.muted}>{FORMAT[post.format]}{post.reel_no ? ` ${post.reel_no}` : ''}</span>
        </div>
        {post.change_request && <p className="text-sm break-words"><span className="font-medium">Change asked:</span> {post.change_request}</p>}
        {post.error && <p className="text-sm text-red-500 break-words">{post.error}</p>}
        <div className={count || post.format === 'reel' ? 'grid md:grid-cols-[320px_1fr] gap-5' : ''}>
          {post.format === 'reel' && <VideoPlayer post={post} />}
          {count > 0 && (
            <div>
              <SlideImage post={post} index={index} width={720} className="w-full max-w-[320px] mx-auto" />
              {count > 1 && (
                <div className="flex items-center justify-center gap-3 mt-2">
                  <Button variant="ghost" size="icon" aria-label="Previous slide" disabled={index === 0} onClick={() => setSlide(index - 1)}><ChevronLeft className="h-4 w-4" /></Button>
                  <span className={`text-sm ${s.muted}`}>{index + 1} / {count}</span>
                  <Button variant="ghost" size="icon" aria-label="Next slide" disabled={index === count - 1} onClick={() => setSlide(index + 1)}><ChevronRight className="h-4 w-4" /></Button>
                </div>
              )}
            </div>
          )}
          <div className="min-w-0 max-w-[68ch] text-sm">
            <p className="whitespace-pre-wrap break-words">{post.body}</p>
            {post.video_script && (
              <details className="mt-4" open={noVideo}><summary className="cursor-pointer font-medium">Video script</summary>
                <p className={`mt-1 whitespace-pre-wrap break-words ${s.muted}`}>{post.video_script}</p></details>
            )}
            {post.format === 'reel' && EDITABLE.includes(post.status) && isFuture(post) && (!noVideo || post.status === 'making') && (
              <ChangeReel key={`${post.post_id}${post.status}`} busy={busy} onSend={(text) => act(() => api.post(`${base}/change`, { text }), 'Saved. Claude can make the new video now.')} />
            )}
          </div>
        </div>
        {post.status === 'published' && post.channel === 'linkedin' && <PostComments key={post.post_id} post={post} onChanged={reload} />}
        <div className={`flex flex-wrap items-center gap-2 border-t pt-4 ${s.border}`}>
          {canApprove && (isFuture(post)
            ? <Button size="sm" className={PRIMARY} disabled={busy} onClick={() => act(() => onApprove([post]))}><Check className="h-4 w-4 mr-1.5" />{noVideo ? 'Approve plan' : 'Approve'}</Button>
            : <Button size="sm" className={PRIMARY} onClick={() => onEdit(post)}>{post.date ? 'Choose a new date' : 'Choose a date'}</Button>)}
          {canApprove && noVideo && post.video?.status !== 'fetching' && <Button size="sm" variant="outline" className={s.outline} onClick={() => onEdit(post)}>Upload my own video</Button>}
          {['scheduled', 'making'].includes(post.status) && <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={() => act(() => api.post(`${base}/unschedule`), 'Approval removed')}>Remove approval</Button>}
          {EDITABLE.includes(post.status) && (
            <>
              <Button size="sm" variant="outline" className={s.outline} onClick={() => onEdit(post)}><Pencil className="h-4 w-4 mr-1.5" />Edit</Button>
              <Button size="sm" variant="outline" className={s.outline} disabled={busy}
                onClick={() => window.confirm('Delete this post?') && act(() => api.delete(base), 'Deleted', true)}><Trash2 className="h-4 w-4 mr-1.5" />Delete</Button>
            </>
          )}
          {post.status === 'check' && (
            <>
              <Button size="sm" className={PRIMARY} disabled={busy} onClick={() => act(() => api.post(`${base}/resolve`, { is_live: true }), 'Marked as posted')}>It is on {name}</Button>
              <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={() => act(() => api.post(`${base}/resolve`, { is_live: false }), 'Moved back to drafts')}>It is not there</Button>
            </>
          )}
          {post.channel === 'instagram' && (
            <Button size="sm" variant="outline" className={s.outline} onClick={() => setParams({ tab: 'instagram', view: 'replies', post: post.post_id })}>
              <MessageCircle className="h-4 w-4 mr-1.5" />{post.auto_reply ? 'Auto reply is on' : 'Set up auto reply'}</Button>
          )}
          {post.link && (
            <Button size="sm" variant="outline" className={s.outline} asChild>
              <a href={post.link} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4 mr-1.5" />View on {name}</a>
            </Button>
          )}
          <div className="flex items-center gap-1 ml-auto">
            <Button variant="ghost" size="icon" aria-label="Previous post" disabled={!position.prev} onClick={() => onMove(position.prev)}><ChevronLeft className="h-4 w-4" /></Button>
            <span className={`text-sm whitespace-nowrap ${s.muted}`}>Post {position.n} of {position.total}</span>
            <Button variant="ghost" size="icon" aria-label="Next post" disabled={!position.next} onClick={() => onMove(position.next)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

// ============== LIST AND MONTH ==============

const canApproveNow = (p) => p.status === 'draft' && isFuture(p);

const PostRow = ({ post, checked, onCheck, onOpen, onApprove, busy }) => {
  const s = useStyles();
  const st = STATUS[post.status] || STATUS.draft;
  return (
    <div className={`flex items-start gap-3 py-3 border-t first:border-t-0 ${s.border}`} data-testid={`post-${post.post_id}`}>
      <Checkbox aria-label={`Select ${post.topic || 'post'}`} className="mt-1 shrink-0" checked={checked} disabled={!EDITABLE.includes(post.status)} onCheckedChange={onCheck} />
      <button type="button" onClick={onOpen} className="flex items-start gap-3 min-w-0 flex-1 text-left">
        {post.slides.length > 0 && <SlideImage post={post} width={160} className="w-14 shrink-0" />}
        <span className="min-w-0 flex-1">
          <span className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs ${s.muted}`}>
            {post.time && <span className="tabular-nums">{post.time}</span>}
            <Tag color={st.color}>{st.label}</Tag>
            <span>{FORMAT[post.format]}{post.reel_no ? ` ${post.reel_no}` : ''}{post.format === 'carousel' && `, ${post.slides.length} slides`}</span>
            {post.format === 'reel' && !['ready', 'removed'].includes(post.video?.status) && <span>{post.video?.status === 'fetching' ? 'Getting the video' : post.video?.status === 'failed' ? 'The video did not arrive' : 'Plan only, no video yet'}</span>}
            {post.change_request && <span>Change asked</span>}
            {post.auto_reply && <span>Auto reply on</span>}
            {post.comments_waiting > 0 && <span className="text-[#6366f1] font-medium">{post.comments_waiting} to reply</span>}
          </span>
          <span className={`block text-sm font-medium mt-1 break-words ${s.text}`}>{post.topic || 'Post without a title'}</span>
          <span className={`text-sm line-clamp-2 break-words ${s.muted}`}>{post.body}</span>
        </span>
      </button>
      {post.link && (
        <a href={post.link} target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center gap-1.5 text-sm text-[#6366f1] py-1">
          <ExternalLink className="h-4 w-4" /><span className="sr-only sm:not-sr-only">Open post</span></a>
      )}
      {canApproveNow(post) && (
        <Button size="sm" variant="outline" className={`shrink-0 ${s.outline}`} disabled={busy} onClick={onApprove}>
          <Check className="h-4 w-4 sm:mr-1.5" /><span className="sr-only sm:not-sr-only">{isPlan(post) ? 'Approve plan' : 'Approve'}</span></Button>
      )}
    </div>
  );
};

const datesOf = (month) => {
  const first = utcDay(`${month}-01`);
  const n = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
};

const MonthGrid = ({ month, posts, empty, onOpen, onAdd }) => {
  const s = useStyles();
  const first = utcDay(`${month}-01`);
  const lead = (first.getUTCDay() + 6) % 7; // weeks start on Monday
  const today = istNow().slice(0, 10);
  const cells = [...Array(lead).fill(null), ...datesOf(month)];
  while (cells.length % 7) cells.push(null);
  return (
    <div className="overflow-x-auto">
      <div className={`grid grid-cols-7 min-w-[760px] border-l border-t rounded-lg overflow-hidden ${s.border}`}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className={`px-2 py-1.5 text-xs font-medium border-r border-b ${s.border} ${s.muted} ${s.soft}`}>{d}</div>)}
        {cells.map((date, i) => (
          <div key={date || `x${i}`} className={`min-h-[104px] p-1.5 border-r border-b space-y-1 ${s.border} ${date ? '' : s.soft}`}>
            {date && <span className={`inline-block text-xs tabular-nums px-1.5 py-0.5 rounded-full ${date === today ? 'bg-[#6366f1] text-white' : s.muted}`}>{Number(date.slice(8))}</span>}
            {date && posts.filter((p) => p.date === date).map((p) => (
              <button key={p.post_id} type="button" onClick={() => onOpen(p.post_id)} title={`${p.topic || 'Post'} (${STATUS[p.status]?.label})`}
                className={`flex items-center gap-1.5 w-full text-left text-xs rounded px-1.5 py-1 ${s.soft} ${s.text}`}>
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: STATUS[p.status]?.color }} />
                <span className="tabular-nums shrink-0">{p.time}</span><span className="truncate">{p.topic || p.body}</span>
              </button>
            ))}
            {empty.includes(date) && (
              <button type="button" onClick={() => onAdd(date)} className={`flex items-center gap-1 w-full text-left text-xs rounded border border-dashed px-1.5 py-1 ${s.border} ${s.muted}`} aria-label={`No post on ${date}. Add one`}>
                <Plus className="h-3 w-3" />No post</button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

// ============== TAB ==============

const ContentCalendar = ({ channel, data, onChanged }) => {
  const { ig_id: igId, name: accountName, drawlead_logo: logo } = channel === 'instagram' ? data.instagram : {};
  const sign = igId && !logo ? accountName : ''; // what the pictures are signed with, so an old one is not shown from the cache
  const s = useStyles();
  const [params, setParams] = useSearchParams();
  const month = /^20\d\d-(0[1-9]|1[0-2])$/.test(params.get('month') || '') ? params.get('month') : data.channels[channel].month;
  const [posts, setPosts] = useState(null);
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState('list');
  const [picked, setPicked] = useState([]);
  const [openId, setOpenId] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const wanted = useRef(month); // ignore a slow answer for a month we already left
  wanted.current = month;

  const load = useCallback(() => {
    api.get('/ai-agents/posts', { params: { month, channel, account: igId } })
      .then((r) => { if (wanted.current === month) setPosts(r.data.map((p) => ({ ...p, sign }))); })
      .catch((e) => { if (wanted.current === month) { setPosts((p) => p || []); toast.error(errorText(e, 'Could not load the posts')); } });
  }, [month, channel, igId, sign]);
  useEffect(() => { setPosts(null); setPicked([]); load(); }, [load]);
  // Claude saves posts from another tab: show them when the user comes back.
  useEffect(() => {
    const back = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [load]);
  const fetching = !!posts?.some((p) => p.video?.status === 'fetching');
  useEffect(() => {
    if (!fetching) return undefined;
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [fetching, load]);
  const reload = () => { load(); onChanged(); };
  const goMonth = (m) => setParams({ tab: channel, view: 'calendar', month: m });

  const dated = useMemo(() => (posts || []).filter((p) => p.date).sort(byTime), [posts]);
  const undated = useMemo(() => (posts || []).filter((p) => !p.date), [posts]);
  const test = FILTERS.find((f) => f.key === filter).test;
  const shown = dated.filter(test);
  const shownUndated = undated.filter(test);
  const inOrder = [...shownUndated, ...shown];
  const all = [...undated, ...dated];
  const waiting = dated.filter(canApproveNow);
  const toMake = dated.filter((p) => p.status === 'making' && p.video?.status !== 'fetching' && isFuture(p)).length;
  const selected = all.filter((p) => picked.includes(p.post_id) && EDITABLE.includes(p.status));
  const selectable = inOrder.filter((p) => EDITABLE.includes(p.status));
  const lateForLogin = channel === 'linkedin' && data.linkedin.connected // Instagram renews by itself
    ? dated.filter((p) => ['draft', 'scheduled'].includes(p.status) && new Date(toInstant(p.date, p.time)) > new Date(data.linkedin.expires_at)).length : 0;
  const open = all.find((p) => p.post_id === openId);
  const at = inOrder.findIndex((p) => p.post_id === openId);

  const approve = async (list) => {
    setBusy(true);
    try {
      const { data: r } = await api.post('/ai-agents/posts/approve', { items: list.map((p) => ({ post_id: p.post_id, rev: p.rev })) });
      if (r.approved) toast.success(`${r.approved === 1 ? 'Approved' : `${r.approved} posts approved`}${r.making ? `. ${r.making === 1 ? 'The reel' : `${r.making} reels`} can be made now.` : ''}`);
      if (r.skipped.length) toast.error(r.skipped.length === 1 ? r.skipped[0].reason : `${r.skipped.length} posts were not approved: ${r.skipped[0].reason}`);
      setPicked([]);
    } catch (e) {
      toast.error(errorText(e, 'Could not approve. Please try again.'));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const approveMany = (list) => {
    const { name } = CHANNEL[channel];
    const what = data.channels[channel].test_mode ? `Test mode is on, so they will not reach ${name}.` : `Each one goes out on ${igId ? `@${accountName}` : `your ${name} profile`} at its date and time.`;
    const plans = list.filter(isPlan).length;
    const note = plans ? ` ${plans} ${plans === 1 ? 'is a reel plan' : 'are reel plans'}: Claude makes the video and it goes on the schedule without asking you again.` : '';
    if (window.confirm(`Approve ${list.length} ${list.length === 1 ? 'post' : 'posts'}? ${what}${note}`)) return approve(list);
    return undefined;
  };
  const approveOne = (list) => (isPlan(list[0]) ? approveMany(list) : approve(list)); // a plan's reel goes out without another question
  const deletePicked = async () => {
    if (!window.confirm(`Delete ${selected.length} ${selected.length === 1 ? 'post' : 'posts'}? This can't be undone.`)) return;
    setBusy(true);
    try {
      const { data: r } = await api.post('/ai-agents/posts/delete', { post_ids: selected.map((p) => p.post_id) });
      toast.success(`${r.deleted} deleted`);
      setPicked([]);
    } catch (e) {
      toast.error(errorText(e, 'Could not delete. Please try again.'));
    } finally {
      setBusy(false);
      reload();
    }
  };
  const askClaude = () => {
    const text = dated.length ? fillPrompt(channel, igId && accountName, month, empty) : claudePrompt(channel, igId && accountName, month);
    openClaude(text);
  };

  const row = (p) => (
    <PostRow key={p.post_id} post={p} busy={busy} checked={picked.includes(p.post_id)} onOpen={() => setOpenId(p.post_id)} onApprove={() => approveOne([p])}
      onCheck={(v) => setPicked((ids) => (v ? [...ids, p.post_id] : ids.filter((x) => x !== p.post_id)))} />
  );
  const isPast = month < istNow().slice(0, 7);
  // Every day should have a post, so the ones without are listed too.
  const today = istNow().slice(0, 10);
  const empty = dated.length ? datesOf(month).filter((d) => d > today && !dated.some((p) => p.date === d)) : [];
  const days = [...new Set([...shown.map((p) => p.date), ...(filter === 'all' ? empty : [])])].sort();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" className={s.outline} aria-label="Previous month" onClick={() => goMonth(addMonths(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <h2 className={`text-lg font-semibold min-w-[9.5rem] text-center ${s.text}`} data-testid="calendar-month">{monthText(month)}</h2>
        <Button variant="outline" size="icon" className={s.outline} aria-label="Next month" onClick={() => goMonth(addMonths(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" className={s.outline} onClick={() => setEditing({})}><Plus className="h-4 w-4 mr-1.5" />New post</Button>
          {!isPast && posts !== null && (!dated.length || empty.length > 0) && (
            <Button className={PRIMARY} onClick={askClaude}><Sparkles className="h-4 w-4 mr-1.5" />
              {dated.length ? `Write ${empty.length} empty ${empty.length === 1 ? 'day' : 'days'} with Claude` : `Write ${dayText(`${month}-01`, { month: 'long' })} with Claude`}</Button>
          )}
        </div>
      </div>

      {toMake > 0 && (
        <div className={`flex flex-wrap items-center justify-between gap-3 text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`} data-testid="reels-to-make">
          <span>{toMake} approved {toMake === 1 ? 'reel is' : 'reels are'} waiting for a video. Finished reels go on the schedule by themselves.</span>
          <Button size="sm" className={PRIMARY} onClick={() => openClaude(reelPrompt(igId && accountName))}><Sparkles className="h-4 w-4 mr-1.5" />Make {toMake === 1 ? 'it' : 'them'} with Claude</Button>
        </div>
      )}

      {lateForLogin > 0 && (
        <div className={`flex items-start gap-2 text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
          <span>{lateForLogin} {lateForLogin === 1 ? 'post is' : 'posts are'} planned after your LinkedIn sign-in ends on {new Date(data.linkedin.expires_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}. Reconnect in Account before that day, or they will fail.</span>
        </div>
      )}

      {posts === null ? <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} /> : all.length === 0 ? (
        <Empty title={`No posts for ${monthText(month)}`}>{isPast ? 'Nothing was planned in this month.' : 'Claude can plan and write the whole month. It asks a few questions first, then the posts appear here for approval.'}</Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => {
              const n = all.filter(f.test).length;
              return (n > 0 || f.key === 'all') && (
                <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => { setFilter(f.key); setPicked([]); }}
                  className={`text-sm px-3 py-1 rounded-full border ${filter === f.key ? 'bg-[#6366f1] border-[#6366f1] text-white' : `${s.border} ${s.muted}`}`}>{f.label} {n}</button>
              );
            })}
            <div className={`flex ml-auto rounded-md border overflow-hidden ${s.border}`}>
              {[['list', List, 'List'], ['month', CalendarDays, 'Month']].map(([key, Icon, name]) => (
                <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
                  className={`flex items-center gap-1.5 text-sm px-3 py-1.5 ${view === key ? `${s.soft} ${s.text} font-medium` : s.muted}`}><Icon className="h-4 w-4" />{name}</button>
              ))}
            </div>
          </div>

          <div className={`flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 sticky top-0 z-10 ${s.card}`}>
            {view === 'list' && selectable.length > 0 && (
              <label className={`flex items-center gap-2 text-sm ${s.text}`}>
                <Checkbox checked={selected.length > 0 && selectable.every((p) => picked.includes(p.post_id))}
                  onCheckedChange={(v) => setPicked(v ? selectable.map((p) => p.post_id) : [])} />
                {selected.length ? `${selected.length} selected` : 'Select all'}
              </label>
            )}
            <div className="flex flex-wrap gap-2 ml-auto">
              {selected.length > 0 ? (
                <>
                  <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={deletePicked}><Trash2 className="h-4 w-4 mr-1.5" />Delete selected</Button>
                  <Button size="sm" className={PRIMARY} disabled={busy || !selected.some((p) => p.status !== 'scheduled')}
                    onClick={() => approveMany(selected.filter((p) => p.status !== 'scheduled'))}><Check className="h-4 w-4 mr-1.5" />Approve selected</Button>
                </>
              ) : waiting.length > 0
                ? <Button size="sm" className={PRIMARY} disabled={busy} onClick={() => approveMany(waiting)}><Check className="h-4 w-4 mr-1.5" />Approve all {waiting.length}</Button>
                : <span className={`text-sm ${s.muted}`}>Nothing is waiting for approval in this month.</span>}
            </div>
          </div>

          {shownUndated.length > 0 && (
            <section className={`rounded-xl border px-4 py-1 ${s.card}`}>
              <h3 className={`text-sm font-semibold pt-3 ${s.text}`}>No date yet</h3>
              {shownUndated.map(row)}
            </section>
          )}
          {view === 'month' ? <MonthGrid month={month} posts={shown} empty={filter === 'all' ? empty : []} onOpen={setOpenId} onAdd={(date) => setEditing({ date })} /> : days.map((date) => (
            <section key={date} className={`rounded-xl border px-4 py-1 sm:flex sm:gap-5 ${s.card}`} data-testid={`day-${date}`}>
              <h3 className={`shrink-0 sm:w-16 pt-3 ${s.text}`}>
                <span className="text-2xl font-semibold tabular-nums leading-none">{Number(date.slice(8))}</span>
                <span className={`text-xs ml-1.5 sm:ml-0 sm:block sm:mt-1 ${s.muted}`}>{dayText(date, { weekday: 'long' })}</span>
              </h3>
              <div className="min-w-0 flex-1">
                {shown.filter((p) => p.date === date).map(row)}
                {filter === 'all' && empty.includes(date) && (
                  <div className={`flex items-center justify-between gap-3 py-3 text-sm ${s.muted}`}>No post yet
                    <Button size="sm" variant="outline" className={s.outline} onClick={() => setEditing({ date })}><Plus className="h-4 w-4 mr-1.5" />Add post</Button></div>
                )}
              </div>
            </section>
          ))}
          {inOrder.length === 0 && <Empty title="No posts here">Choose another filter.</Empty>}
        </>
      )}

      {open && !editing && (
        <PostViewer post={open} onClose={() => setOpenId(null)} onMove={setOpenId} onEdit={setEditing} onApprove={approveOne} reload={reload}
          position={{ n: at + 1 || 1, total: Math.max(inOrder.length, 1), prev: inOrder[at - 1]?.post_id, next: at >= 0 ? inOrder[at + 1]?.post_id : undefined }} />
      )}
      {editing && (
        <PostEditor key={editing.post_id || 'new'} post={editing} month={month} channel={channel} account={igId} onClose={() => setEditing(null)}
          onSaved={(p) => { setEditing(null); if (p.date && p.date.slice(0, 7) !== month) { setOpenId(null); goMonth(p.date.slice(0, 7)); } reload(); }} />
      )}
    </div>
  );
};

export default ContentCalendar;
