import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChevronDown, ExternalLink, Instagram, Linkedin, Loader2, Plus } from 'lucide-react';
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
import { Empty, errorText, PRIMARY, accountName, useAccount, useStyles, when, useAgentParams } from './shared';

// One social account: calendar, comments, analytics and the account itself.

const VIEWS = {
  linkedin: [['calendar', 'Calendar'], ['comments', 'Comments'], ['analytics', 'Analytics'], ['account', 'Account']],
  instagram: [['calendar', 'Calendar'], ['comments', 'Comments'], ['replies', 'Auto Reply'], ['account', 'Account']],
};
const ACCOUNT = { linkedin: { name: 'LinkedIn', icon: Linkedin }, instagram: { name: 'Instagram', icon: Instagram } };

export const signIn = async (channel) => {
  try {
    const res = await api.get(`/oauth/${channel}/connect`, { params: { return_to: 'my-ai-agents' } });
    window.location.href = res.data.authorization_url;
  } catch (e) {
    toast.error(errorText(e, `Could not start the ${ACCOUNT[channel].name} sign-in`));
  }
};

// `used`: names of the accounts connected before.
export const addAccount = (channel, used) => {
  const ask = channel === 'instagram'
    ? `Instagram opens now. In its list tick the new account AND the ones you already use (${used.join(', ')}). One left out stops working.`
    : `LinkedIn connects the person signed in to linkedin.com in this browser. Already connected: ${used.join(', ')}. To add someone else, first sign out there and sign in as that person. Continue?`;
  if (!used.length || window.confirm(ask)) signIn(channel);
};

export const Account = ({ channel, account, onChanged }) => {
  const s = useStyles();
  const { name, icon: Icon } = ACCOUNT[channel];
  const insta = channel === 'instagram';
  const known = !!account.ig_id; // each account has its own settings
  const who = known ? accountName(channel, account.name) : name;
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setForm({ ...account, test_mode: account.calendar?.test_mode });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- a refresh must not undo what is being typed
  if (!form) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;

  const save = async (data, done) => {
    setBusy(true);
    try {
      const res = await api.put(`/ai-agents/${channel}/accounts/${account.ig_id}`, data);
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
    if (v && !window.confirm(`Turn on live posting? Posts you approve will really go out on ${insta ? who : `the LinkedIn profile of ${who}`}.`)) return;
    save({ live_posting: v }, v ? 'Live posting is on' : 'Test mode is on');
  };
  const disconnect = async () => {
    if (!window.confirm(`Disconnect ${who}? Scheduled posts cannot go out until you connect again.`)) return;
    try {
      await api.post(`/oauth/${channel}/disconnect`, null, { params: { account: account.ig_id } });
      toast.success(`${who} disconnected`);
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
            {!insta && <p className={`text-sm mt-1 max-w-[52ch] ${s.muted}`}>LinkedIn connects the person signed in to linkedin.com in this browser. Posts go to that personal profile, not to a company page.</p>}
            {insta && known && <p className={`text-sm mt-1 max-w-[52ch] ${s.muted}`}>When you reconnect or add an account, tick every account you use here in Instagram's list. One left out stops working.</p>}
          </div>
          <div className="flex gap-2">
            {known && <Button variant="outline" className={s.outline} onClick={disconnect}>Disconnect</Button>}
            <Button className={PRIMARY} onClick={() => signIn(channel)}><Icon className="h-4 w-4 mr-1.5" />{account.connected ? 'Reconnect' : `Connect ${name}`}</Button>
          </div>
        </div>
        {known && <div className="flex items-center justify-between gap-3">
          <div>
            <p id="live-posting" className={`text-sm font-medium ${s.text}`}>Live posting</p>
            <p className={`text-sm ${s.muted}`}>Off means test mode: approved posts do not reach {who}.</p>
            {form.live_posting && form.test_mode && <p className="text-sm text-red-500">The server is holding everything in test mode.</p>}
          </div>
          <Switch aria-labelledby="live-posting" checked={form.live_posting} disabled={busy} onCheckedChange={setLive} />
        </div>}
        {known && <div className="flex items-center justify-between gap-3">
          <div>
            <p id="drawlead-logo" className={`text-sm font-medium ${s.text}`}>Drawlead logo on pictures</p>
            <p className={`text-sm ${s.muted}`}>Off shows {who} instead. Good for a personal account or another company.</p>
          </div>
          <Switch aria-labelledby="drawlead-logo" checked={form.drawlead_logo} disabled={busy} onCheckedChange={(v) => save({ drawlead_logo: v }, 'Saved')} />
        </div>}
      </div>
      {known && <div className={box}>
        <h2 className={`text-base font-semibold ${s.text}`}>Content</h2>
        <label className={`block text-sm font-medium ${s.text}`}>Who is this account?
          <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} placeholder="Example: Personal account of the founder. Speaks as I, shares own lessons about running a business." value={form.about} onChange={(e) => setForm({ ...form, about: e.target.value })} />
          <span className={`block mt-1 text-xs font-normal ${s.muted}`}>Claude writes this account's posts and replies in this voice.</span>
        </label>
        <ListEditor label="Posting times" hint="India time, 24-hour, such as 09:30. Two times means two posts a day."
          items={form.post_times} onChange={(v) => setForm({ ...form, post_times: v })} placeholder="Add a time" />
        <label className={`block text-sm font-medium ${s.text}`}>What to post about
          <Textarea rows={3} className={`mt-1 font-normal ${s.input}`} value={form.content_plan} onChange={(e) => setForm({ ...form, content_plan: e.target.value })} />
        </label>
        <Button className={PRIMARY} disabled={busy} onClick={() => save({ post_times: form.post_times, content_plan: form.content_plan, about: form.about }, 'Saved')}>Save</Button>
      </div>}
    </div>
  );
};

const Comments = ({ account, claude, onChanged }) => {
  const s = useStyles();
  const [posts, setPosts] = useState(null);
  const [openId, setOpenId] = useState(null);
  const load = useCallback(() => {
    api.get('/ai-agents/posts', { params: { status: 'published', account: account.ig_id } })
      .then((r) => setPosts([...r.data].sort((a, b) => b.comments_waiting - a.comments_waiting || (b.published_at || '').localeCompare(a.published_at || ''))))
      .catch((e) => { setPosts((p) => p || []); toast.error(errorText(e, 'Could not load the posts')); });
  }, [account.ig_id]);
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
          {openId === p.post_id && <div className="pb-4"><PostComments post={p} claude={claude} onChanged={() => { load(); onChanged(); }} /></div>}
        </div>
      ))}
    </div>
  );
};

