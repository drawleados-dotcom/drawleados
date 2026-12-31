import React, { useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { CheckCircle2, Clock, FolderGit2, Github, ListChecks, Loader2, XCircle } from 'lucide-react';
import Layout from '../components/Layout';
import { useTheme } from '../contexts/ThemeContext';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import AccountsTab from '../components/gitInfo/AccountsTab';
import RepositoriesTab from '../components/gitInfo/RepositoriesTab';
import { DeploymentsTab, SyncTab } from '../components/gitInfo/HistoryTabs';
import SettingsTab from '../components/gitInfo/SettingsTab';
import { errorText, GIT_API, Panel, PRIMARY, themeOf, useGitData, when } from '../components/gitInfo/shared';

const TABS = [['overview', 'Overview'], ['accounts', 'GitHub Accounts'], ['repositories', 'Repositories'], ['deployments', 'Deployment History'], ['sync', 'Sync History'], ['settings', 'Settings']];
const CARDS = [
  ['accounts', 'Total Connected GitHub Accounts', Github, '#6366f1'], ['repositories', 'Total Connected Repositories', FolderGit2, '#3b82f6'],
  ['successful_deployments', 'Successful Deployments', CheckCircle2, '#10b981'], ['failed_deployments', 'Failed Deployments', XCircle, '#ef4444'],
  ['auto_completed_tasks', 'Auto Completed Tasks', ListChecks, '#8b5cf6'], ['last_sync_at', 'Last Sync Time', Clock, '#f59e0b'],
];

const useHeaders = () => {
  const token = localStorage.getItem('session_token');
  return useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
};

function Overview({ t, headers, goTo }) {
  const { data, error } = useGitData('/overview', headers);
  return (
    <div className="space-y-4">
      {error && <p role="alert" className="text-sm text-[#ef4444]">{error}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {CARDS.map(([key, label, Icon, color]) => (
          <Card key={key} className={`${t.bgCard} border ${t.borderColor}`} data-testid={`git-card-${key}`}>
            <CardContent className="p-4 flex items-center gap-4">
              <div className="p-3 rounded-lg" style={{ backgroundColor: `${color}22` }}><Icon className="h-5 w-5" style={{ color }} /></div>
              <div className="min-w-0">
                <p className={`text-sm ${t.textSecondary}`}>{label}</p>
                <p className={`${key === 'last_sync_at' ? 'text-base' : 'text-2xl'} font-bold ${t.textPrimary}`}>{!data ? '…' : key === 'last_sync_at' ? (data[key] ? when(data[key]) : 'Not synced yet') : data[key]}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      {data && data.repositories === 0 && (
        <Panel t={t} title="How to start">
          <ol className={`list-decimal pl-5 text-sm space-y-1 ${t.textSecondary}`}>
            <li>Connect a GitHub account.</li><li>Map a repository to its project and pick the job that deploys to production.</li><li>Scan its history if you want past work too. New deployments sync on their own.</li>
          </ol>
          <Button className={PRIMARY} onClick={() => goTo(data.accounts ? 'repositories' : 'accounts')}>{data.accounts ? 'Map a repository' : 'Connect GitHub'}</Button>
        </Panel>
      )}
    </div>
  );
}

export default function GitInfoPage() {
  const { isDark } = useTheme();
  const t = themeOf(isDark);
  const headers = useHeaders();
  const [params, setParams] = useSearchParams();
  const status = useGitData('/status', headers);
  const s = status.data;
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'overview';
  const goTo = (k) => setParams({ tab: k });
  return (
    <Layout>
      <div className="space-y-4" data-testid="git-info-page">
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-lg ${isDark ? 'bg-[#6366f1]/20' : 'bg-indigo-100'}`}><Github className="h-6 w-6 text-[#6366f1]" /></div>
          <div><h1 className={`text-xl font-bold ${t.textPrimary}`}>Git Info</h1><p className={`text-sm ${t.textSecondary}`}>Production deployments, added to My Tasks as completed work</p></div>
        </div>
        {status.error && !s && <Panel t={t}><p role="alert" className="text-sm text-[#ef4444]">{status.error}</p><Button size="sm" className={PRIMARY} onClick={status.reload}>Try again</Button></Panel>}
        {!s && !status.error && <Loader2 className="h-6 w-6 animate-spin text-[#6366f1]" />}
        {s && !s.enabled && (
          <div className={`rounded-xl border border-[#f59e0b]/50 bg-[#f59e0b]/10 p-4 text-sm ${t.textPrimary}`} data-testid="git-disabled-note">
            Git Info is switched off. {s.is_admin ? 'Turn it on under Settings.' : 'An admin or Operations can turn it on.'}
          </div>
        )}
        {s && (
          <Tabs value={tab} onValueChange={goTo}>
            <div className="overflow-x-auto pb-1">
              <TabsList className={t.bgSecondary}>
                {TABS.map(([k, label]) => <TabsTrigger key={k} value={k} data-testid={`git-tab-${k}`} className="data-[state=active]:bg-[#6366f1] data-[state=active]:text-white">{label}</TabsTrigger>)}
              </TabsList>
            </div>
            <TabsContent value="overview"><Overview t={t} headers={headers} goTo={goTo} /></TabsContent>
            <TabsContent value="accounts"><AccountsTab t={t} headers={headers} status={s} /></TabsContent>
            <TabsContent value="repositories"><RepositoriesTab t={t} headers={headers} status={s} onOpenSync={() => goTo('sync')} /></TabsContent>
            <TabsContent value="deployments"><DeploymentsTab t={t} headers={headers} /></TabsContent>
            <TabsContent value="sync"><SyncTab t={t} headers={headers} /></TabsContent>
            <TabsContent value="settings"><SettingsTab t={t} headers={headers} status={s} onChanged={status.reload} /></TabsContent>
          </Tabs>
        )}
      </div>
    </Layout>
  );
}

/** GitHub returns here after sign-in. The signed-in employee's own session
    finishes the connection, so a link made by someone else can't. */
export function GitInfoCallbackPage() {
  const { isDark } = useTheme();
  const t = themeOf(isDark);
  const headers = useHeaders();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState('');
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return; // the code works once
    started.current = true;
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) { setError(params.get('error') ? 'GitHub access was not granted.' : 'This GitHub sign-in link is incomplete.'); return; }
    axios.post(`${GIT_API}/accounts/callback`, { code, state }, { headers }).then(({ data }) => {
      toast.success(`@${data.login} connected`);
      if (data.warning) toast.error(data.warning);
      navigate(`/git-info?tab=${data.repositories ? 'repositories' : 'accounts'}`, { replace: true });
    }).catch((err) => setError(errorText(err, 'Could not connect the account')));
  }, [headers, navigate, params]);
  return (
    <Layout>
      <Panel t={t} title="Connecting GitHub">
        {error ? <><p role="alert" className="text-sm text-[#ef4444]">{error}</p><Button className={PRIMARY} asChild><Link to="/git-info?tab=accounts">Back to GitHub Accounts</Link></Button></> : <p className={`text-sm ${t.textSecondary}`}><Loader2 className="inline h-4 w-4 animate-spin mr-2" />Finishing up…</p>}
      </Panel>
    </Layout>
  );
}
