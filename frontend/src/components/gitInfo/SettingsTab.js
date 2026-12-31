import React, { useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Label } from '../ui/label';
import { Switch } from '../ui/switch';
import { errorText, GIT_API, NativeSelect, Pager, Panel, Results, Table, useGitData, when } from './shared';

const SWITCHES = [
  ['enabled', 'Git Info', 'Off: nothing syncs, no one can connect, and My Tasks looks exactly as it did before. Imported work is kept and comes back when this is on.'],
  ['ai_enabled', 'AI summaries', 'Commit messages, pull request text and file names are sent to the AI provider already used by Drawlead OS, with passwords and keys removed. Off: summaries use the commit messages only.'],
  ['ai_include_diffs', 'Let the AI read code changes', 'Adds short code excerpts for better summaries. Leave off for client code that must not leave the server.'],
];

function AdminSettings({ t, headers, onChanged }) {
  const state = useGitData('/settings', headers);
  const [page, setPage] = useState(1);
  const audit = useGitData('/audit', headers, { page });
  const [busy, setBusy] = useState(false);
  const s = state.data;
  const save = async (body) => {
    setBusy(true);
    try {
      await axios.put(`${GIT_API}/settings`, body, { headers });
      toast.success('Settings saved');
      state.reload(); audit.reload(); onChanged();
    } catch (err) { toast.error(errorText(err)); } finally { setBusy(false); }
  };
  if (!s) return <Panel t={t}>{state.error ? <p role="alert" className="text-sm text-[#ef4444]">{state.error}</p> : <Loader2 className="h-5 w-5 animate-spin" />}</Panel>;
  return (
    <>
      <Panel t={t} title="Settings">
        {s.missing_config.length > 0 && (
          <div className={`rounded-lg border border-[#f59e0b]/50 bg-[#f59e0b]/10 p-3 text-sm ${t.textPrimary}`}>
            <p className="font-medium">GitHub isn't set up on the server yet</p>
            <p>Add these to the server's environment: {s.missing_config.join(', ')}. The steps are in docs/GIT_INFO_SETUP.md.</p>
          </div>
        )}
        {SWITCHES.map(([k, label, help]) => (
          <div key={k} className={`flex items-start justify-between gap-4 border-b pb-4 ${t.borderColor}`}>
            <div><Label htmlFor={`git-set-${k}`} className={t.textPrimary}>{label}</Label><p className={`text-sm max-w-2xl ${t.textSecondary}`}>{help}</p></div>
            <Switch id={`git-set-${k}`} className="data-[state=checked]:bg-[#6366f1]" checked={!!s[k]} disabled={busy || (k === 'enabled' && !s.enabled && s.missing_config.length > 0) || (k === 'ai_include_diffs' && !s.ai_enabled)} onCheckedChange={(v) => save({ [k]: v })} data-testid={`git-set-${k}`} />
          </div>
        ))}
        <div className="flex items-center justify-between gap-4">
          <div><Label htmlFor="git-poll" className={t.textPrimary}>Regular check</Label><p className={`text-sm ${t.textSecondary}`}>Finds deployments whose notification was missed.</p></div>
          <NativeSelect t={t} id="git-poll" value={s.poll_minutes} disabled={busy} onChange={(e) => save({ poll_minutes: Number(e.target.value) })}>{[...new Set([15, 30, 60, 180, 720, s.poll_minutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? '' : 's'}`}</option>)}</NativeSelect>
        </div>
        {s.webhook_url && <div className={`text-sm space-y-1 break-all ${t.textSecondary}`}><p>Webhook URL: <code>{s.webhook_url}</code></p><p>Callback URL: <code>{s.callback_url}</code></p></div>}
      </Panel>
      <Panel t={t} title="Activity log">
        <Results t={t} state={audit} empty="No activity yet">
          {(rows) => (
            <Table t={t} head={['When', 'Who', 'What', 'Item', 'Details']}>
              {rows.map((a) => (
                <tr key={a.audit_id} className={`border-b last:border-b-0 ${t.borderColor}`}>
                  <td className="px-3 py-2 whitespace-nowrap">{when(a.at)}</td><td className="px-3 py-2">{a.actor_name}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{a.action.replace(/_/g, ' ')}</td><td className="px-3 py-2">{a.target || '—'}</td>
                  <td className={`px-3 py-2 text-xs ${t.textSecondary}`}>{Object.entries(a.details || {}).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(', ') || '—'}</td>
                </tr>
              ))}
            </Table>
          )}
        </Results>
        <Pager t={t} data={audit.data && { ...audit.data, page, page_size: 50 }} onPage={setPage} />
      </Panel>
    </>
  );
}

export default function SettingsTab({ t, headers, status, onChanged }) {
  if (status.is_admin) return <div className="space-y-4"><AdminSettings t={t} headers={headers} onChanged={onChanged} /></div>;
  return (
    <Panel t={t} title="Settings" subtitle="Your own switches are on each account under GitHub Accounts: sync, and auto task completion.">
      <ul className={`list-disc pl-5 text-sm space-y-1 ${t.textSecondary}`}>
        <li>Only successful production deployments create tasks. Failed, cancelled and staging ones don't.</li>
        <li>Work goes to the person who wrote the commit, not the person who deployed it.</li>
        <li>Start and end times are an estimate: your clocked-in time up to the last deployment, without breaks and other tracked tasks, shared equally. They don't count as worked hours in HR.</li>
        <li>Send your tasks to Operations for approval from My Tasks. Their times are fixed from then on.</li>
        <li>Git Info as a whole is switched on or off by an admin or Operations.</li>
      </ul>
    </Panel>
  );
}
