import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ChevronDown, ExternalLink, Instagram, Linkedin, Loader2, Plus } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import Analytics from './Analytics';
import AutoReply from './AutoReply';
import ContentCalendar, { uploadVideo } from './ContentCalendar';
import InstagramComments from './InstagramComments';
import ListEditor from './ListEditor';
import PostComments from './PostComments';
import { Empty, errorText, PRIMARY, useInstagramAccount, useStyles, when } from './shared';

// One social account: calendar, comments, analytics and the account itself.

const VIEWS = {
  linkedin: [['calendar', 'Calendar'], ['comments', 'Comments'], ['analytics', 'Analytics'], ['account', 'Account']],
  instagram: [['calendar', 'Calendar'], ['comments', 'Comments'], ['replies', 'Auto Reply'], ['account', 'Account']],
};
const ACCOUNT = { linkedin: { name: 'LinkedIn', icon: Linkedin }, instagram: { name: 'Instagram', icon: Instagram } };

const signIn = async (channel) => {
  try {
    const res = await api.get(`/oauth/${channel}/connect`, { params: { return_to: 'my-ai-agents' } });
    window.location.href = res.data.authorization_url;
  } catch (e) {
    toast.error(errorText(e, `Could not start the ${ACCOUNT[channel].name} sign-in`));
  }
};

