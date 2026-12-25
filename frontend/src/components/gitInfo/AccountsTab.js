import React, { useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { ExternalLink, Github, Loader2, Plus, RefreshCw, Unplug } from 'lucide-react';
import { Button } from '../ui/button';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { errorText, GIT_API, NativeSelect, Panel, PRIMARY, Results, StatusPill, useGitData, when } from './shared';

const TYPES = { personal: 'Personal', company: 'Company', client: 'Client' };

export default function AccountsTab({ t, headers, status }) {
  const state = useGitData('/accounts', headers);
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState('personal');
  const [busy, setBusy] = useState('');
  const [leaving, setLeaving] = useState(null);

  const act = async (key, fn, done) => {
    setBusy(key);
    try {
      const res = await fn();
      if (done) toast.success(typeof done === 'function' ? done(res.data) : done);
      state.reload();
      return true;
    } catch (err) {
      toast.error(errorText(err));
      return false;
    } finally {
      setBusy('');
    }
  };
  const connect = async () => {
    setBusy('connect');
    try {
      const { data } = await axios.post(`${GIT_API}/accounts/connect`, { account_type: type }, { headers });
      window.location.assign(data.url);
    } catch (err) {
      toast.error(errorText(err));
      setBusy('');
    }
  };
  const patch = (a, body) => act(a.account_id, () => axios.patch(`${GIT_API}/accounts/${a.account_id}`, body, { headers }));
  const outline = `${t.borderColor} ${t.textPrimary}`;
  const canConnect = status.enabled && status.configured;
  const connectButton = <Button className={PRIMARY} disabled={!canConnect} onClick={() => setAdding(true)} data-testid="git-connect"><Plus className="h-4 w-4" /> Connect GitHub account</Button>;

  return (
    <Panel t={t} title="GitHub Accounts" subtitle="Connecting is optional. You can add several accounts: personal, company or client." actions={connectButton}>
      <Results t={t} state={state} empty="No GitHub account connected" hint="Connect one to turn your deployed work into completed tasks.">
        {(rows) => (
          <div className="grid gap-3 lg:grid-cols-2">
            {rows.map((a) => {
              const off = !a.connected || busy === a.account_id;
              return (
                <div key={a.account_id} className={`rounded-xl border p-4 space-y-4 ${t.borderColor}`} data-testid={`git-account-${a.login}`}>
                  <div className="flex items-center gap-3">
                    {a.avatar_url ? <img src={a.avatar_url} alt="" className="h-10 w-10 rounded-full" /> : <Github className={`h-10 w-10 ${t.textSecondary}`} />}
                    <div className="flex-1 min-w-0">
                      <p className={`font-semibold truncate ${t.textPrimary}`}>@{a.login}</p>
                      <p className={`text-xs ${t.textSecondary}`}>{a.is_mine ? 'Your account' : a.user_name} · {a.enabled_repositories} of {a.repositories} repositories on</p>
                    </div>
                    <StatusPill status={a.status} />
                  </div>
                  {a.connected ? (
                    <>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5">
                          <Label className={`text-xs ${t.textSecondary}`} htmlFor={`type-${a.account_id}`}>Account type</Label>
                          <NativeSelect t={t} id={`type-${a.account_id}`} className="w-full" value={a.account_type} disabled={off} onChange={(e) => patch(a, { account_type: e.target.value })}>
                            {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                          </NativeSelect>
                        </div>
                        {[['enabled', 'Sync enabled'], ['auto_complete', 'Auto task completion']].map(([k, label]) => (
                          <div key={k} className="space-y-1.5">
                            <Label className={`text-xs ${t.textSecondary}`} htmlFor={`${k}-${a.account_id}`}>{label}</Label>
                            <div className="h-9 flex items-center"><Switch id={`${k}-${a.account_id}`} className="data-[state=checked]:bg-[#6366f1]" checked={!!a[k]} disabled={off} onCheckedChange={(v) => patch(a, { [k]: v })} /></div>
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {a.is_mine && a.status === 'reauth_required' && <Button size="sm" className={PRIMARY} disabled={!canConnect} onClick={() => { setType(a.account_type); setAdding(true); }}>Reconnect</Button>}
                        {a.is_mine && a.status === 'connected' && (
                          <Button size="sm" variant="outline" className={outline} disabled={off || !status.enabled}
                            onClick={() => act(a.account_id, () => axios.post(`${GIT_API}/accounts/${a.account_id}/refresh`, {}, { headers }), (d) => `${d.repositories} repositories found`)}>
                            <RefreshCw className={`h-4 w-4 ${busy === a.account_id ? 'animate-spin' : ''}`} /> Refresh repositories
                          </Button>
                        )}
                        {a.is_mine && status.install_url && <Button size="sm" variant="outline" className={outline} asChild><a href={status.install_url} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-4 w-4" /> Choose repositories on GitHub</a></Button>}
                        <Button size="sm" variant="ghost" className="text-[#ef4444]" disabled={off} onClick={() => setLeaving(a)}><Unplug className="h-4 w-4" /> Disconnect</Button>
                      </div>
                    </>
                  ) : <p className={`text-xs ${t.textSecondary}`}>Disconnected {when(a.disconnected_at)}. Imported tasks are kept.</p>}
                </div>
              );
            })}
          </div>
        )}
      </Results>

      <Dialog open={adding} onOpenChange={(o) => { if (busy !== 'connect') setAdding(o); }}>
        <DialogContent className={`${t.bgCard} ${t.borderColor} ${t.textPrimary}`}>
          <DialogHeader>
            <DialogTitle>Connect a GitHub account</DialogTitle>
            <DialogDescription className={t.textSecondary}>You sign in on GitHub to prove the account is yours. Drawlead OS gets read-only access and never sees your password.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="git-account-type">Account type</Label>
            <NativeSelect t={t} id="git-account-type" className="w-full" value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </NativeSelect>
          </div>
          <DialogFooter><Button className={PRIMARY} onClick={connect} disabled={busy === 'connect'}>{busy === 'connect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Github className="h-4 w-4" />} Continue to GitHub</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!leaving} onOpenChange={(o) => { if (!o) setLeaving(null); }}>
        <DialogContent className={`${t.bgCard} ${t.borderColor} ${t.textPrimary}`}>
          <DialogHeader>
            <DialogTitle>Disconnect @{leaving?.login}?</DialogTitle>
            <DialogDescription className={t.textSecondary}>New deployments stop creating tasks for this account. Tasks and deployment history already imported are kept.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" className={outline} onClick={() => setLeaving(null)}>Cancel</Button>
            <Button className="bg-[#ef4444] hover:bg-[#dc2626] text-white" disabled={!!busy}
              onClick={async () => { if (await act(leaving.account_id, () => axios.delete(`${GIT_API}/accounts/${leaving.account_id}`, { headers }), 'Account disconnected')) setLeaving(null); }}>Disconnect</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
