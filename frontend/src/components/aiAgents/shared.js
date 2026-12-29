import React, { useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useTheme } from '../../contexts/ThemeContext';

// Shared by the My AI Agents tabs.

export const errorText = (e, fallback) => {
  const d = e.response?.data?.detail;
  return typeof d === 'string' ? d : fallback;
};
export const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
export const useStyles = () => {
  const { isDark } = useTheme();
  return useMemo(() => ({
    card: isDark ? 'bg-[#18181b] border-[#3f3f46]' : 'bg-white border-gray-200',
    soft: isDark ? 'bg-[#27272a]' : 'bg-gray-100',
    border: isDark ? 'border-[#3f3f46]' : 'border-gray-200',
    text: isDark ? 'text-[#fafafa]' : 'text-gray-900',
    muted: isDark ? 'text-[#a1a1aa]' : 'text-gray-600',
    input: isDark ? 'bg-[#09090b] border-[#3f3f46] text-[#fafafa]' : 'bg-white border-gray-300 text-gray-900',
    outline: isDark ? 'bg-transparent border-[#3f3f46] text-[#fafafa] hover:bg-[#27272a] hover:text-[#fafafa]' : 'bg-white border-gray-300 text-gray-900 hover:bg-gray-100 hover:text-gray-900',
  }), [isDark]);
};
// The Instagram account being looked at. A link can name one (?account=); the choice is remembered.
const CHOSEN = 'instagram_account';
export const useInstagramAccount = (data) => {
  const [params] = useSearchParams();
  const asked = params.get('account');
  const accounts = data?.instagram_accounts || [];
  const find = (id) => id && accounts.find((a) => a.ig_id === id);
  const found = find(asked);
  useEffect(() => { if (found) localStorage.setItem(CHOSEN, found.ig_id); }, [found]);
  return found || find(localStorage.getItem(CHOSEN)) || accounts[0] || null;
};
export const PRIMARY = 'bg-[#6366f1] hover:bg-[#4f46e5] text-white';

export const Tag = ({ color, children }) => (
  <span className="inline-block text-[11px] font-medium px-2 py-0.5 rounded-full whitespace-nowrap text-white" style={{ backgroundColor: color }}>
    {children}
  </span>
);

export const Empty = ({ title, children }) => {
  const s = useStyles();
  return (
    <div className={`rounded-xl border border-dashed ${s.border} p-8 text-center`}>
      <p className={`text-sm font-medium ${s.text}`}>{title}</p>
      <p className={`text-sm mt-1 ${s.muted}`}>{children}</p>
    </div>
  );
};

export const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied. Paste it in LinkedIn.');
  } catch {
    toast.error('Could not copy. Select the text and copy it yourself.');
  }
};
