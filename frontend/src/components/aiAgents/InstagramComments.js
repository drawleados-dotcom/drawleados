import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ExternalLink, Loader2, RotateCcw, Send, Sparkles, Undo2, X } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { Empty, errorText, PRIMARY, useStyles, when } from './shared';

const REPLY_MAX = 300;
const AUTO = {
  missed: 'Found late. No automatic reply went out yet.',
  pending: 'Automatic reply is waiting to go out',
  sending: 'Automatic reply is going out',
  done: 'Answered automatically',
  repeat: 'This person already got the automatic message for this post',
  failed: 'Automatic reply failed',
  unclear: 'Automatic reply may not have arrived',
};

const CommentRow = ({ comment, instant, canSend, onChanged }) => {
  const s = useStyles();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const base = `/ai-agents/instagram/comments/${encodeURIComponent(comment.comment_id)}`;
  const automatic = ['pending', 'sending'].includes(comment.auto);
  const waiting = comment.status === 'waiting' && !automatic;
  const run = async (name, call, done) => {
    setBusy(name);
    try {
      await call();
      if (done) toast.success(done);
      if (name !== 'suggest') await onChanged();
    } catch (e) {
      toast.error(errorText(e, 'That did not work. Please try again.'));
      if (name !== 'suggest') await onChanged();
    } finally {
      setBusy('');
    }
  };
  return (
    <li className={`py-4 border-t first:border-t-0 ${s.border}`} data-testid="instagram-comment">
      <div className={`flex flex-wrap items-center gap-x-2 text-xs ${s.muted}`}>
        <span className={`text-sm font-medium ${s.text}`}>{comment.username ? `@${comment.username}` : 'Instagram user'}</span>
        <span>{when(comment.at)}</span>
        {comment.link
          ? <a href={comment.link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[#6366f1] min-w-0"><span className="truncate max-w-[16rem]">{comment.post}</span><ExternalLink className="h-3 w-3 shrink-0" /></a>
          : <span className="truncate max-w-[16rem]">{comment.post}</span>}
      </div>
      <p className="text-sm mt-1 whitespace-pre-wrap break-words">{comment.text}</p>
      {AUTO[comment.auto] && <p className={`text-xs mt-1 ${['failed', 'unclear', 'missed'].includes(comment.auto) ? 'text-red-500' : s.muted}`}>{AUTO[comment.auto]}</p>}
      {comment.error && <p className="text-xs mt-1 text-red-500 break-words">{comment.error}</p>}
      {comment.reply && <p className={`text-sm mt-2 rounded-lg px-3 py-2 whitespace-pre-wrap break-words ${s.soft}`}><span className={s.muted}>Your reply: </span>{comment.reply}</p>}
      {waiting && (
        <div className="mt-2 space-y-2">
          <Textarea rows={2} maxLength={REPLY_MAX} aria-label={`Reply to ${comment.username || 'this comment'}`} placeholder="Write a public reply" className={s.input} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className={PRIMARY} disabled={!!busy || !canSend || !text.trim()} onClick={() => run('reply', () => api.post(`${base}/reply`, { text }), 'Reply sent')}>
              {busy === 'reply' ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}Send reply</Button>
            {instant && <Button size="sm" variant="outline" className={s.outline} disabled={!!busy} onClick={() => run('suggest', async () => { const r = await api.post(`${base}/suggest`); setText(r.data.reply); })}>
              {busy === 'suggest' ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Sparkles className="h-4 w-4 mr-1.5" />}Suggest a reply</Button>}
            {comment.auto === 'failed' && <Button size="sm" variant="outline" className={s.outline} disabled={!!busy || !canSend} onClick={() => run('retry', () => api.post(`${base}/retry`), 'It will be tried again in a moment')}><RotateCcw className="h-4 w-4 mr-1.5" />Try automatic reply again</Button>}
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => run('ignore', () => api.put(base, { status: 'ignored' }))}><X className="h-4 w-4 mr-1.5" />Ignore</Button>
          </div>
        </div>
      )}
      {comment.status === 'ignored' && (
        <p className={`flex items-center gap-2 text-xs mt-1 ${s.muted}`}>Ignored
          <button type="button" className="inline-flex items-center gap-1 underline" disabled={!!busy} onClick={() => run('undo', () => api.put(base, { status: 'waiting' }))}><Undo2 className="h-3 w-3" />Undo</button></p>
      )}
    </li>
  );
};

const InstagramComments = ({ account, onChanged }) => {
  const s = useStyles();
  const [show, setShow] = useState('waiting');
  const [data, setData] = useState(null);
  const load = useCallback(() => api.get('/ai-agents/instagram/comments', { params: { show, account: account.ig_id } }).then((r) => setData(r.data))
    .catch((e) => { setData((d) => d || { comments: [] }); toast.error(errorText(e, 'Could not load the comments')); }), [show, account.ig_id]);
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 60000);
    return () => clearInterval(timer);
  }, [load]);
  if (!data) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;
  const changed = async () => { await load(); onChanged(); };
  // Instagram allows a message only within 7 days of the comment.
  const missed = data.comments.filter((c) => c.auto === 'missed' && c.status === 'waiting' && Date.now() - new Date(c.at) < 7 * 864e5);
  const sendMissed = async () => {
    if (!window.confirm(`Send the automatic message and public reply to ${missed.length} comment(s)?\n\n${missed.map((c) => `@${c.username}: ${c.text}`.slice(0, 80)).slice(0, 15).join('\n')}${missed.length > 15 ? '\n…' : ''}`)) return;
    try {
      const r = await api.post('/ai-agents/instagram/missed/send', { comment_ids: missed.map((c) => c.comment_id) });
      toast.success(`${r.data.started} on the way`);
    } catch (e) {
      toast.error(errorText(e, 'Could not send'));
    }
    await changed();
  };
  return (
    <div className="space-y-4 max-w-3xl">
      <div className="flex flex-wrap items-center gap-2">
        {[['waiting', 'To reply'], ['all', 'All']].map(([k, label]) => (
          <button key={k} type="button" aria-pressed={show === k} onClick={() => setShow(k)}
            className={`text-sm px-3 py-1.5 rounded-md ${show === k ? `${s.soft} ${s.text} font-medium` : s.muted}`}>{label}</button>
        ))}
        {data.read_at && <span className={`text-xs ml-auto ${s.muted}`}>Last checked {when(data.read_at)}</span>}
      </div>
      {data.error && <p role="alert" className="text-sm text-red-500 break-words">Comments could not be read: {data.error}</p>}
      {data.inbox_error && <p role="alert" className="text-sm text-red-500 break-words">Messages could not be read, so an answer such as DONE gets no reply: {data.inbox_error}</p>}
      {data.test_mode && <p className={`text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>Test mode is on, so replies cannot be sent. Turn on Live posting in Account.</p>}
      {missed.length > 0 && (
        <div className="rounded-xl border border-red-500 p-4 flex flex-wrap items-center justify-between gap-3" data-testid="missed-comments">
          <p className={`text-sm max-w-[52ch] ${s.text}`}>{missed.length} comment{missed.length === 1 ? ' was' : 's were'} found late, so no automatic reply went out. Check the list, then send.</p>
          <Button size="sm" className={PRIMARY} disabled={!account.connected || data.test_mode} onClick={sendMissed}><Send className="h-4 w-4 mr-1.5" />Send to {missed.length}</Button>
        </div>
      )}
      {data.comments.length === 0
        ? <Empty title={show === 'waiting' ? 'No comments waiting' : 'No comments yet'}>New comments on posts made from this app appear here within about a minute, for 30 days after posting.</Empty>
        : <ul className={`rounded-xl border px-4 ${s.card} ${s.text}`}>{data.comments.map((c) => <CommentRow key={c.comment_id} comment={c} instant={data.instant} canSend={account.connected && !data.test_mode} onChanged={changed} />)}</ul>}
    </div>
  );
};

export default InstagramComments;
