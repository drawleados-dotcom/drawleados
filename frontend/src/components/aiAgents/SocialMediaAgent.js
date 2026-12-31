import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Instagram, LayoutDashboard, Linkedin, Link2, Loader2, Plus, Users, Youtube } from 'lucide-react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { addMonths, monthText } from './ContentCalendar';
import SocialAgent, { Account as SocialAccount, addAccount } from './SocialAgent';
import YouTubeAgent, { Account as YouTubeAccount, signIn as signInYouTube } from './YouTubeAgent';
import { Empty, errorText, PRIMARY, SIGN_IN_ERRORS, accountName, useAccount, useAgentParams, useStyles } from './shared';

// Operations, Projects, Social Media Agent: one project per company, with its accounts, its team and the numbers.

const BASE = '/ai-agents/social';
const PLATFORMS = { instagram: { name: 'Instagram', icon: Instagram }, youtube: { name: 'YouTube', icon: Youtube }, linkedin: { name: 'LinkedIn', icon: Linkedin } };
const CARDS = [['total', 'Total'], ['to_create', 'To create'], ['pending', 'Pending to schedule'], ['scheduled', 'Scheduled'], ['published', 'Published'], ['problem', 'Problem']];
const isMonth = (m) => /^20\d\d-(0[1-9]|1[0-2])$/.test(m || '');

const Summary = ({ counts, label }) => {
  const s = useStyles();
  const cards = CARDS.filter(([k]) => k !== 'problem' || counts.problem > 0);
  return (
    <section aria-label={label} data-testid={`summary-${label.toLowerCase().replace(/\s+/g, '-')}`}>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:flex gap-3">
        {cards.map(([k, name]) => (
          <div key={k} className={`rounded-xl border px-4 py-3 lg:flex-1 ${s.card}`}>
            <p className={`text-xs ${s.muted}`}>{name}</p>
            <p className={`text-2xl font-semibold tabular-nums ${k === 'problem' ? 'text-red-500' : s.text}`} data-testid={`count-${k}`}>{counts[k]}</p>
            {k === 'to_create' && counts.not_written > 0 && <p className={`text-xs ${s.muted}`}>{counts.not_written} not written yet</p>}
          </div>
        ))}
      </div>
      {counts.undated > 0 && <p className={`text-xs mt-2 ${s.muted}`}>{counts.undated} more without a date, not counted here.</p>}
    </section>
  );
};

