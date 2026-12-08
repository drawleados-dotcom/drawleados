import React, { useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { toast } from 'sonner';
import { Copy, ExternalLink, FileText, Pencil, Search, Users, Link2, CalendarDays, UserRound } from 'lucide-react';
import { applyUrl } from './ApplicationFormBuilder';

// Full details of one Opening Position (Recruitment > Opening Positions):
// the posting, its public application link, and everyone who applied.

const fmt = (v, withTime = true) => {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', withTime
    ? { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: '2-digit', month: 'short', year: 'numeric' });
};

// Candidates added from the form carry opening_id; ones HR added by hand are
// matched by the position title they were tagged with.
export const applicantsFor = (opening, candidates) => candidates.filter(
  (c) => c.opening_id === opening.opening_id || (!c.opening_id && c.position_applied === opening.title),
);

export default function OpeningDetailsDialog({
  opening, candidates, stages, teamMembers, onClose, onOpenCandidate, onEditForm, onEditOpening, onDownload,
  bgCard, bgSecondary, textPrimary, textSecondary, borderColor,
}) {
  const [search, setSearch] = useState('');
  const applicants = useMemo(
    () => applicantsFor(opening, candidates).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))),
    [opening, candidates],
  );
  const viaForm = applicants.filter((c) => c.source === 'Application form');
  const stageById = (id) => stages.find((s) => s.stage_id === id);
  const byStage = stages
    .map((s) => ({ ...s, count: applicants.filter((c) => c.stage_id === s.stage_id).length }))
    .filter((s) => s.count > 0);
  const createdBy = teamMembers.find((u) => u.user_id === opening.created_by)?.name;
  const linkCreated = opening.apply_token_created_at;
  const formSaved = opening.application_form?.updated_at;
  const lastApplied = viaForm[0]?.applied_at || viaForm[0]?.created_at;

  const q = search.trim().toLowerCase();
  const shown = q
    ? applicants.filter((c) => [c.name, c.email, c.phone].some((v) => (v || '').toLowerCase().includes(q)))
    : applicants;

  const copyLink = async () => {
    try { await navigator.clipboard.writeText(applyUrl(opening.apply_token)); toast.success('Application link copied'); } catch (e) { toast.error('Copy failed'); }
  };

  const Stat = ({ label, value, hint }) => (
    <div className={`rounded-lg border ${borderColor} p-3`}>
      <p className={`text-[11px] uppercase tracking-wide ${textSecondary}`}>{label}</p>
      <p className={`text-2xl font-semibold mt-0.5 ${textPrimary}`}>{value}</p>
      {hint && <p className={`text-[11px] mt-0.5 ${textSecondary}`}>{hint}</p>}
    </div>
  );
  const Row = ({ icon: Icon, label, children }) => (
    <div className="flex items-start gap-2 text-sm">
      <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${textSecondary}`} />
      <span className={`w-36 shrink-0 ${textSecondary}`}>{label}</span>
      <span className={`${textPrimary} min-w-0 break-words`}>{children}</span>
    </div>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${bgCard} ${textPrimary} max-w-4xl max-h-[90vh] overflow-y-auto`} data-testid="opening-details">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 flex-wrap pr-6">
            {opening.title}
            <span className={`text-xs font-normal px-2 py-0.5 rounded border ${opening.status === 'Open' ? 'border-[#22c55e] text-[#22c55e]' : opening.status === 'On Hold' ? 'border-[#f59e0b] text-[#f59e0b]' : 'border-[#71717a] text-[#71717a]'}`}>{opening.status}</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          {/* Numbers */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Stat label="Total applicants" value={applicants.length} />
            <Stat label="Applied via link" value={viaForm.length} hint={lastApplied ? `Last: ${fmt(lastApplied)}` : 'No applications yet'} />
            <Stat label="Added by HR" value={applicants.length - viaForm.length} />
            <Stat label="Positions" value={opening.openings_count ?? 1} hint={opening.department || 'No department'} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Posting */}
            <div className={`rounded-lg border ${borderColor} p-4 space-y-2.5`}>
              <div className="flex items-center justify-between">
                <p className="font-semibold">Position details</p>
                <Button size="sm" variant="ghost" onClick={onEditOpening}><Pencil className="h-3.5 w-3.5 mr-1" /> Edit</Button>
              </div>
              <Row icon={Users} label="Department">{opening.department || '—'}</Row>
              <Row icon={CalendarDays} label="Created on">{fmt(opening.created_at)}</Row>
              <Row icon={UserRound} label="Created by">{createdBy || '—'}</Row>
              <Row icon={CalendarDays} label="Last updated">{fmt(opening.updated_at)}</Row>
              {opening.description && (
                <p className={`text-sm whitespace-pre-line rounded-md ${bgSecondary} p-3`}>{opening.description}</p>
              )}
            </div>

            {/* Application link */}
            <div className={`rounded-lg border ${borderColor} p-4 space-y-2.5`}>
              <div className="flex items-center justify-between">
                <p className="font-semibold">Application link</p>
                <Button size="sm" variant="ghost" onClick={onEditForm}><FileText className="h-3.5 w-3.5 mr-1" /> {opening.application_form?.fields?.length ? 'Edit form' : 'Create form'}</Button>
              </div>
              {opening.apply_token ? (
                <>
                  <div className={`flex items-center gap-2 rounded px-3 py-2 font-mono text-xs ${bgSecondary}`}>
                    <span className="break-all flex-1">{applyUrl(opening.apply_token)}</span>
                    <button type="button" onClick={copyLink} title="Copy link"><Copy className="h-3.5 w-3.5" /></button>
                    <a href={applyUrl(opening.apply_token)} target="_blank" rel="noopener noreferrer" title="Open form"><ExternalLink className="h-3.5 w-3.5" /></a>
                  </div>
                  <Row icon={Link2} label="Link created">{linkCreated ? fmt(linkCreated) : 'Before link dates were recorded'}</Row>
                  <Row icon={FileText} label="Form last saved">{formSaved ? fmt(formSaved) : 'Never — using the standard form'}</Row>
                  <Row icon={Users} label="Accepting">{opening.status === 'Open' ? 'Yes' : `No — status is ${opening.status}`}</Row>
                </>
              ) : (
                <p className={`text-sm ${textSecondary}`}>No application link yet. Click <b>Create form</b> or <b>Copy link</b> on the position to create one.</p>
              )}
            </div>
          </div>

          {/* By stage */}
          {byStage.length > 0 && (
            <div>
              <p className="font-semibold mb-2">Applicants by stage</p>
              <div className="flex flex-wrap gap-2">
                {byStage.map((s) => (
                  <span key={s.stage_id} className="px-2.5 py-1 rounded-full text-xs font-medium border" style={{ borderColor: s.color, color: s.color }}>
                    {s.name} · {s.count}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Applicants */}
          <div>
            <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
              <p className="font-semibold">Applicants ({applicants.length})</p>
              {applicants.length > 5 && (
                <div className="relative">
                  <Search className={`absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 ${textSecondary}`} />
                  <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, mobile" className={`pl-8 h-8 w-60 text-sm ${bgSecondary} border ${borderColor}`} />
                </div>
              )}
            </div>
            <div className={`rounded-lg border ${borderColor} overflow-x-auto`}>
              <table className="w-full text-sm">
                <thead className={bgSecondary}>
                  <tr>
                    {['Name', 'Contact', 'Applied on', 'Source', 'Stage', 'Resume'].map((h) => (
                      <th key={h} className={`text-left px-3 py-2 text-[11px] font-medium uppercase ${textSecondary} whitespace-nowrap`}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((c) => {
                    const stage = stageById(c.stage_id);
                    return (
                      <tr key={c.candidate_id} onClick={() => onOpenCandidate(c)} className={`border-t ${borderColor} cursor-pointer hover:bg-[#6366f1]/5`} data-testid={`opening-applicant-${c.candidate_id}`}>
                        <td className={`px-3 py-2 font-medium ${textPrimary}`}>{c.name}</td>
                        <td className={`px-3 py-2 text-xs ${textSecondary}`}>
                          <div>{c.phone || '—'}</div>
                          <div className="break-all">{c.email || ''}</div>
                        </td>
                        <td className={`px-3 py-2 text-xs whitespace-nowrap ${textSecondary}`}>{fmt(c.applied_at || c.created_at)}</td>
                        <td className={`px-3 py-2 text-xs ${textSecondary}`}>{c.source === 'Application form' ? 'Application link' : (c.source || 'Added by HR')}</td>
                        <td className="px-3 py-2">
                          {stage ? <span className="px-2 py-0.5 rounded text-[10px] font-medium border whitespace-nowrap" style={{ borderColor: stage.color, color: stage.color }}>{stage.name}</span> : <span className={textSecondary}>—</span>}
                        </td>
                        <td className="px-3 py-2" onClick={(e) => e.stopPropagation()}>
                          {c.resume_file_id ? (
                            <button type="button" onClick={() => onDownload(c.resume_file_id, c.resume_file_name)} className="text-[#6366f1] hover:underline text-xs inline-flex items-center gap-1"><FileText className="h-3.5 w-3.5" /> Download</button>
                          ) : c.resume_link ? (
                            <a href={c.resume_link} target="_blank" rel="noopener noreferrer" className="text-[#6366f1] hover:underline text-xs inline-flex items-center gap-1"><ExternalLink className="h-3.5 w-3.5" /> Open</a>
                          ) : <span className={`text-xs ${textSecondary}`}>—</span>}
                        </td>
                      </tr>
                    );
                  })}
                  {shown.length === 0 && (
                    <tr><td colSpan={6} className={`px-3 py-8 text-center text-xs ${textSecondary}`}>
                      {q ? 'No applicants match your search.' : 'No one has applied yet — share the application link to start receiving applications.'}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {applicants.length > 0 && <p className={`text-[11px] mt-1.5 ${textSecondary}`}>Click an applicant to open their full record.</p>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
