import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, ChevronLeft, ChevronRight, Inbox, Loader2 } from 'lucide-react';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card, CardContent } from '../ui/card';

export const GIT_API = `${process.env.REACT_APP_BACKEND_URL}/api/git-info`;

export const errorText = (err, fallback = 'Something went wrong') => {
  const d = err?.response?.data?.detail;
  if (typeof d === 'string') return d;
  return Array.isArray(d) && d[0]?.msg ? d[0].msg.replace(/^Value error, /, '') : fallback;
};

export const when = (s) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

export const themeOf = (isDark) => ({
  isDark,
  bgCard: isDark ? 'bg-[#18181b]' : 'bg-white',
  bgSecondary: isDark ? 'bg-[#27272a]' : 'bg-gray-100',
  textPrimary: isDark ? 'text-[#fafafa]' : 'text-gray-900',
  textSecondary: isDark ? 'text-[#a1a1aa]' : 'text-gray-600',
  borderColor: isDark ? 'border-[#27272a]' : 'border-gray-200',
});

export const PRIMARY = 'bg-[#6366f1] hover:bg-[#4f46e5] text-white';

/** GET a Git Info endpoint. Keeps showing the last data while it refreshes. */
export function useGitData(path, headers, params) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const key = JSON.stringify(params || {});
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const { data } = await axios.get(`${GIT_API}${path}`, { headers, params: JSON.parse(key) });
      if (request === latest.current) setState({ data, loading: false, error: null });
    } catch (err) {
      if (request === latest.current) setState((s) => ({ ...s, loading: false, error: errorText(err, 'Could not load this') }));
    }
  }, [path, headers, key]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

const TONES = {
  green: 'bg-[#10b981]/20 text-[#10b981]', red: 'bg-[#ef4444]/20 text-[#ef4444]', amber: 'bg-[#f59e0b]/20 text-[#f59e0b]',
  blue: 'bg-[#3b82f6]/20 text-[#3b82f6]', gray: 'bg-[#71717a]/20 text-[#71717a]', indigo: 'bg-[#6366f1]/20 text-[#6366f1]',
};
const STATUS = {
  success: ['Successful', 'green'], completed: ['Completed', 'green'], connected: ['Connected', 'green'],
  failed: ['Failed', 'red'], reauth_required: ['Reconnect needed', 'red'],
  cancelled: ['Cancelled', 'gray'], disconnected: ['Disconnected', 'gray'],
  unverified: ['Unverified', 'amber'], queued: ['Waiting', 'amber'],
  in_progress: ['In progress', 'blue'], running: ['Running', 'blue'],
};
export const Pill = ({ tone = 'gray', children, ...rest }) => <Badge className={`${TONES[tone]} whitespace-nowrap`} {...rest}>{children}</Badge>;
export const StatusPill = ({ status }) => {
  const [label, tone] = STATUS[status] || [status, 'gray'];
  return <Pill tone={tone}>{label}</Pill>;
};

/** Loading, error and empty states around a list. */
export function Results({ t, state, empty, hint, action, children }) {
  const rows = Array.isArray(state.data) ? state.data : state.data?.items;
  if (state.loading && !state.data) {
    return <p className={`py-12 text-center text-sm ${t.textSecondary}`}><Loader2 className="inline h-5 w-5 animate-spin mr-2" />Loading…</p>;
  }
  if (state.error && !state.data) {
    return (
      <div className="py-12 text-center space-y-3" role="alert">
        <AlertTriangle className="h-8 w-8 mx-auto text-[#ef4444]" />
        <p className={`text-sm ${t.textPrimary}`}>{state.error}</p>
        <Button size="sm" variant="outline" className={`${t.borderColor} ${t.textPrimary}`} onClick={state.reload}>Try again</Button>
      </div>
    );
  }
  if (!rows?.length) {
    return (
      <div className="py-12 text-center">
        <Inbox className={`h-10 w-10 mx-auto mb-3 ${t.textSecondary}`} />
        <p className={`font-medium ${t.textPrimary}`}>{empty}</p>
        {hint && <p className={`text-sm mt-1 ${t.textSecondary}`}>{hint}</p>}
        {action && <div className="mt-4">{action}</div>}
      </div>
    );
  }
  return children(rows);
}

export const Panel = ({ t, title, subtitle, actions, children, ...rest }) => (
  <Card className={`${t.bgCard} border ${t.borderColor}`} {...rest}>
    <CardContent className="p-4 space-y-4">
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h2 className={`text-lg font-semibold ${t.textPrimary}`}>{title}</h2>}
            {subtitle && <p className={`text-sm ${t.textSecondary}`}>{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </CardContent>
  </Card>
);

export const Table = ({ t, head, children }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm">
      <thead>
        <tr className={`text-left text-xs uppercase border-b ${t.borderColor} ${t.textSecondary}`}>
          {head.map((h, i) => <th key={h || i} className="px-3 py-2 font-medium whitespace-nowrap">{h}</th>)}
        </tr>
      </thead>
      <tbody className={t.textPrimary}>{children}</tbody>
    </table>
  </div>
);

export function Pager({ t, data, onPage }) {
  const pages = Math.ceil((data?.total || 0) / (data?.page_size || 25));
  if (pages <= 1) return null;
  const cls = `${t.borderColor} ${t.textPrimary}`;
  return (
    <div className={`flex items-center justify-end gap-2 text-sm ${t.textSecondary}`}>
      <span>Page {data.page} of {pages} · {data.total} total</span>
      <Button size="sm" variant="outline" className={cls} disabled={data.page <= 1} onClick={() => onPage(data.page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
      <Button size="sm" variant="outline" className={cls} disabled={data.page >= pages} onClick={() => onPage(data.page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
    </div>
  );
}

export const NativeSelect = ({ t, className = '', children, ...props }) => (
  <select className={`h-9 px-3 rounded-md border text-sm ${t.bgSecondary} ${t.borderColor} ${t.textPrimary} ${className}`} {...props}>{children}</select>
);