const MonthSwitch = ({ month, onChange }) => {
  const s = useStyles();
  return (
    <div className="flex items-center gap-1">
      <Button size="icon" variant="outline" className={s.outline} aria-label="Previous month" onClick={() => onChange(addMonths(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
      <span className={`text-sm font-medium min-w-[130px] text-center ${s.text}`}>{monthText(month)}</span>
      <Button size="icon" variant="outline" className={s.outline} aria-label="Next month" onClick={() => onChange(addMonths(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
};

// ============== LIST ==============

const NewProject = ({ onClose, onMade }) => {
  const s = useStyles();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      onMade((await api.post(`${BASE}/projects`, { name })).data.project_id);
    } catch (err) {
      toast.error(errorText(err, 'Could not add the project'));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${s.card} ${s.text}`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle>Add new project</DialogTitle></DialogHeader>
        <form onSubmit={save} className="space-y-4">
          <label className="block text-sm font-medium">Company name
            <Input autoFocus maxLength={80} className={`mt-1 font-normal ${s.input}`} value={name} onChange={(e) => setName(e.target.value)} data-testid="project-name" /></label>
          <DialogFooter><Button type="submit" className={PRIMARY} disabled={busy || !name.trim()} data-testid="save-project">Add project</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const ProjectList = () => {
  const s = useStyles();
  const [params, setParams] = useAgentParams();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const asked = isMonth(params.get('month')) ? params.get('month') : '';
  const wanted = useRef(asked);
  wanted.current = asked;
  const load = useCallback(() => {
    api.get(`${BASE}/projects`, { params: { month: asked } })
      .then((r) => { if (wanted.current === asked) { setData(r.data); setFailed(false); } }).catch(() => setFailed(true));
  }, [asked]);
  useEffect(() => { load(); }, [load]);
  const open = (id, tab = 'overview') => setParams({ social_agent: '1', social_project: id, tab, ...(asked && { month: asked }) });
  if (!data) return failed ? <Empty title="Could not load the projects"><button type="button" className="text-[#6366f1] underline" onClick={load}>Try again</button></Empty> : <Loader2 className={`h-6 w-6 animate-spin mx-auto my-16 ${s.muted}`} />;
  return (
    <div className="space-y-4" data-testid="social-projects">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MonthSwitch month={asked || data.month} onChange={(month) => setParams({ social_agent: '1', month })} />
        {data.can_manage && <Button className={PRIMARY} onClick={() => setAdding(true)} data-testid="add-project"><Plus className="h-4 w-4 mr-1.5" />Add new project</Button>}
      </div>
      {!data.projects.length && <Empty title="No projects yet">{data.can_manage ? 'Add one for each company, then connect its accounts.' : 'A Super Admin adds you to a project.'}</Empty>}
      <div className="grid gap-4 lg:grid-cols-2">
        {data.projects.map((p) => (
          <button key={p.project_id} type="button" onClick={() => open(p.project_id)} data-testid={`project-${p.name}`}
            className={`rounded-xl border p-5 text-left hover:border-[#6366f1] ${s.card}`}>
            <span className="flex items-center justify-between gap-3">
              <span className={`text-base font-semibold truncate ${s.text}`}>{p.name}</span>
              <span className={`flex items-center gap-2 shrink-0 text-xs ${s.muted}`}>
                {Object.keys(p.platforms).map((k) => { const { icon: Icon, name } = PLATFORMS[k]; return <Icon key={k} className="h-4 w-4" aria-label={name} />; })}
                <Users className="h-4 w-4 ml-1" aria-hidden />{p.people} in team
              </span>
            </span>
            <span className="grid grid-cols-3 sm:flex sm:justify-between gap-3 mt-4">
              {CARDS.filter(([k]) => k !== 'problem' || p.all.problem > 0).map(([k, name]) => (
                <span key={k} className="block">
                  <span className={`block text-lg font-semibold tabular-nums ${k === 'problem' ? 'text-red-500' : s.text}`}>{p.all[k]}</span>
                  <span className={`block text-xs ${s.muted}`}>{k === 'pending' ? 'Pending' : name}</span>
                </span>
              ))}
            </span>
            {!Object.keys(p.platforms).length && <span className={`block text-sm mt-3 ${s.muted}`}>No accounts connected yet.</span>}
          </button>
        ))}
      </div>
      {adding && <NewProject onClose={() => setAdding(false)} onMade={(id) => open(id, 'accounts')} />}
    </div>
  );
};

// ============== TEAM ==============

const Team = ({ project, onChanged, onDeleted }) => {
  const s = useStyles();
  const [people, setPeople] = useState(null);
  const [picked, setPicked] = useState(project.members);
  const [name, setName] = useState(project.name);
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get(`${BASE}/people`).then((r) => setPeople(r.data)).catch((e) => { setPeople([]); toast.error(errorText(e, 'Could not load the team')); }); }, []);
  const save = async () => {
    setBusy(true);
    try {
      await api.put(`${BASE}/projects/${project.project_id}`, { name, members: picked });
      toast.success('Saved');
      onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Delete the project ${project.name}? Its team loses access. The accounts and posts stay in My AI Agents, and approved posts still go out.`)) return;
    try {
      await api.delete(`${BASE}/projects/${project.project_id}`);
      toast.success('Project deleted');
      onDeleted();
    } catch (e) {
      toast.error(errorText(e, 'Could not delete the project'));
    }
  };
  if (!people) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;
  const shown = people.filter((p) => `${p.name} ${p.designation}`.toLowerCase().includes(find.trim().toLowerCase()));
  return (
    <div className={`rounded-xl border p-5 space-y-5 max-w-3xl ${s.card} ${s.text}`} data-testid="project-team">
      <label className="block text-sm font-medium">Project name<Input maxLength={80} className={`mt-1 font-normal ${s.input}`} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div>
        <p className="text-sm font-medium">Who manages this project? <span className={`font-normal ${s.muted}`}>{picked.length} chosen</span></p>
        <p className={`text-sm ${s.muted}`}>They can write, approve and schedule posts and answer comments here. They can't connect accounts or switch Live posting.</p>
        <Input type="search" aria-label="Find a person" placeholder="Find a person" className={`mt-3 ${s.input}`} value={find} onChange={(e) => setFind(e.target.value)} />
        <ul className={`mt-2 rounded-lg border max-h-80 overflow-y-auto ${s.border}`}>
          {shown.map((p) => (
            <li key={p.user_id} className={`border-t first:border-t-0 ${s.border}`}>
              <label className="flex items-center gap-3 px-3 py-2.5 text-sm cursor-pointer">
                <Checkbox checked={picked.includes(p.user_id)} onCheckedChange={(v) => setPicked((now) => (v ? [...now, p.user_id] : now.filter((x) => x !== p.user_id)))} />
                <span className="min-w-0"><span className="block truncate">{p.name}</span>{p.designation && <span className={`block text-xs truncate ${s.muted}`}>{p.designation}</span>}</span>
              </label>
            </li>
          ))}
          {!shown.length && <li className={`px-3 py-3 text-sm ${s.muted}`}>Nobody found</li>}
        </ul>
      </div>
      <div className="flex flex-wrap justify-between gap-2">
        <Button className={PRIMARY} disabled={busy || !name.trim()} onClick={save} data-testid="save-team">Save</Button>
        <Button variant="outline" className={s.outline} onClick={remove}>Delete project</Button>
      </div>
    </div>
  );
};

// ============== ACCOUNTS (Super Admin) ==============

const Accounts = ({ project, onChanged }) => {
  const s = useStyles();
  const [params] = useAgentParams();
  const [rows, setRows] = useState(null);
  const [tube, setTube] = useState(null);
  const [busy, setBusy] = useState(false);
  const id = project.project_id;
  const load = useCallback(() => Promise.all([api.get(`${BASE}/projects/${id}/accounts`), api.get('/ai-agents/youtube')])
    .then(([a, y]) => { setRows(a.data); setTube(y.data); })
    .catch((e) => { setRows((r) => r || []); toast.error(errorText(e, 'Could not load the accounts')); }), [id]);
  useEffect(() => { load(); }, [load]);
  if (!rows) return <Loader2 className={`h-6 w-6 animate-spin mx-auto my-10 ${s.muted}`} />;

  const changed = () => { load(); onChanged(); };
  const move = async (row, inside) => {
    if (!inside && !window.confirm(`Take ${row.name} out of ${project.name}? The team can't see its posts any more. Approved posts still go out.`)) return;
    setBusy(true);
    try {
      await api.put(`${BASE}/projects/${id}/accounts`, { kind: row.kind, account_id: row.account_id, inside });
      changed();
    } catch (e) {
      toast.error(errorText(e, 'Could not change the project'));
    } finally {
      setBusy(false);
    }
  };
  const add = (kind) => addAccount(kind, rows.filter((r) => r.kind === kind).map((r) => r.name));
  const mine = rows.filter((r) => r.project?.project_id === id);
  const others = rows.filter((r) => r.project?.project_id !== id);
  const settings = (r) => {
    if (r.kind !== 'youtube') {
      const account = project[`${r.kind}_accounts`].find((a) => a.ig_id === r.account_id);
      return account && <SocialAccount key={r.account_id} channel={r.kind} account={account} onChanged={changed} />;
    }
    const channel = tube?.channels.find((c) => c.channel_id === r.account_id);
    return channel && <YouTubeAccount key={r.account_id} channel={channel} info={tube} onChanged={changed} />;
  };
  const line = (r) => { const { icon: Icon, name } = PLATFORMS[r.kind]; return <><Icon className="h-4 w-4 shrink-0" aria-label={name} /><span className="text-sm font-medium truncate">{r.name}</span></>; };
  return (
    <div className="space-y-5 max-w-3xl" data-testid="project-accounts">
      <div className="flex flex-wrap gap-2">
        <Button className={PRIMARY} onClick={() => add('instagram')} data-testid="connect-instagram"><Instagram className="h-4 w-4 mr-1.5" />Connect Instagram</Button>
        <Button className={PRIMARY} disabled={!tube?.set_up} onClick={signInYouTube} data-testid="connect-youtube"><Youtube className="h-4 w-4 mr-1.5" />Connect YouTube</Button>
        <Button className={PRIMARY} onClick={() => add('linkedin')} data-testid="connect-linkedin"><Linkedin className="h-4 w-4 mr-1.5" />Connect LinkedIn</Button>
      </div>
      {!mine.length && <Empty title="No accounts in this project">Connect one, or choose one of the accounts below.</Empty>}
      {mine.map((r) => (
        <details key={`${r.kind}${r.account_id}`} className={`rounded-xl border ${s.card} ${s.text}`} open={[params.get('account'), params.get('channel')].includes(r.account_id)}>
          <summary className="flex items-center gap-3 px-4 py-3 cursor-pointer">{line(r)}<span className={`ml-auto text-xs ${s.muted}`}>Settings</span></summary>
          <div className="px-4 pb-4 space-y-4">{settings(r)}
            <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={() => move(r, false)}>Take out of this project</Button></div>
        </details>
      ))}
      {others.length > 0 && (
        <section>
          <h2 className={`text-sm font-medium mb-2 ${s.text}`}>Other connected accounts</h2>
          <ul className={`rounded-xl border ${s.card} ${s.text}`}>
            {others.map((r) => (
              <li key={`${r.kind}${r.account_id}`} className={`flex items-center gap-3 px-4 py-2.5 border-t first:border-t-0 ${s.border}`}>{line(r)}
                <span className="ml-auto shrink-0">{r.project ? <span className={`text-xs ${s.muted}`}>In {r.project.name}</span> : <Button size="sm" variant="outline" className={s.outline} disabled={busy} onClick={() => move(r, true)}>Add to this project</Button>}</span></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

// ============== PROJECT ==============

const Project = ({ id }) => {
  const s = useStyles();
  const [params, setParams] = useAgentParams();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState('');
  const tabs = [['overview', 'Overview', LayoutDashboard], ...Object.entries(PLATFORMS).map(([k, p]) => [k, p.name, p.icon]),
    ...(data?.can_manage ? [['team', 'Team', Users], ['accounts', 'Accounts', Link2]] : [])];
  const tab = tabs.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'overview';
  const chosen = useAccount(tab, data);
  // The cards show the month the calendar below them shows.
  const month = isMonth(params.get('month')) ? params.get('month') : chosen?.calendar.month || '';
  const wanted = useRef(month);
  wanted.current = month;
  const load = useCallback(() => {
    api.get(`${BASE}/projects/${id}`, { params: { month } })
      .then((r) => { if (wanted.current === month) { setData(r.data); setFailed(''); } })
      .catch((e) => setFailed(errorText(e, 'Could not load the project')));
  }, [id, month]);
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === 'visible' && load(), 60000);
    return () => clearInterval(timer);
  }, [load]);

  // Back from a sign-in.
  useEffect(() => {
    Object.keys(PLATFORMS).forEach((key) => {
      const err = params.get(`${key}_error`);
      if (!err && !params.get(`${key}_connected`)) return;
      if (err) toast.error(SIGN_IN_ERRORS[err] || `${PLATFORMS[key].name} sign-in failed. Please try again.`);
      else toast.success(`${PLATFORMS[key].name} connected`);
      setParams({ tab: 'accounts', ...(params.get('account') && { account: params.get('account') }), ...(params.get('channel') && { channel: params.get('channel') }) }, { replace: true });
    });
  }, [params, setParams]);

  const leave = () => setParams({ social_agent: '1', social_project: '' });
  const back = <button type="button" onClick={leave} className={`inline-flex items-center gap-1 text-sm hover:underline ${s.muted}`} data-testid="back-to-projects"><ArrowLeft className="h-4 w-4" />All projects</button>;
  if (!data) return failed ? <div className="space-y-4">{back}<Empty title={failed}><button type="button" className="text-[#6366f1] underline" onClick={load}>Try again</button></Empty></div> : <Loader2 className={`h-6 w-6 animate-spin mx-auto my-16 ${s.muted}`} />;
  const none = (key) => (
    <Empty title={`No ${PLATFORMS[key].name} account in this project`}>{data.can_manage ? <button type="button" className="text-[#6366f1] underline" onClick={() => setParams({ tab: 'accounts' })}>Connect it in Accounts</button> : 'A Super Admin can connect it.'}</Empty>
  );
  return (
    <div className="space-y-5" data-testid="social-project">
      <div>{back}<h2 className={`text-xl font-bold mt-1 ${s.text}`}>{data.name}</h2></div>
      <div role="tablist" className={`flex gap-1 border-b overflow-x-auto ${s.border}`}>
        {tabs.map(([key, label, Icon]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setParams({ tab: key, ...(month && { month }) })} data-testid={`social-tab-${key}`}
            className={`flex items-center gap-1.5 px-3 py-2 text-sm whitespace-nowrap border-b-2 ${tab === key ? 'border-[#6366f1] text-[#6366f1] font-medium' : `border-transparent ${s.muted}`}`}><Icon className="h-4 w-4" />{label}</button>
        ))}
      </div>
      {!data.agents_enabled && <p className={`flex items-center gap-2 text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}><AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />Agents are switched off in My AI Agents, Settings.</p>}

      {tab === 'overview' && <>
        <MonthSwitch month={month || data.month} onChange={(m) => setParams({ tab, month: m })} />
        <Summary counts={data.all} label="All social media" />
        {Object.entries(data.platforms).map(([key, counts]) => { const { icon: Icon, name } = PLATFORMS[key]; return (
          <div key={key} className="space-y-2">
            <button type="button" onClick={() => setParams({ tab: key, month: month || data.month })} className={`inline-flex items-center gap-2 text-sm font-medium hover:underline ${s.text}`}><Icon className="h-4 w-4" />{name}</button>
            <Summary counts={counts} label={name} />
          </div>
        ); })}
        {!Object.keys(data.platforms).length && <Empty title="No accounts yet">{data.can_manage ? <button type="button" className="text-[#6366f1] underline" onClick={() => setParams({ tab: 'accounts' })}>Connect accounts</button> : 'A Super Admin can connect them.'}</Empty>}
      </>}
      {['instagram', 'linkedin'].includes(tab) && (chosen ? <>
        {data.platforms[tab] && <Summary counts={data.platforms[tab]} label={PLATFORMS[tab].name} />}
        {chosen.calendar.test_mode && <p className={`flex items-center gap-2 text-sm rounded-lg px-3 py-2 ${s.soft} ${s.text}`}><AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />Test mode: approved posts do not reach {accountName(tab, chosen.name)}. A Super Admin can turn on Live posting in Accounts.</p>}
        <SocialAgent key={tab} channel={tab} data={data} onChanged={load} inProject />
      </> : none(tab))}
      {tab === 'youtube' && (data.has.youtube ? <>
        {data.platforms.youtube && <Summary counts={data.platforms.youtube} label="YouTube" />}
        <YouTubeAgent inProject onChanged={load} claude={data.can_manage} />
      </> : none('youtube'))}
      {tab === 'team' && <Team project={data} onChanged={load} onDeleted={leave} />}
      {tab === 'accounts' && <Accounts project={data} onChanged={load} />}
    </div>
  );
};

const SocialMediaAgent = () => {
  const [params] = useAgentParams();
  const id = params.get('social_project');
  return id ? <Project key={id} id={id} /> : <ProjectList />;
};

export default SocialMediaAgent;
