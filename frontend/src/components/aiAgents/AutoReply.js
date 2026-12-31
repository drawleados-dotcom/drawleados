import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ArrowLeft, ChevronRight, ExternalLink, Loader2 } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import { Empty, errorText, PRIMARY, Tag, useStyles, when, useAgentParams } from './shared';

// One automatic reply per Instagram post: keyword -> direct message with a link -> public reply.

const FIRST = {
  keywords: [],
  replies: ['Sent you a message! Please check your inbox.', 'Done! Please check your messages.'],
  follow_first: true,
  follow_message: 'Hi! Thanks for your comment. This is an automatic message.\n\nPlease follow us first. Tap "Follow", then come back and answer DONE. We will send you the link right away.',
  message: 'Hi! Thanks for your comment. This is an automatic message.\n\nHere is the link:\n{link}\n\nReply here if you have a question.',
};
const MESSAGE = {
  received: 'Received, no automatic reply', replied: 'Replied', asked: 'Asked to follow', sent: 'Link sent', failed: 'Failed', unclear: 'Check your messages',
  missed: 'Found late, waiting for your OK', repeat: 'Already got the message', pending: 'Waiting to go out', sending: 'Sending', retrying: 'Sending', ignored: 'Ignored',
};
const BAD = ['failed', 'unclear', 'missed'];
const postDay = (p) => (p.date ? `${new Date(`${p.date}T00:00`).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}, ${p.time}` : 'No date yet');
const rate = (p) => (p.sent + p.asked ? `${Math.round((p.clicked / (p.sent + p.asked)) * 100)}%` : '–');

