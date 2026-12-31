import React from 'react';
import { ExternalLink, GitCommit, Github, Rocket } from 'lucide-react';

const when = (s) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
const clock = (s) => new Date(s).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

// Where an imported task came from. Read-only: it records work that is already live.
export default function GitTaskPanel({ task, textPrimary, textSecondary, bgSecondary }) {
  const git = task.git || {};
  const shas = git.commit_shas || [];
  const link = 'text-[#3b82f6] hover:text-[#2563eb] inline-flex items-center gap-1';
  return (
    <div className={`p-4 rounded-lg ${bgSecondary} space-y-3`} data-testid="git-task-panel">
      <p className={`text-sm font-medium ${textPrimary} flex items-center gap-2`}><Github className="h-4 w-4" /> Completed through a production deployment</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
        {[['Deployed', when(task.completed_at)], ['Project', task.project_name || '-'], ['Repository', git.repository], ['GitHub account', `@${git.account_login}`],
          ...(task.time_tracking?.sessions?.length ? [['Time (estimated)', task.time_tracking.sessions.map((s) => `${clock(s.start)} – ${clock(s.end)}`).join(', ')]] : [])].map(([k, v]) => (
          <div key={k} className="min-w-0"><p className={`text-xs ${textSecondary}`}>{k}</p><p className={`${textPrimary} break-words`}>{v}</p></div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {git.deployment_url && <a href={git.deployment_url} target="_blank" rel="noopener noreferrer" className={link}><Rocket className="h-3.5 w-3.5" /> Deployment <ExternalLink className="h-3 w-3" /></a>}
        {shas.map((sha) => (
          <a key={sha} href={`https://github.com/${git.repository}/commit/${sha}`} target="_blank" rel="noopener noreferrer" className={link}><GitCommit className="h-3.5 w-3.5" /> {sha.slice(0, 7)}</a>
        ))}
      </div>
    </div>
  );
}
