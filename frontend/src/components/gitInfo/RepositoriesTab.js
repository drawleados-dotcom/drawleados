import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Globe, History, Loader2, Lock, Plus, Search, Settings2 } from 'lucide-react';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { errorText, GIT_API, NativeSelect, Panel, Pill, PRIMARY, Results, Table, useGitData, when } from './shared';

const API = process.env.REACT_APP_BACKEND_URL;

function SetupDialog({ t, headers, repo, onClose, onSaved }) {
  const ev = repo.evidence || {};
  const [form, setForm] = useState({
    project_id: repo.project_missing ? '' : repo.project_id || '', department: repo.department || '', category: repo.category || '',
    method: ev.method || 'workflow', workflow_id: ev.workflow_id ? String(ev.workflow_id) : '', branch: ev.branch || repo.default_branch,
    environment: ev.environment || '', jobs: ev.job_names || [], confirmed: false,
  });
  const [projects, setProjects] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [options, setOptions] = useState(null);
  const [jobs, setJobs] = useState(null);
  const [error, setError] = useState('');
  const [needsConfirm, setNeedsConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch) => { setNeedsConfirm(''); setForm((f) => ({ ...f, confirmed: false, ...patch })); };
  const optionsUrl = `${GIT_API}/repositories/${repo.repo_id}/evidence-options`;

  useEffect(() => {
    axios.get(`${API}/api/projects`, { headers }).then((r) => setProjects(r.data || [])).catch(() => setError('Could not load projects'));
    axios.get(`${API}/api/department-categories`, { headers }).then((r) => setDepartments(r.data || [])).catch(() => {});
    axios.get(optionsUrl, { headers }).then((r) => setOptions(r.data)).catch((e) => { setOptions({ workflows: [], environments: [] }); setError(errorText(e, 'Could not read this repository from GitHub')); });
  }, [headers, optionsUrl]);

  const { method, workflow_id: workflowId, branch } = form;
  useEffect(() => {
    if (method !== 'workflow' || !workflowId) { setJobs(null); return undefined; }
    let stale = false;
    setJobs(null);
    const timer = setTimeout(() => {
      axios.get(optionsUrl, { headers, params: { workflow_id: workflowId, branch } }).then((r) => {
        if (stale) return;
        setJobs(r.data.jobs);
        setForm((f) => (f.jobs.length ? f : { ...f, jobs: r.data.jobs.filter((j) => j.suggested).map((j) => j.name) }));
      }).catch((e) => { if (!stale) { setJobs([]); setError(errorText(e)); } });
    }, 400);
    return () => { stale = true; clearTimeout(timer); };
  }, [headers, optionsUrl, method, workflowId, branch]);

  const project = projects.find((p) => p.project_id === form.project_id);
  const deptOptions = departments.filter((d) => !project?.departments?.length || project.departments.includes(d.dept_key));
  const categories = departments.find((d) => d.dept_key === form.department)?.categories || [];
  const names = [...new Set([...(jobs || []).map((j) => j.name), ...form.jobs])];

  const save = async () => {
    setSaving(true);
    setError('');
    const evidence = method === 'environment' ? { method, environment: form.environment } : {
      method, workflow_id: Number(workflowId) || null, branch, job_names: form.jobs,
      workflow_name: options?.workflows.find((w) => String(w.id) === workflowId)?.name || ev.workflow_name,
    };
    try {
      const { data } = await axios.put(`${GIT_API}/repositories/${repo.repo_id}/config`, {
        project_id: form.project_id, department: form.department || null, category: form.category || null, evidence, confirmed_production: form.confirmed,
      }, { headers });
      toast.success(`${repo.full_name} is set up`);
      onSaved(!data.history_scanned);
    } catch (err) {
      if (err.response?.status === 422 && typeof err.response.data?.detail === 'string') setNeedsConfirm(err.response.data.detail);
      else setError(errorText(err, 'Could not save'));
    } finally {
      setSaving(false);
    }
  };
  const ready = form.project_id && (method === 'environment' ? form.environment : workflowId && form.jobs.length);
  const field = 'space-y-1.5';
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className={`max-w-2xl max-h-[90vh] overflow-y-auto ${t.bgCard} ${t.borderColor} ${t.textPrimary}`} data-testid="git-repo-setup">
        <DialogHeader>
          <DialogTitle>Set up {repo.full_name}</DialogTitle>
          <DialogDescription className={t.textSecondary}>Choose its project, and what proves that work went live.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className={`${field} sm:col-span-2`}>
            <Label htmlFor="git-project">Drawlead OS project *</Label>
            <NativeSelect t={t} id="git-project" className="w-full" value={form.project_id} onChange={(e) => set({ project_id: e.target.value, department: '', category: '' })}>
              <option value="">Choose a project</option>
              {projects.map((p) => <option key={p.project_id} value={p.project_id}>{p.name}</option>)}
            </NativeSelect>
          </div>
          <div className={field}>
            <Label htmlFor="git-dept">Department</Label>
            <NativeSelect t={t} id="git-dept" className="w-full" value={form.department} onChange={(e) => set({ department: e.target.value, category: '' })}>
              <option value="">Use the project's department</option>
              {deptOptions.map((d) => <option key={d.dept_key} value={d.dept_key}>{d.label}</option>)}
            </NativeSelect>
          </div>
          <div className={field}>
            <Label htmlFor="git-cat">Category</Label>
            <NativeSelect t={t} id="git-cat" className="w-full" value={form.category} disabled={!categories.length} onChange={(e) => set({ category: e.target.value })}>
              <option value="">No category</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </NativeSelect>
          </div>
          <div className={`${field} sm:col-span-2`}>
            <Label htmlFor="git-method">What proves a production deployment? *</Label>
            <NativeSelect t={t} id="git-method" className="w-full" value={method} onChange={(e) => set({ method: e.target.value })}>
              <option value="workflow">A job in a GitHub Actions workflow</option>
              <option value="environment">A GitHub deployment environment</option>
            </NativeSelect>
          </div>
          {!options ? <p className={`text-sm sm:col-span-2 ${t.textSecondary}`}><Loader2 className="inline h-4 w-4 animate-spin mr-2" />Reading the repository…</p> : method === 'environment' ? (
            <div className={`${field} sm:col-span-2`}>
              <Label htmlFor="git-env">Production environment *</Label>
              <NativeSelect t={t} id="git-env" className="w-full" value={form.environment} onChange={(e) => set({ environment: e.target.value })}>
                <option value="">{options.environments.length ? 'Choose an environment' : 'This repository has no environments'}</option>
                {[...new Set([...options.environments.map((e) => e.name), form.environment].filter(Boolean))].map((n) => <option key={n} value={n}>{n}</option>)}
              </NativeSelect>
            </div>
          ) : (
            <>
              <div className={field}>
                <Label htmlFor="git-flow">Workflow *</Label>
                <NativeSelect t={t} id="git-flow" className="w-full" value={workflowId} onChange={(e) => set({ workflow_id: e.target.value, jobs: [] })}>
                  <option value="">{options.workflows.length ? 'Choose a workflow' : 'This repository has no workflows'}</option>
                  {options.workflows.map((w) => <option key={w.id} value={String(w.id)}>{w.name}</option>)}
                </NativeSelect>
              </div>
              <div className={field}>
                <Label htmlFor="git-branch">Production branch *</Label>
                <Input id="git-branch" value={branch} onChange={(e) => set({ branch: e.target.value })} className={`${t.bgSecondary} ${t.borderColor}`} />
              </div>
              {workflowId && (
                <fieldset className="space-y-2 sm:col-span-2">
                  <legend className="text-sm font-medium">Job that deploys to production *</legend>
                  <p className={`text-xs ${t.textSecondary}`}>Pick only the deploy step, not the build. If the job was renamed over time, pick each name.</p>
                  {!jobs ? <Loader2 className="h-4 w-4 animate-spin" /> : names.length ? names.map((n) => (
                    <label key={n} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={form.jobs.includes(n)} onCheckedChange={(v) => set({ jobs: v ? [...form.jobs, n] : form.jobs.filter((x) => x !== n) })} /> {n}
                    </label>
                  )) : <p className={`text-sm ${t.textSecondary}`}>No successful run found on this branch.</p>}
                </fieldset>
              )}
            </>
          )}
        </div>
        {needsConfirm && (
          <label className="flex items-start gap-2 rounded-lg border border-[#f59e0b]/50 bg-[#f59e0b]/10 p-3 text-sm" data-testid="git-confirm-production">
            <Checkbox className="mt-0.5" checked={form.confirmed} onCheckedChange={(v) => setForm((f) => ({ ...f, confirmed: !!v }))} />
            <span>{needsConfirm}<br /><strong>I confirm this deploys to production.</strong></span>
          </label>
        )}
        {error && <p className="text-sm text-[#ef4444]" role="alert">{error}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" className={`${t.borderColor} ${t.textPrimary}`} onClick={onClose} disabled={saving}>Cancel</Button>
          <Button className={PRIMARY} onClick={save} disabled={!ready || saving || (needsConfirm && !form.confirmed)} data-testid="git-repo-save">{saving && <Loader2 className="h-4 w-4 animate-spin" />} Save and switch on</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function RepositoriesTab({ t, headers, status, onOpenSync }) {
  const state = useGitData('/repositories', headers);
  const accounts = useGitData('/accounts', headers);
  const [search, setSearch] = useState('');
  const [setup, setSetup] = useState(null);
  const [askScan, setAskScan] = useState(null);
  const [adding, setAdding] = useState(false);
  const [pub, setPub] = useState({ account_id: '', full_name: '' });
  const [busy, setBusy] = useState('');
  const mine = (accounts.data || []).filter((a) => a.is_mine && a.connected);
  const outline = `${t.borderColor} ${t.textPrimary}`;

  const run = async (key, fn, done) => {
    setBusy(key);
    try { await fn(); if (done) done(); state.reload(); } catch (err) { toast.error(errorText(err)); } finally { setBusy(''); }
  };
  const scan = (r) => run(r.repo_id, () => axios.post(`${GIT_API}/repositories/${r.repo_id}/scan`, {}, { headers }), () => { setAskScan(null); toast.success('Scan started'); onOpenSync(); });
  const q = search.trim().toLowerCase();

  return (
    <Panel t={t} title="Repositories" subtitle="Map each repository to a project. Repositories without a project never create tasks."
      actions={<>
        <div className="relative"><Search className={`absolute left-3 top-2.5 h-4 w-4 ${t.textSecondary}`} /><Input aria-label="Search repositories" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} className={`pl-9 w-48 ${t.bgSecondary} ${t.borderColor} ${t.textPrimary}`} /></div>
        <Button variant="outline" className={outline} disabled={!mine.length || !status.enabled} onClick={() => { setPub({ account_id: mine[0].account_id, full_name: '' }); setAdding(true); }}><Plus className="h-4 w-4" /> Add public repository</Button>
      </>}>
      <Results t={t} state={state} empty="No repositories yet" hint={mine.length ? 'Choose which repositories to share from GitHub Accounts → Choose repositories on GitHub, then refresh.' : 'Connect a GitHub account first.'}>
        {(rows) => (
          <Table t={t} head={['Repository', 'Project', 'Production proof', 'Last sync', 'On', '']}>
            {rows.filter((r) => !q || `${r.full_name} ${r.project_name || ''}`.toLowerCase().includes(q)).map((r) => (
              <tr key={r.repo_id} className={`border-b last:border-b-0 ${t.borderColor}`} data-testid={`git-repo-${r.full_name}`}>
                <td className="px-3 py-3">
                  <a href={r.html_url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline inline-flex items-center gap-1.5">{r.private ? <Lock className="h-3.5 w-3.5" aria-label="Private" /> : <Globe className="h-3.5 w-3.5" aria-label="Public" />}{r.full_name}</a>
                  <p className={`text-xs ${t.textSecondary}`}>{r.accounts.map((a) => `@${a.login}`).join(', ')}{r.configured_by_name && ` · set up by ${r.configured_by_name}`}</p>
                </td>
                <td className="px-3 py-3">{r.project_name || <Pill tone={r.project_missing ? 'red' : 'amber'}>{r.project_missing ? 'Project deleted' : 'Not mapped'}</Pill>}</td>
                <td className={`px-3 py-3 text-xs ${t.textSecondary}`}>{!r.evidence ? '—' : r.evidence.method === 'environment' ? `Environment “${r.evidence.environment}”` : `${r.evidence.workflow_name || 'Workflow'} → ${r.evidence.job_names.join(', ')} (${r.evidence.branch})`}</td>
                <td className="px-3 py-3 whitespace-nowrap">{when(r.last_success_at)}{r.last_error && <p className="text-xs text-[#ef4444] whitespace-normal max-w-[220px]">{r.last_error}</p>}</td>
                <td className="px-3 py-3"><Switch aria-label={`Sync ${r.full_name}`} className="data-[state=checked]:bg-[#6366f1]" checked={!!r.enabled} disabled={!r.can_manage || !r.evidence || busy === r.repo_id}
                  onCheckedChange={(v) => run(r.repo_id, () => axios.patch(`${GIT_API}/repositories/${r.repo_id}`, { enabled: v }, { headers }))} /></td>
                <td className="px-3 py-3">
                  <div className="flex justify-end gap-2">
                    {r.enabled && <Button size="sm" variant="outline" className={outline} disabled={busy === r.repo_id || !status.enabled} onClick={() => scan(r)}><History className="h-4 w-4" /> {r.history_scanned_at ? 'Rescan' : 'Scan history'}</Button>}
                    {r.can_manage && <Button size="sm" className={r.evidence ? '' : PRIMARY} variant={r.evidence ? 'ghost' : 'default'} disabled={!status.enabled} onClick={() => setSetup(r)}><Settings2 className="h-4 w-4" /> {r.evidence ? 'Edit' : 'Set up'}</Button>}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Results>

      {setup && <SetupDialog t={t} headers={headers} repo={setup} onClose={() => setSetup(null)} onSaved={(offer) => { if (offer) setAskScan(setup); setSetup(null); state.reload(); }} />}

      <Dialog open={!!askScan} onOpenChange={(o) => { if (!o) setAskScan(null); }}>
        <DialogContent className={`${t.bgCard} ${t.borderColor} ${t.textPrimary}`} data-testid="git-ask-scan">
          <DialogHeader>
            <DialogTitle>Import past work too?</DialogTitle>
            <DialogDescription className={t.textSecondary}>New deployments of {askScan?.full_name} now sync on their own. You can also scan its whole history, from the first verified production deployment until today, and add that work as completed tasks on the dates it went live.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" className={outline} onClick={() => setAskScan(null)}>Not now</Button>
            <Button className={PRIMARY} disabled={!!busy} onClick={() => scan(askScan)}><History className="h-4 w-4" /> Scan full history</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className={`${t.bgCard} ${t.borderColor} ${t.textPrimary}`}>
          <DialogHeader>
            <DialogTitle>Add a public repository</DialogTitle>
            <DialogDescription className={t.textSecondary}>For public repositories where the GitHub App isn't installed. These sync on a regular check instead of instantly.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5"><Label htmlFor="git-pub-account">Read it with</Label><NativeSelect t={t} id="git-pub-account" className="w-full" value={pub.account_id} onChange={(e) => setPub({ ...pub, account_id: e.target.value })}>{mine.map((a) => <option key={a.account_id} value={a.account_id}>@{a.login}</option>)}</NativeSelect></div>
            <div className="space-y-1.5"><Label htmlFor="git-pub-name">Repository</Label><Input id="git-pub-name" placeholder="owner/name" value={pub.full_name} onChange={(e) => setPub({ ...pub, full_name: e.target.value })} className={`${t.bgSecondary} ${t.borderColor}`} /></div>
          </div>
          <DialogFooter><Button className={PRIMARY} disabled={!pub.full_name.trim() || busy === 'public'} onClick={() => run('public', () => axios.post(`${GIT_API}/repositories/public`, pub, { headers }), () => setAdding(false))}>Add</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