// The same choice as the server makes when the button text is empty.
const buttonFor = (link) => (/^https?:\/\/(docs|drive)\.google\.com\/|\.(pdf|docx?|pptx?|xlsx?)([?#]|$)/i.test(link.trim()) ? 'Open document' : 'Open website');

// On unless it was switched off here. Drafts from before this default (no any_comment yet) start with it too.
const startsWithFollow = (flow) => !!flow.follow_first || (flow.any_comment === undefined && !flow.enabled);

const Editor = ({ post, start, testMode, canReply, onBack, onSaved }) => {
  const s = useStyles();
  const [form, setForm] = useState({ any: start.any_comment ?? (!start.enabled || !start.keywords.length), keywords: start.keywords.join(', '), replies: start.replies.join('\n'), message: start.message, link: start.link, button: start.button || '', follow_first: startsWithFollow(start), follow_message: start.follow_message || FIRST.follow_message });
  const [dirty, setDirty] = useState(!post.flow);
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState([]);
  const [address, setAddress] = useState('');
  useEffect(() => {
    api.get(`/ai-agents/instagram/flows/${post.post_id}/people`).then((r) => setPeople(r.data)).catch(() => toast.error('Could not load the comments'));
  }, [post.post_id]);
  const on = !!post.flow?.enabled;
  const keywords = form.keywords.split(',').map((k) => k.trim()).filter(Boolean);
  const replies = form.replies.split('\n').map((r) => r.trim()).filter(Boolean);
  const edit = (k) => (e) => { setForm({ ...form, [k]: e.target.value }); setDirty(true); };
  const who = !form.any ? `Everyone who comments ${keywords.map((k) => `"${k}"`).join(' or ')}` : 'EVERYONE who comments anything';

  const save = async (enabled) => {
    if (!form.any && !keywords.length) { toast.error('Write at least one word, or switch on "Any comment"'); return; }
    const follow = form.follow_first && !!form.message.trim(); // nothing to send after the follow without a message
    const what = follow ? 'is asked to follow you, and gets the link after that,' : form.message.trim() ? 'gets this message' : 'gets this public reply';
    if (enabled && (!on || (form.any && !post.flow.any_comment)) && !window.confirm(`${who} on this post ${what} automatically, without asking you again. Continue?`)) return;
    setBusy(true);
    try {
      await api.put(`/ai-agents/instagram/flows/${post.post_id}`, { enabled, any_comment: form.any, keywords, replies, message: form.message, link: form.link, button: form.button, follow_first: follow, follow_message: form.follow_message });
      toast.success(enabled === on ? 'Saved' : enabled ? 'Automatic reply is on' : 'Automatic reply is off');
      setDirty(false);
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };
  const checkAgain = async () => {
    setBusy(true);
    try {
      await api.post(`/ai-agents/instagram/flows/${post.post_id}/check`);
      toast.success('Checking is on again. If Instagram still does not have the post, it stops again in about a minute.');
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, 'Could not switch checking on'));
    } finally {
      setBusy(false);
    }
  };
  const linkPost = async () => {
    setBusy(true);
    try {
      await api.post(`/ai-agents/instagram/flows/${post.post_id}/link`, { url: address.trim() });
      toast.success('Found. Its comments are read within about a minute.');
      await onSaved();
    } catch (e) {
      toast.error(errorText(e, 'Could not find the post'));
    } finally {
      setBusy(false);
    }
  };
  const preview = form.message.includes('{link}') || !form.link.trim() || !form.message.trim() ? form.message : `${form.message}\n{link}`;
  const label = `block text-sm font-medium ${s.text}`;
  const hint = `block text-xs font-normal ${s.muted}`;
  return (
    <div className="space-y-5" data-testid="auto-reply-editor">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm text-[#6366f1]"><ArrowLeft className="h-4 w-4" />All posts</button>
      <div className={`rounded-xl border p-5 flex items-center justify-between gap-4 ${s.card}`}>
        <div className="min-w-0">
          <h2 className={`text-base font-semibold break-words ${s.text}`}>{post.topic || 'Post without a title'}</h2>
          <p className={`text-sm ${s.muted}`}>{postDay(post)}{post.link && <a href={post.link} target="_blank" rel="noopener noreferrer" className="ml-2 inline-flex items-center gap-1 text-[#6366f1]">Open post<ExternalLink className="h-3 w-3" /></a>}</p>
          {on && testMode && <p className={`text-sm ${s.text}`}>Nothing is sent while test mode is on. Turn on Live posting in Account.</p>}
          {!canReply && <p className={`text-sm ${s.text}`}>Connect Instagram in Account and allow comments and messages, so replies can go out.</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span id="auto-reply-on" className={`text-sm ${s.text}`}>{on ? 'On' : 'Off'}<span className="sr-only">: automatic reply</span></span>
          <Switch aria-labelledby="auto-reply-on" checked={on} disabled={busy} onCheckedChange={save} />
        </div>
      </div>
      {post.gone && (
        <div role="status" data-testid="post-gone" className={`rounded-xl border p-5 flex flex-wrap items-center justify-between gap-4 ${s.card}`}>
          <div className="min-w-0 max-w-[60ch]">
            <p className={`text-sm font-medium ${s.text}`}>Not on Instagram</p>
            <p className={`text-sm ${s.muted}`}>This post was deleted or archived, so its comments are not checked. Is it back on Instagram? Then switch checking on again.</p>
            {post.comments_error && <p className={`text-xs mt-1 break-words ${s.muted}`}>{post.comments_error}</p>}
          </div>
          <Button variant="outline" disabled={busy} onClick={checkAgain}>Check again</Button>
        </div>
      )}
      {!post.gone && post.unlinked && (
        <div role="alert" data-testid="post-unlinked" className="rounded-xl border border-red-500 p-5 space-y-3">
          <div className="max-w-[60ch]">
            <p className="text-sm font-medium text-red-500">The app does not know this post on Instagram</p>
            <p className={`text-sm ${s.text}`}>So its comments are not read and nobody gets a reply. {post.link_error} Open the post on Instagram, copy its link and paste it here.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input type="url" aria-label="Address of the post on Instagram" className={`max-w-md ${s.input}`} placeholder="https://www.instagram.com/reel/..." value={address} onChange={(e) => setAddress(e.target.value)} />
            <Button className={PRIMARY} disabled={busy || !address.trim()} onClick={linkPost}>Connect the post</Button>
          </div>
        </div>
      )}
      {!post.gone && post.comments_error && <p role="alert" className="text-sm text-red-500 break-words">Comments on this post could not be read: {post.comments_error} The app keeps trying.</p>}
      <div className="grid lg:grid-cols-[1fr_320px] gap-5 items-start">
        <div className={`rounded-xl border p-5 space-y-4 ${s.card}`}>
          <div className={`rounded-lg border p-4 flex items-start justify-between gap-4 ${s.border}`}>
            <div><p id="any-comment" className={label}>1. Any comment gets the message</p><p className={hint}>An emoji, "hi" or anything else. Each person gets it once per post.</p></div>
            <Switch aria-labelledby="any-comment" checked={form.any} onCheckedChange={(any) => { setForm({ ...form, any }); setDirty(true); }} />
          </div>
          <label className={label}>{form.any ? 'Word you ask for in the reel' : 'Only comments with one of these words'}
            <span className={hint}>{form.any ? 'Claude chooses it with the reel. Other comments get the message too.' : 'Separate words with commas. Capital and small letters count as the same.'}</span>
            <Input className={`mt-1 font-normal ${s.input}`} placeholder="ERP, PRICE" value={form.keywords} onChange={edit('keywords')} />
          </label>
          <div className={`rounded-lg border p-4 space-y-3 ${s.border}`}>
            <div className="flex items-start justify-between gap-4">
              <div><p id="follow-first" className={label}>Ask to follow first</p><p className={hint}>People who already follow you get the link at once, if they wrote to you before. Instagram does not say who follows until then.</p></div>
              <Switch aria-labelledby="follow-first" checked={form.follow_first} onCheckedChange={(v) => { setForm({ ...form, follow_first: v }); setDirty(true); }} />
            </div>
            {form.follow_first && (
              <label className={label}>First message
                <span className={hint}>The app adds the button "Follow". Ask for an answer such as DONE: Instagram allows the message with the link only after that.</span>
                <Textarea rows={6} maxLength={600} className={`mt-1 font-normal ${s.input}`} value={form.follow_message} onChange={edit('follow_message')} />
              </label>
            )}
          </div>
          <label className={label}>2. {form.follow_first ? 'After they follow and answer, send this direct message' : 'Send this direct message'}
            <span className={hint}>{'{link}'} becomes a button. Each person gets it once per post.</span>
            <Textarea rows={7} className={`mt-1 font-normal ${s.input}`} value={form.message} onChange={edit('message')} />
          </label>
          <label className={label}>Link
            <span className={hint}>The app sends a short link, so it can count who opened it.</span>
            <Input type="url" className={`mt-1 font-normal ${s.input}`} placeholder="https://" value={form.link} onChange={edit('link')} />
          </label>
          <label className={label}>Button text
            <span className={hint}>Up to 20 characters, such as "Open document" or "Open link". Empty: "{buttonFor(form.link)}".</span>
            <Input maxLength={20} className={`mt-1 font-normal ${s.input}`} placeholder={buttonFor(form.link)} value={form.button} onChange={edit('button')} />
          </label>
          <label className={label}>3. Then reply to the comment
            <span className={hint}>One reply per line, up to 5. One of them is picked each time.</span>
            <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form.replies} onChange={edit('replies')} />
          </label>
          <Button className={PRIMARY} disabled={busy || !dirty} onClick={() => save(on)}>{busy && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}Save</Button>
          {!on && <p className={`text-xs ${s.muted}`}>Saving does not start it. Use the switch above.</p>}
        </div>
        <div className={`rounded-xl border p-5 text-sm space-y-3 ${s.card} ${s.text}`}>
          <h3 className="font-medium">Example</h3>
          <div><p className={`text-xs ${s.muted}`}>Comment</p><p>{[keywords[0], form.any && '🔥'].filter(Boolean).join(' or ') || '…'}</p></div>
          {form.follow_first && <div><p className={`text-xs mb-1 ${s.muted}`}>First message</p>
            <div className={`rounded-2xl px-3 py-2 ${s.soft}`}><p className="whitespace-pre-wrap break-words">{form.follow_message}</p>
              <p className={`mt-2 pt-2 border-t text-center font-medium ${s.border}`}>Follow</p></div></div>}
          {preview.trim() && <div><p className={`text-xs mb-1 ${s.muted}`}>{form.follow_first ? 'After they follow and answer' : 'Direct message'}</p>
            <div className={`rounded-2xl px-3 py-2 ${s.soft}`}><p className="whitespace-pre-wrap break-words">{preview.split('{link}').join('').trim()}</p>
              {preview.includes('{link}') && <p className={`mt-2 pt-2 border-t text-center font-medium ${s.border}`}>{form.button.trim() || buttonFor(form.link)}</p>}</div></div>}
          {replies[0] && <div><p className={`text-xs ${s.muted}`}>Public reply</p><p className="break-words">{replies[0]}</p></div>}
        </div>
      </div>
      {people.length > 0 && (
        <div className={`rounded-xl border p-5 overflow-x-auto ${s.card}`}>
          <h3 className={`text-sm font-medium mb-2 ${s.text}`}>Comments ({people.length})</h3>
          <table className={`w-full text-sm text-left ${s.text}`}>
            <thead><tr className={`text-xs ${s.muted}`}>{['Person', 'Comment', 'Time', 'Status', 'Opened the link'].map((h) => <th key={h} className="font-medium py-2 pr-4 whitespace-nowrap">{h}</th>)}</tr></thead>
            <tbody>{people.map((p, i) => (
              <tr key={i} className={`border-t ${s.border}`}>
                <td className="py-2 pr-4">{p.username ? `@${p.username}` : 'Instagram user'}</td>
                <td className="py-2 pr-4 max-w-[16rem] truncate">{p.text}</td>
                <td className="py-2 pr-4 whitespace-nowrap">{when(p.at)}</td>
                <td className={`py-2 pr-4 min-w-[12rem] ${BAD.includes(p.message) ? 'text-red-500' : ''}`}>{MESSAGE[p.message] || p.message}{p.public_reply && ['asked', 'sent'].includes(p.message) && ', replied'}
                  {p.error && <span className="block text-xs text-red-500 break-words">{p.error}</span>}</td>
                <td className="py-2 whitespace-nowrap">{p.clicked_at ? when(p.clicked_at) : 'Not yet'}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const AutoReply = ({ account }) => {
  const s = useStyles();
  const [params, setParams] = useAgentParams();
  const [data, setData] = useState(null);
  const load = useCallback(() => api.get('/ai-agents/instagram/flows', { params: { account: account.ig_id } }).then((r) => setData(r.data))
    .catch((e) => { setData((d) => d || { posts: [] }); toast.error(errorText(e, 'Could not load the automatic replies')); }), [account.ig_id]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;
  const open = (id) => setParams({ tab: 'instagram', view: 'replies', ...(id ? { post: id } : {}) });
  const post = data.posts.find((p) => p.post_id === params.get('post'));
  if (post) {
    // A new one starts from the texts used last; keywords are chosen per post.
    const last = data.posts.map((p) => p.flow).filter(Boolean).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))[0];
    const start = post.flow || { ...FIRST, ...(last && { replies: last.replies, message: last.message, follow_message: last.follow_message || FIRST.follow_message }), keywords: post.keyword ? [post.keyword] : [], link: post.keyword_link || last?.link || data.booking_url || '' };
    return <Editor key={post.post_id} post={post} start={start} testMode={data.test_mode} canReply={account.can_reply} onBack={() => open()} onSaved={load} />;
  }
  if (!data.posts.length) return <Empty title="No Instagram posts yet">Add a post in Calendar first. Then set up its automatic reply here.</Empty>;
  const posts = [...data.posts].sort((a, b) => (b.flow?.enabled ? 1 : 0) - (a.flow?.enabled ? 1 : 0));
  return (
    <div className="space-y-4">
      <p className={`text-sm max-w-[68ch] ${s.muted}`}>Someone comments on your post, and the app sends them your link in a direct message and replies to the comment. Choose a post to set it up.</p>
      <div className={`rounded-xl border px-4 ${s.card} ${s.text}`}>
        {posts.map((p) => (
          <button key={p.post_id} type="button" onClick={() => open(p.post_id)} data-testid={`flow-${p.post_id}`} className={`w-full text-left py-3 border-t first:border-t-0 flex items-center gap-3 ${s.border}`}>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium break-words">{p.topic || 'Post without a title'}</span>
              <span className={`block text-xs ${s.muted}`}>{postDay(p)}{p.status === 'published' ? ', posted' : ''}{(p.flow?.keywords[0] || p.keyword) && `. Word: ${(p.flow?.keywords.length ? p.flow.keywords : [p.keyword]).join(', ')}`}{p.flow && (p.flow.any_comment || !p.flow.keywords.length) && '. Any comment'}</span>
              {(p.comments > 0 || p.people > 0) && <span className={`block text-xs mt-0.5 tabular-nums ${s.muted}`}>{p.comments} comments, {p.asked > 0 ? `${p.asked} asked to follow, ` : ''}{p.sent} link messages sent, {p.clicked} opened the link ({rate(p)})</span>}
              {(p.failed > 0 || p.missed > 0) && <span className="block text-xs mt-0.5 text-red-500">{[p.failed > 0 && `${p.failed} failed`, p.missed > 0 && `${p.missed} found late, waiting for your OK`].filter(Boolean).join(', ')}</span>}
              {!p.gone && p.unlinked && <span className="block text-xs mt-0.5 text-red-500 break-words">The app does not know this post on Instagram. {p.link_error}</span>}
              {!p.gone && p.comments_error && <span className="block text-xs mt-0.5 text-red-500 break-words">Comments could not be read: {p.comments_error}</span>}
            </span>
            {p.gone ? <Tag color="#b45309">Not on Instagram</Tag> : p.flow ? <Tag color={p.flow.enabled ? '#15803d' : '#71717a'}>{p.flow.enabled ? 'On' : 'Off'}</Tag> : <span className="text-sm text-[#6366f1] shrink-0">Set up</span>}
            <ChevronRight className={`h-4 w-4 shrink-0 ${s.muted}`} />
          </button>
        ))}
      </div>
    </div>
  );
};

export default AutoReply;
