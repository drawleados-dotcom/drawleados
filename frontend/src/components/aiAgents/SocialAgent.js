import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ChevronDown, ExternalLink, Instagram, Linkedin, Loader2 } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import Analytics from './Analytics';
import AutoReply from './AutoReply';
import ContentCalendar from './ContentCalendar';
import InstagramComments from './InstagramComments';
import ListEditor from './ListEditor';
import PostComments from './PostComments';
import { Empty, errorText, PRIMARY, useStyles, when } from './shared';

// One social account: calendar, comments, analytics and the account itself.

const VIEWS = {
  linkedin: [['calendar', 'Calendar'], ['comments', 'Comments'], ['analytics', 'Analytics'], ['account', 'Account']],
  instagram: [['calendar', 'Calendar'], ['comments', 'Comments'], ['replies', 'Auto Reply'], ['account', 'Account']],
};
const ACCOUNT = {
  linkedin: { name: 'LinkedIn', icon: Linkedin, live: 'live_posting', test: 'test_mode', times: 'post_times', plan: 'content_plan' },
  instagram: { name: 'Instagram', icon: Instagram, live: 'instagram_live_posting', test: 'instagram_test_mode', times: 'instagram_post_times', plan: 'instagram_content_plan' },
};

const Account = ({ channel, account, onChanged }) => {
  const s = useStyles();
  const { name, icon: Icon, live, test, times, plan } = ACCOUNT[channel];
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get('/ai-agents/settings').then((r) => setForm(r.data)).catch((e) => toast.error(errorText(e, 'Could not load the settings')));
  }, []);
  if (!form) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;

  const save = async (data, done) => {
    setBusy(true);
    try {
      const res = await api.put('/ai-agents/settings', data);
      toast.success(done);
      setForm((f) => ({ ...f, ...Object.fromEntries([...Object.keys(data), test].map((k) => [k, res.data[k]])) }));
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };
  const setLive = (v) => {
    if (v && !window.confirm(`Turn on live posting? Posts you approve will really go out on your ${name} profile.`)) return;
    save({ [live]: v }, v ? 'Live posting is on' : 'Test mode is on');
  };
  const connect = async () => {
    try {
      const res = await api.get(`/oauth/${channel}/connect`, { params: { return_to: 'my-ai-agents' } });
      window.location.href = res.data.authorization_url;
    } catch (e) {
      toast.error(errorText(e, `Could not start the ${name} sign-in`));
    }
  };
  const disconnect = async () => {
    if (!window.confirm(`Disconnect ${name}? Scheduled posts cannot go out until you connect again.`)) return;
    try {
      await api.post(`/oauth/${channel}/disconnect`);
      toast.success(`${name} disconnected`);
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not disconnect'));
    }
  };
  const box = `rounded-xl border p-5 space-y-5 ${s.card}`;
  const until = channel === 'linkedin' || new Date(account.expires_at) - Date.now() < 366 * 864e5 ? ` until ${when(account.expires_at)}` : '';
  return (
    <div className="space-y-5 max-w-3xl">
      <div className={box}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className={`text-sm font-medium ${s.text}`}>{name} account</p>
            <p className={`text-sm ${s.muted}`}>{account.connected ? `Connected as ${account.name}${until}` : 'Not connected'}</p>
            {channel === 'instagram' && account.connected && !account.can_reply && <p className="text-sm text-red-500">Comments and messages are not allowed yet. Press Reconnect and allow everything Instagram asks.</p>}
            {channel === 'instagram' && !account.connected && <p className={`text-sm ${s.muted}`}>It must be a public Creator or Business account.</p>}
          </div>
          <div className="flex gap-2">
            {account.connected && <Button variant="outline" className={s.outline} onClick={disconnect}>Disconnect</Button>}
            <Button className={PRIMARY} onClick={connect}><Icon className="h-4 w-4 mr-1.5" />{account.connected ? 'Reconnect' : `Connect ${name}`}</Button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p id="live-posting" className={`text-sm font-medium ${s.text}`}>Live posting</p>
            <p className={`text-sm ${s.muted}`}>Off means test mode: approved posts do not reach {name}.</p>
            {form[live] && form[test] && <p className="text-sm text-red-500">The server is holding everything in test mode.</p>}
          </div>
          <Switch aria-labelledby="live-posting" checked={form[live]} disabled={busy} onCheckedChange={setLive} />
        </div>
      </div>
      <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>Content</h2>
        <ListEditor label="Posting times" hint="India time, 24-hour, such as 09:30. Two times means two posts a day."
          items={form[times]} onChange={(v) => setForm({ ...form, [times]: v })} placeholder="Add a time" />
        <label className={`block text-sm font-medium ${s.text}`}>What to post about
          <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form[plan]} onChange={(e) => setForm({ ...form, [plan]: e.target.value })} />
        </label>
        <Button className={PRIMARY} disabled={busy} onClick={() => save({ [times]: form[times], [plan]: form[plan] }, 'Saved')}>Save</Button>
      </div>
    </div>
  );
};

