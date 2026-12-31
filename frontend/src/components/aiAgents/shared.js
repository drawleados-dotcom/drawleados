import React, { useCallback, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import api from '../../utils/api';
import { useTheme } from '../../contexts/ThemeContext';

// Shared by the My AI Agents tabs and by Operations, Projects, Social Media Agent.

// A social media project is open when the address names one. The server then shows only that project's accounts.
const PROJECT = 'social_project';
api.interceptors.request.use((config) => {
  const project = new URLSearchParams(window.location.search).get(PROJECT);
  if (project && /^\/(ai-agents|oauth)\//.test(config.url || '')) config.headers['X-Social-Project'] = project;
  return config;
});
// Like useSearchParams, but the open project stays in the address.
export const useAgentParams = () => {
  const [params, setAll] = useSearchParams();
  const setParams = useCallback((next, options) => setAll((now) => ({
    ...(now.get(PROJECT) && { social_agent: '1', [PROJECT]: now.get(PROJECT) }), ...next }), options), [setAll]);
  return [params, setParams];
};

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
// The Instagram or LinkedIn account being looked at. A link can name one (?account=); the choice is remembered.
export const useAccount = (channel, data) => {
  const CHOSEN = `${channel}_account`;
  const [params] = useSearchParams();
  const asked = params.get('account');
  const accounts = data?.[`${channel}_accounts`] || [];
  const find = (id) => id && accounts.find((a) => a.ig_id === id);
  const found = find(asked);
  useEffect(() => { if (found) localStorage.setItem(CHOSEN, found.ig_id); }, [found, CHOSEN]);
  return found || find(localStorage.getItem(CHOSEN)) || accounts[0] || null;
};
// How an account is written: @name on Instagram, the person's name on LinkedIn.
export const accountName = (channel, name) => (channel === 'instagram' ? `@${name}` : name);
export const SIGN_IN_ERRORS = {
  denied: 'The sign-in was cancelled',
  invalid_state: 'The sign-in link expired. Please try again.',
  no_account: 'No Instagram account was shared. Press Connect again and choose your Instagram account.',
  no_channel: 'This Google account has no YouTube channel. Press Connect again and choose the channel.',
  no_permission: 'YouTube was not allowed. Press Connect again and tick the YouTube permission.',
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

// A file can be larger than one request may be, so it goes up in pieces.
export const uploadVideo = async (file, onProgress, kind = 'video') => {
  const { data: m } = await api.post('/ai-agents/media', { name: file.name, size: file.size, kind });
  const count = Math.ceil(file.size / m.chunk);
  for (let n = 0; n < count; n += 1) {
    const send = () => api.put(`/ai-agents/media/${m.media_id}/${n}`, file.slice(n * m.chunk, (n + 1) * m.chunk), { headers: { 'Content-Type': 'application/octet-stream' } });
    try {
      await send();
    } catch (e) {
      if (e.response && e.response.status < 500) throw e;
      await send(); // the same piece again does no harm
    }
    onProgress(Math.round((100 * (n + 1)) / count));
  }
  const { data: video } = await api.post(`/ai-agents/media/${m.media_id}/finish`);
  return { ...video, media_id: m.media_id };
};