const AccountSwitch = ({ channel, accounts, current, onChoose, canAdd }) => {
  const s = useStyles();
  const { name, icon: Icon } = ACCOUNT[channel];
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`${name} account`}>
      {accounts.map((a) => {
        const on = a.ig_id === current.ig_id;
        const waiting = a.calendar.problem + a.comments_waiting;
        return (
          <button key={a.ig_id} type="button" aria-pressed={on} onClick={() => onChoose(a.ig_id)} data-testid={`account-${a.name}`}
            className={`inline-flex items-center gap-2 max-w-full rounded-lg border px-3 py-1.5 text-sm ${on ? 'border-[#6366f1] text-[#6366f1] font-medium' : `${s.border} ${s.text}`}`}>
            <Icon className="h-4 w-4 shrink-0" /><span className="truncate">{accountName(channel, a.name)}</span>
            <span className={`text-xs font-normal ${a.connected ? s.muted : 'text-red-500'}`}>{!a.connected ? 'Reconnect' : a.calendar.test_mode ? 'Test mode' : 'Live'}</span>
            {waiting > 0 && <span className="text-xs font-medium text-white bg-[#6366f1] rounded-full px-1.5 tabular-nums" title="Comments to reply and posts with a problem">{waiting}</span>}
          </button>
        );
      })}
      {canAdd && <Button size="sm" variant="outline" className={s.outline} data-testid="add-account"
        onClick={() => addAccount(channel, accounts.map((a) => accountName(channel, a.name)))}><Plus className="h-4 w-4 mr-1.5" />Add account</Button>}
    </div>
  );
};

// In a project the accounts have a tab of their own, for the Super Admin.
const SocialAgent = ({ channel, data: all, onChanged, inProject = false }) => {
  const s = useStyles();
  const [params, setParams] = useAgentParams();
  const views = VIEWS[channel].filter(([k]) => !inProject || k !== 'account');
  const asked = params.get('tab') === 'analytics' ? 'analytics' : params.get('view');
  const view = views.some(([k]) => k === asked) ? asked : 'calendar';
  const chosen = useAccount(channel, all);
  // Below here an account looks like a channel of its own.
  const data = chosen ? { ...all, [channel]: chosen, channels: { ...all.channels, [channel]: chosen.calendar } } : all;
  const claude = all.can_manage !== false; // the team of a project has no Claude tools yet
  const account = data[channel];
  const key = account.ig_id || channel;
  return (
    <div className="space-y-5">
      {chosen && <AccountSwitch channel={channel} accounts={all[`${channel}_accounts`]} current={chosen} canAdd={!inProject} onChoose={(id) => setParams({ tab: channel, view, account: id })} />}
      <nav className="flex gap-1 overflow-x-auto" aria-label={ACCOUNT[channel].name}>
        {views.map(([key, label]) => (
          <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => setParams({ tab: channel, view: key, ...(params.get('month') && { month: params.get('month') }) })} data-testid={`${channel}-${key}`}
            className={`text-sm px-3 py-1.5 rounded-md whitespace-nowrap ${view === key ? `${s.soft} ${s.text} font-medium` : s.muted}`}>{label}</button>
        ))}
      </nav>
      {!account.connected && view !== 'account' && (
        <p className={`text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}>{account.ig_id ? accountName(channel, account.name) : ACCOUNT[channel].name} is not connected, so posts cannot go out.{' '}
          {inProject ? 'A Super Admin can connect it in Accounts.' : <button type="button" className="text-[#6366f1] font-medium" onClick={() => setParams({ tab: channel, view: 'account' })}>Open Account</button>}</p>
      )}
      {account.problems?.length > 0 && (
        <div role="alert" data-testid="instagram-problems" className="rounded-xl border border-red-500 p-4 text-sm text-red-500">
          <p className="font-medium">Automatic replies need your attention</p>
          <ul className="list-disc pl-5 mt-1 space-y-1">{account.problems.map((p, i) => (
            <li key={i} className="break-words">{p.text}{(p.post_id || p.view) && (
              <button type="button" className="ml-2 underline font-medium" onClick={() => setParams({ tab: channel, view: p.view || 'replies', ...(p.post_id && { post: p.post_id }) })}>Open</button>)}</li>))}</ul>
        </div>
      )}
      {view === 'calendar' && <ContentCalendar key={key} channel={channel} data={data} onChanged={onChanged} />}
      {view === 'comments' && (channel === 'instagram' ? <InstagramComments key={key} account={account} onChanged={onChanged} /> : <Comments key={key} account={account} claude={claude} onChanged={onChanged} />)}
      {view === 'replies' && <AutoReply key={key} account={account} />}
      {view === 'analytics' && <Analytics key={key} account={account} claude={claude} />}
      {view === 'account' && <Account key={key} channel={channel} account={account} onChanged={onChanged} />}
    </div>
  );
};

export default SocialAgent;