const Comments = ({ onChanged }) => {
  const s = useStyles();
  const [posts, setPosts] = useState(null);
  const [openId, setOpenId] = useState(null);
  const load = useCallback(() => {
    api.get('/ai-agents/posts', { params: { status: 'published' } })
      .then((r) => setPosts([...r.data].sort((a, b) => b.comments_waiting - a.comments_waiting || (b.published_at || '').localeCompare(a.published_at || ''))))
      .catch((e) => { setPosts((p) => p || []); toast.error(errorText(e, 'Could not load the posts')); });
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!posts) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;
  if (!posts.length) return <Empty title="No posts on LinkedIn yet">When a post is live, you can answer its comments here.</Empty>;
  return (
    <div className={`rounded-xl border ${s.card} ${s.text}`}>
      {posts.map((p) => (
        <div key={p.post_id} className={`border-t first:border-t-0 px-4 ${s.border}`}>
          <div className="flex items-center gap-2">
            <button type="button" aria-expanded={openId === p.post_id} onClick={() => setOpenId(openId === p.post_id ? null : p.post_id)} className="flex items-center gap-3 flex-1 min-w-0 py-3 text-left">
              <ChevronDown className={`h-4 w-4 shrink-0 ${s.muted} ${openId === p.post_id ? '' : '-rotate-90'}`} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium truncate">{p.topic || p.body}</span>
                <span className={`text-xs ${s.muted}`}>{when(p.published_at)}</span>
              </span>
              {p.comments_waiting > 0 && <span className="text-xs font-medium text-[#6366f1] shrink-0">{p.comments_waiting} to reply</span>}
            </button>
            {p.link && <a href={p.link} target="_blank" rel="noopener noreferrer" aria-label="Open on LinkedIn" className="p-2"><ExternalLink className="h-4 w-4" /></a>}
          </div>
          {openId === p.post_id && <div className="pb-4"><PostComments post={p} onChanged={() => { load(); onChanged(); }} /></div>}
        </div>
      ))}
    </div>
  );
};

const SocialAgent = ({ channel, data, onChanged }) => {
  const s = useStyles();
  const [params, setParams] = useSearchParams();
  const views = VIEWS[channel];
  const asked = params.get('tab') === 'analytics' ? 'analytics' : params.get('view');
  const view = views.some(([k]) => k === asked) ? asked : 'calendar';
  const account = data[channel];
  return (
    <div className="space-y-5">
      <nav className="flex gap-1 overflow-x-auto" aria-label={ACCOUNT[channel].name}>
        {views.map(([key, label]) => (
          <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => setParams({ tab: channel, view: key })} data-testid={`${channel}-${key}`}
            className={`text-sm px-3 py-1.5 rounded-md whitespace-nowrap ${view === key ? `${s.soft} ${s.text} font-medium` : s.muted}`}>{label}</button>
        ))}
      </nav>
      {!account.connected && view !== 'account' && (
        <p className={`text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>{ACCOUNT[channel].name} is not connected, so posts cannot go out.{' '}
          <button type="button" className="text-[#6366f1] font-medium" onClick={() => setParams({ tab: channel, view: 'account' })}>Open Account</button></p>
      )}
      {view === 'calendar' && <ContentCalendar channel={channel} data={data} onChanged={onChanged} />}
      {view === 'comments' && (channel === 'instagram' ? <InstagramComments account={account} onChanged={onChanged} /> : <Comments onChanged={onChanged} />)}
      {view === 'replies' && <AutoReply account={account} />}
      {view === 'analytics' && <Analytics />}
      {view === 'account' && <Account channel={channel} account={account} onChanged={onChanged} />}
    </div>
  );
};

export default SocialAgent;
