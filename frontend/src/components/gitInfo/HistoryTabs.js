import React, { useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Eye, ExternalLink, GitCommit, Loader2, RotateCcw, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Progress } from '../ui/progress';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import useAutoRefresh from '../../hooks/useAutoRefresh';
import { errorText, GIT_API, NativeSelect, Pager, Panel, Results, StatusPill, Table, useGitData, when } from './shared';

const LINK = 'text-[#3b82f6] hover:text-[#2563eb] inline-flex items-center gap-1';
const people = (d) => (d.developers || []).map((x) => x.name || `@${x.login}`).join(', ') || '—';
const logins = (d) => (d.developers || []).map((x) => `@${x.login}`).join(', ') || '—';

function DeploymentDialog({ t, headers, id, onClose }) {
  const state = useGitData(`/deployments/${id}`, headers);
  const d = state.data;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className={`max-w-2xl max-h-[90vh] overflow-y-auto ${t.bgCard} ${t.borderColor} ${t.textPrimary}`} data-testid="git-deployment-detail">
        <DialogHeader>
          <DialogTitle>{d ? d.repository : 'Deployment'}</DialogTitle>
          <DialogDescription className={t.textSecondary}>{d ? when(d.deployed_at) : 'Loading…'}</DialogDescription>
        </DialogHeader>
        {state.error && <p className="text-sm text-[#ef4444]" role="alert">{state.error}</p>}
        {!d && !state.error && <Loader2 className="h-5 w-5 animate-spin mx-auto" />}
        {d && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3">
              {[['Status', <StatusPill key="s" status={d.status} />], ['Project', d.project_name || '—'], ['Developers', people(d)], ['GitHub accounts', logins(d)], ['Commits', d.commit_count ?? '—'], ['Triggered by', d.triggered_by ? `@${d.triggered_by}` : '—']].map(([k, v]) => (
                <div key={k}><p className={`text-xs ${t.textSecondary}`}>{k}</p><div>{v}</div></div>
              ))}
            </div>
            {d.note && <p className={t.textSecondary}>{d.note}</p>}
            <div className="flex gap-4">
              {d.html_url && <a className={LINK} href={d.html_url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-3.5 w-3.5" /> Deployment on GitHub</a>}
              {d.commit_url && <a className={LINK} href={d.commit_url} target="_blank" rel="noopener noreferrer"><GitCommit className="h-3.5 w-3.5" /> {d.sha.slice(0, 7)}</a>}
            </div>
            <div className="space-y-2">
              <h3 className="font-semibold">Generated tasks ({d.tasks.length})</h3>
              {d.tasks.map((x) => (
                <div key={x.task_id} className={`rounded-lg p-3 ${t.bgSecondary}`}><p className="font-medium">{x.task_name}</p><p className={t.textSecondary}>{x.description}</p><p className={`text-xs mt-1 ${t.textSecondary}`}>{x.assigned_to_name} · @{x.git.account_login}</p></div>
              ))}
              {!d.tasks.length && <p className={t.textSecondary}>No tasks came from this deployment.</p>}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DeploymentsTab({ t, headers }) {
  const [f, setF] = useState({ repo_id: '', developer: '', status: '', date_from: '', date_to: '', page: 1 });
  const state = useGitData('/deployments', headers, f);
  const repos = useGitData('/repositories', headers);
  const [open, setOpen] = useState(null);
  const set = (patch) => setF((x) => ({ ...x, page: 1, ...patch }));
  const input = `w-[150px] ${t.bgSecondary} ${t.borderColor} ${t.textPrimary}`;
  return (
    <Panel t={t} title="Deployment History" subtitle="Production deployments and the tasks they created."
      actions={<>
        <NativeSelect t={t} aria-label="Repository" value={f.repo_id} onChange={(e) => set({ repo_id: e.target.value })}><option value="">All repositories</option>{(repos.data || []).filter((r) => r.evidence).map((r) => <option key={r.repo_id} value={r.repo_id}>{r.full_name}</option>)}</NativeSelect>
        {state.data?.developers && <NativeSelect t={t} aria-label="Developer" value={f.developer} onChange={(e) => set({ developer: e.target.value })} data-testid="git-filter-developer"><option value="">All developers</option>{state.data.developers.map((d) => <option key={d.user_id} value={d.user_id}>{d.name}</option>)}</NativeSelect>}
        <NativeSelect t={t} aria-label="Status" value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="">All statuses</option>{[['success', 'Successful'], ['failed', 'Failed'], ['cancelled', 'Cancelled'], ['unverified', 'Unverified'], ['in_progress', 'In progress']].map(([k, v]) => <option key={k} value={k}>{v}</option>)}</NativeSelect>
        <Input type="date" aria-label="From date" value={f.date_from} onChange={(e) => set({ date_from: e.target.value })} className={input} />
        <Input type="date" aria-label="To date" value={f.date_to} onChange={(e) => set({ date_to: e.target.value })} className={input} />
      </>}>
      <Results t={t} state={state} empty="No deployments to show" hint="They appear here after a repository has been set up and synced.">
        {(rows) => (
          <Table t={t} head={['Date', 'Project', 'Repository', 'Developer', 'GitHub account', 'Status', 'Commit', 'Tasks', 'Summary', '']}>
            {rows.map((d) => (
              <tr key={d.deployment_id} className={`border-b last:border-b-0 ${t.borderColor}`}>
                <td className="px-3 py-3 whitespace-nowrap">{when(d.deployed_at)}</td>
                <td className="px-3 py-3">{d.project_name || '—'}</td>
                <td className="px-3 py-3 whitespace-nowrap">{d.repository}</td>
                <td className="px-3 py-3">{people(d)}</td>
                <td className="px-3 py-3">{logins(d)}</td>
                <td className="px-3 py-3"><StatusPill status={d.status} /></td>
                <td className="px-3 py-3">{d.commit_url && <a className={LINK} href={d.commit_url} target="_blank" rel="noopener noreferrer">{d.sha.slice(0, 7)}</a>}</td>
                <td className="px-3 py-3">{d.task_count}</td>
                <td className="px-3 py-3"><p className="line-clamp-2 max-w-[280px]" title={d.summary || d.note || ''}>{d.summary || d.note || '—'}</p></td>
                <td className="px-3 py-3"><div className="flex">
                  <Button size="sm" variant="ghost" onClick={() => setOpen(d.deployment_id)} aria-label="View details"><Eye className="h-4 w-4" /></Button>
                  {d.html_url && <Button size="sm" variant="ghost" asChild><a href={d.html_url} target="_blank" rel="noopener noreferrer" aria-label="Open on GitHub"><ExternalLink className="h-4 w-4" /></a></Button>}
                </div></td>
              </tr>
            ))}
          </Table>
        )}
      </Results>
      <Pager t={t} data={state.data} onPage={(page) => setF((x) => ({ ...x, page }))} />
      {open && <DeploymentDialog t={t} headers={headers} id={open} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

const JOB = { initial: 'Full history scan', auto: 'Automatic sync', rescan: 'Rescan' };
const COUNTS = [['imported', 'Imported'], ['skipped', 'Skipped'], ['duplicates', 'Duplicates'], ['unverified', 'Unverified'], ['failed', 'Failed']];
const REVIEW = { unidentified_developer: 'Unknown developer', unmapped_repository: 'No project', unverified_deployment: 'Unverified deployment', history_gap: 'Missing history' };

export function SyncTab({ t, headers }) {
  const [f, setF] = useState({ type: '', page: 1 });
  const jobs = useGitData('/sync-jobs', headers, f);
  const [reviewPage, setReviewPage] = useState(1);
  const reviews = useGitData('/reviews', headers, { page: reviewPage });
  const [busy, setBusy] = useState('');
  const active = (jobs.data?.items || []).some((j) => ['queued', 'running'].includes(j.status));
  useAutoRefresh([jobs.reload, reviews.reload], { interval: active ? 4000 : 30000 });
  const act = async (path, done) => {
    setBusy(path);
    try { await axios.post(`${GIT_API}${path}`, {}, { headers }); toast.success(done); jobs.reload(); reviews.reload(); } catch (err) { toast.error(errorText(err)); } finally { setBusy(''); }
  };
  return (
    <div className="space-y-4">
      <Panel t={t} title="Sync History" subtitle="Every scan and automatic sync. Scans carry on after a restart or a GitHub rate limit."
        actions={<NativeSelect t={t} aria-label="Sync type" value={f.type} onChange={(e) => setF({ type: e.target.value, page: 1 })}><option value="">All types</option>{Object.entries(JOB).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</NativeSelect>}>
        <Results t={t} state={jobs} empty="Nothing has synced yet">
          {(rows) => (
            <Table t={t} head={['Started', 'Repository', 'Type', 'Status', ...COUNTS.map(([, v]) => v), 'Last success', '']}>
              {rows.map((j) => (
                <tr key={j.job_id} className={`border-b last:border-b-0 ${t.borderColor}`} data-testid={`git-job-${j.type}`}>
                  <td className="px-3 py-3 min-w-[110px]">{when(j.started_at || j.created_at)}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{j.repository}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{JOB[j.type]}{j.requested_by_name && <p className={`text-xs ${t.textSecondary}`}>by {j.requested_by_name}</p>}</td>
                  <td className="px-3 py-3 min-w-[170px]">
                    <StatusPill status={j.status} />
                    {['queued', 'running'].includes(j.status) && (
                      <div className="mt-2 space-y-1">
                        {j.listed && j.total > 0 && <Progress value={Math.min(100, (j.processed / j.total) * 100)} className="h-1.5" />}
                        <p className={`text-xs ${t.textSecondary}`}>{j.listed && j.total > 0 ? `${j.processed} of ${j.total} deployments` : `${j.phase}${j.counts.deployments ? ` · ${j.counts.deployments} found` : ''}`}</p>
                      </div>
                    )}
                    {j.error && <p className="text-xs mt-1 text-[#ef4444]">{j.error}</p>}
                  </td>
                  {COUNTS.map(([k]) => <td key={k} className="px-3 py-3">{j.counts[k]}</td>)}
                  <td className="px-3 py-3 min-w-[110px]">{when(j.last_success_at)}</td>
                  <td className="px-3 py-3">
                    {j.can_manage && ['failed', 'cancelled'].includes(j.status) && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(`/sync-jobs/${j.job_id}/retry`, 'Queued again')}><RotateCcw className="h-4 w-4" /> Retry</Button>}
                    {j.can_manage && ['queued', 'running'].includes(j.status) && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(`/sync-jobs/${j.job_id}/cancel`, 'Cancelled')}><X className="h-4 w-4" /> Cancel</Button>}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Results>
        <Pager t={t} data={jobs.data} onPage={(page) => setF((x) => ({ ...x, page }))} />
      </Panel>
      <Panel t={t} title="Needs review" subtitle="Deployed work that wasn't turned into a task because something couldn't be verified.">
        <Results t={t} state={reviews} empty="Nothing to review">
          {(rows) => (
            <Table t={t} head={['Deployed', 'Repository', 'Reason', 'Details', '']}>
              {rows.map((r) => (
                <tr key={r.review_id} className={`border-b last:border-b-0 ${t.borderColor}`}>
                  <td className="px-3 py-3 whitespace-nowrap">{when(r.deployed_at)}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{r.repository}</td>
                  <td className="px-3 py-3 whitespace-nowrap">{REVIEW[r.kind]}</td>
                  <td className="px-3 py-3">{r.login && <strong>{r.github_user_id ? `@${r.login}` : r.login} · {r.commit_count} commit{r.commit_count === 1 ? '' : 's'}. </strong>}{r.note || 'Map this repository to a project.'}</td>
                  <td className="px-3 py-3"><div className="flex justify-end gap-1">
                    {r.can_retry && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(`/reviews/${r.review_id}/retry`, 'Import started')}><RotateCcw className="h-4 w-4" /> Import now</Button>}
                    {r.html_url && <Button size="sm" variant="ghost" asChild><a href={r.html_url} target="_blank" rel="noopener noreferrer" aria-label="Open on GitHub"><ExternalLink className="h-4 w-4" /></a></Button>}
                    {r.can_manage && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act(`/reviews/${r.review_id}/dismiss`, 'Dismissed')}>Dismiss</Button>}
                  </div></td>
                </tr>
              ))}
            </Table>
          )}
        </Results>
        <Pager t={t} data={reviews.data && { ...reviews.data, page: reviewPage, page_size: 50 }} onPage={setReviewPage} />
      </Panel>
    </div>
  );
}