const Account = ({ channel, account, onChanged }) => {
  const s = useStyles();
  const { name, icon: Icon } = ACCOUNT[channel];
  const insta = channel === 'instagram';
  const known = !insta || !!account.ig_id; // each Instagram account has its own settings
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [kitProgress, setKitProgress] = useState(null);
  useEffect(() => {
    if (insta) setForm({ ...account, test_mode: account.calendar?.test_mode });
    else api.get('/ai-agents/settings').then((r) => setForm(r.data)).catch((e) => toast.error(errorText(e, 'Could not load the settings')));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- a refresh must not undo what is being typed
  if (!form) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;

  const save = async (data, done) => {
    setBusy(true);
    try {
      const res = await api.put(insta ? `/ai-agents/instagram/accounts/${account.ig_id}` : '/ai-agents/settings', data);
      toast.success(done);
      setForm((f) => ({ ...f, ...Object.fromEntries([...Object.keys(data), 'test_mode'].map((k) => [k, res.data[k]])) }));
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };
  const setLive = (v) => {
    if (v && !window.confirm(`Turn on live posting? Posts you approve will really go out on ${insta ? `@${account.name}` : `your ${name} profile`}.`)) return;
    save({ live_posting: v }, v ? 'Live posting is on' : 'Test mode is on');
  };
  const pickKit = async (file) => {
    if (!file) return;
    setKitProgress(0);
    try {
      const { media_id: id } = await uploadVideo(file, setKitProgress, 'kit');
      await save({ reel_kit: id }, 'Reel kit saved');
    } catch (e) {
      toast.error(errorText(e, 'The upload stopped. Please try again.'));
    } finally {
      setKitProgress(null);
    }
  };
  const disconnect = async () => {
    if (!window.confirm(`Disconnect ${insta ? `@${account.name}` : name}? Scheduled posts cannot go out until you connect again.`)) return;
    try {
      await api.post(`/oauth/${channel}/disconnect`, null, { params: insta ? { account: account.ig_id } : {} });
      toast.success(`${insta ? `@${account.name}` : name} disconnected`);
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
            {insta && account.connected && !account.can_reply && <p className="text-sm text-red-500">Comments and messages are not allowed yet. Press Reconnect and allow everything Instagram asks.</p>}
            {insta && !account.connected && <p className={`text-sm ${s.muted}`}>It must be a public Creator or Business account.</p>}
            {insta && known && <p className={`text-sm mt-1 max-w-[52ch] ${s.muted}`}>When you reconnect or add an account, tick every account you use here in Instagram's list. One left out stops working.</p>}
          </div>
          <div className="flex gap-2">
            {(insta ? known : account.connected) && <Button variant="outline" className={s.outline} onClick={disconnect}>Disconnect</Button>}
            <Button className={PRIMARY} onClick={() => signIn(channel)}><Icon className="h-4 w-4 mr-1.5" />{account.connected ? 'Reconnect' : `Connect ${name}`}</Button>
          </div>
        </div>
        {known && <div className="flex items-center justify-between gap-3">
          <div>
            <p id="live-posting" className={`text-sm font-medium ${s.text}`}>Live posting</p>
            <p className={`text-sm ${s.muted}`}>Off means test mode: approved posts do not reach {insta ? `@${account.name}` : name}.</p>
            {form.live_posting && form.test_mode && <p className="text-sm text-red-500">The server is holding everything in test mode.</p>}
          </div>
          <Switch aria-labelledby="live-posting" checked={form.live_posting} disabled={busy} onCheckedChange={setLive} />
        </div>}
        {insta && known && <div className="flex items-center justify-between gap-3">
          <div>
            <p id="drawlead-logo" className={`text-sm font-medium ${s.text}`}>Drawlead logo on pictures</p>
            <p className={`text-sm ${s.muted}`}>Off shows @{account.name} instead. Good for a personal account.</p>
          </div>
          <Switch aria-labelledby="drawlead-logo" checked={form.drawlead_logo} disabled={busy} onCheckedChange={(v) => save({ drawlead_logo: v }, 'Saved')} />
        </div>}
      </div>
      {known && <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>Content</h2>
        {insta && <label className={`block text-sm font-medium ${s.text}`}>Who is this account?
          <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} placeholder="Example: Personal account of the founder. Speaks as I, shares own lessons about running a business." value={form.about} onChange={(e) => setForm({ ...form, about: e.target.value })} />
          <span className={`block mt-1 text-xs font-normal ${s.muted}`}>Claude writes this account's posts and replies in this voice.</span>
        </label>}
        <ListEditor label="Posting times" hint="India time, 24-hour, such as 09:30. Two times means two posts a day."
          items={form.post_times} onChange={(v) => setForm({ ...form, post_times: v })} placeholder="Add a time" />
        <label className={`block text-sm font-medium ${s.text}`}>What to post about
          <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form.content_plan} onChange={(e) => setForm({ ...form, content_plan: e.target.value })} />
        </label>
        {insta && <label className={`block text-sm font-medium ${s.text}`}>Reel prompt
          <Textarea rows={8} maxLength={30000} className={`mt-1 font-normal ${s.input}`} placeholder="Paste the prompt you use in Claude to make a reel" value={form.reel_prompt} onChange={(e) => setForm({ ...form, reel_prompt: e.target.value })} />
          <span className={`block mt-1 text-xs font-normal ${s.muted}`}>Claude makes every approved reel of this account with this prompt.</span>
        </label>}
        {insta && <div>
          <p className={`text-sm font-medium ${s.text}`}>Reel kit</p>
          <p className={`text-sm ${s.muted}`}>{kitProgress !== null ? `Uploading ${kitProgress}%` : form.reel_kit ? 'Saved. Choose a file to replace it.' : 'The zip with your logo, sounds and scripts, at most 50 MB. Claude downloads it for every reel.'}</p>
          {kitProgress === null && <input type="file" accept=".zip,application/zip" aria-label="Reel kit file" className={`mt-2 text-sm max-w-full ${s.text}`} onChange={(e) => pickKit(e.target.files[0])} />}
        </div>}
        <Button className={PRIMARY} disabled={busy} onClick={() => save({ post_times: form.post_times, content_plan: form.content_plan, ...(insta && { about: form.about, reel_prompt: form.reel_prompt }) }, 'Saved')}>Save</Button>
      </div>}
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

const AccountSwitch = ({ accounts, current, onChoose }) => {
  const s = useStyles();
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Instagram account">
      {accounts.map((a) => {
        const on = a.ig_id === current.ig_id;
        const waiting = a.calendar.problem + a.comments_waiting;
        return (
          <button key={a.ig_id} type="button" aria-pressed={on} onClick={() => onChoose(a.ig_id)} data-testid={`account-${a.name}`}
            className={`inline-flex items-center gap-2 max-w-full rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-[#6366f1] text-[#6366f1] font-medium' : `${s.border} ${s.text}`}`}>
            <Instagram className="h-4 w-4 shrink-0" /><span className="truncate">@{a.name}</span>
            <span className={`text-xs font-normal ${a.connected ? s.muted : 'text-red-500'}`}>{!a.connected ? 'Reconnect' : a.calendar.test_mode ? 'Test mode' : 'Live'}</span>
            {waiting > 0 && <span className="text-xs font-medium text-white bg-[#6366f1] rounded-full px-1.5 tabular-nums" title="Comments to reply and posts with a problem">{waiting}</span>}
          </button>
        );
      })}
      <Button size="sm" variant="outline" className={s.outline} data-testid="add-account"
        onClick={() => window.confirm(`Instagram opens now. In its list tick the new account AND the ones you already use here (${accounts.map((a) => `@${a.name}`).join(', ')}).`) && signIn('instagram')}><Plus className="h-4 w-4 mr-1.5" />Add account</Button>
    </div>
  );
};

const SocialAgent = ({ channel, data: all, onChanged }) => {
  const s = useStyles();
  const [params, setParams] = useSearchParams();
  const views = VIEWS[channel];
  const asked = params.get('tab') === 'analytics' ? 'analytics' : params.get('view');
  const view = views.some(([k]) => k === asked) ? asked : 'calendar';
  const chosen = useInstagramAccount(all);
  // Below here an Instagram account looks like a channel of its own.
  const data = channel === 'instagram' && chosen ? { ...all, instagram: chosen, channels: { ...all.channels, instagram: chosen.calendar } } : all;
  const account = data[channel];
  const key = account.ig_id || channel;
  return (
    <div className="space-y-5">
      {channel === 'instagram' && chosen && <AccountSwitch accounts={all.instagram_accounts} current={chosen} onChoose={(id) => setParams({ tab: channel, view, account: id })} />}
      <nav className="flex gap-1 overflow-x-auto" aria-label={ACCOUNT[channel].name}>
        {views.map(([key, label]) => (
          <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => setParams({ tab: channel, view: key })} data-testid={`${channel}-${key}`}
            className={`text-sm px-3 py-1.5 rounded-md whitespace-nowrap ${view === key ? `${s.soft} ${s.text} font-medium` : s.muted}`}>{label}</button>
        ))}
      </nav>
      {!account.connected && view !== 'account' && (
        <p className={`text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>{account.ig_id ? `@${account.name}` : ACCOUNT[channel].name} is not connected, so posts cannot go out.{' '}
          <button type="button" className="text-[#6366f1] font-medium" onClick={() => setParams({ tab: channel, view: 'account' })}>Open Account</button></p>
      )}
      {view === 'calendar' && <ContentCalendar key={key} channel={channel} data={data} onChanged={onChanged} />}
      {view === 'comments' && (channel === 'instagram' ? <InstagramComments key={key} account={account} onChanged={onChanged} /> : <Comments onChanged={onChanged} />)}
      {view === 'replies' && <AutoReply key={key} account={account} />}
      {view === 'analytics' && <Analytics />}
      {view === 'account' && <Account key={key} channel={channel} account={account} onChanged={onChanged} />}
    </div>
  );
};

export default SocialAgent;
