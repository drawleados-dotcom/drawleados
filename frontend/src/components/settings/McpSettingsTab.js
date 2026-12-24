import React, { useEffect, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { toast } from 'sonner';
import {
  Plug,
  Copy,
  RefreshCw,
  Power,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  ShieldCheck,
} from 'lucide-react';

/**
 * McpSettingsTab — generate/manage the MCP connection token so Claude Desktop
 * (or any MCP client) can connect to Drawlead OS and read + update the CRM using
 * the admin's own Claude subscription (no per-token API billing).
 *
 * Backend: GET/POST /api/mcp/admin/token, POST /api/mcp/admin/disable.
 */
export default function McpSettingsTab({
  bgCard,
  bgSecondary,
  bgInput,
  textPrimary,
  textSecondary,
  borderColor,
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [state, setState] = useState({
    enabled: false,
    has_token: false,
    token: null,
    url: 'https://os.drawlead.com/api/mcp',
  });

  const load = async () => {
    try {
      setLoading(true);
      const { data } = await api.get('/mcp/admin/token');
      setState(data);
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to load MCP settings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const generate = async () => {
    const warn = state.has_token
      ? 'Regenerate the token? The old token stops working immediately — any connected Claude Desktop must be updated.'
      : 'Generate an MCP connection token? Anyone with this token can read and update your CRM.';
    if (!window.confirm(warn)) return;
    try {
      setBusy(true);
      const { data } = await api.post('/mcp/admin/token');
      setState((s) => ({ ...s, ...data, has_token: true }));
      setShowToken(true);
      toast.success('MCP token generated');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to generate token');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    if (!window.confirm('Disable the MCP server? All connections will be refused until you generate a token again.')) return;
    try {
      setBusy(true);
      await api.post('/mcp/admin/disable');
      setState((s) => ({ ...s, enabled: false }));
      toast.success('MCP server disabled');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Failed to disable');
    } finally {
      setBusy(false);
    }
  };

  const copy = (text, what) => {
    navigator.clipboard?.writeText(text);
    toast.success(`${what} copied`);
  };

  const maskedToken = (t) =>
    t ? `${t.slice(0, 10)}${'•'.repeat(18)}${t.slice(-4)}` : '';

  if (loading) {
    return <p className={textSecondary}>Loading MCP settings…</p>;
  }

  const header = `flex items-center justify-between rounded-xl border ${borderColor} ${bgCard} p-4`;

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Intro */}
      <div className={`rounded-xl border ${borderColor} ${bgCard} p-5`}>
        <div className="flex items-center gap-3 mb-2">
          <div className="h-10 w-10 rounded-xl flex items-center justify-center bg-[#6366f1]/15">
            <Plug className="h-5 w-5 text-[#6366f1]" />
          </div>
          <div>
            <h3 className={`font-semibold ${textPrimary}`}>MCP — Connect to Claude Desktop</h3>
            <p className={`text-sm ${textSecondary}`}>
              Chat in your own Claude Desktop and let it read &amp; update Drawlead OS. Uses your
              Claude subscription — no extra API billing.
            </p>
          </div>
        </div>
      </div>

      {/* Status */}
      <div className={header}>
        <div className="flex items-center gap-2">
          {state.enabled ? (
            <>
              <CheckCircle2 className="h-5 w-5 text-[#10b981]" />
              <span className={textPrimary}>MCP server is <b>enabled</b></span>
            </>
          ) : (
            <>
              <AlertCircle className="h-5 w-5 text-[#f59e0b]" />
              <span className={textPrimary}>MCP server is <b>off</b> — generate a token to enable it</span>
            </>
          )}
        </div>
        <Badge
          style={{
            background: state.enabled ? '#10b98120' : '#71717a20',
            color: state.enabled ? '#10b981' : '#a1a1aa',
          }}
        >
          {state.enabled ? 'Active' : 'Inactive'}
        </Badge>
      </div>

      {/* Connection details */}
      <div className={`rounded-xl border ${borderColor} ${bgCard} p-5 space-y-4`}>
        <div>
          <label className={`text-xs font-medium ${textSecondary}`}>Connection URL</label>
          <div className="flex items-center gap-2 mt-1">
            <code className={`flex-1 px-3 py-2 rounded-lg text-sm ${bgInput} ${textPrimary} border ${borderColor} break-all`}>
              {state.url}
            </code>
            <Button size="icon" variant="outline" onClick={() => copy(state.url, 'URL')} title="Copy URL">
              <Copy className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div>
          <label className={`text-xs font-medium ${textSecondary}`}>Connection token (Bearer)</label>
          {state.has_token ? (
            <div className="flex items-center gap-2 mt-1">
              <code className={`flex-1 px-3 py-2 rounded-lg text-sm ${bgInput} ${textPrimary} border ${borderColor} break-all`}>
                {showToken ? state.token : maskedToken(state.token)}
              </code>
              <Button size="icon" variant="outline" onClick={() => setShowToken((v) => !v)} title={showToken ? 'Hide' : 'Show'}>
                {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </Button>
              <Button size="icon" variant="outline" onClick={() => copy(state.token, 'Token')} title="Copy token">
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <p className={`text-sm ${textSecondary} mt-1`}>No token yet. Generate one below.</p>
          )}
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button onClick={generate} disabled={busy} className="bg-[#6366f1] hover:bg-[#5558dd] text-white">
            <RefreshCw className={`h-4 w-4 mr-2 ${busy ? 'animate-spin' : ''}`} />
            {state.has_token ? 'Regenerate token' : 'Generate token'}
          </Button>
          {state.enabled && (
            <Button onClick={disable} disabled={busy} variant="outline" className="text-[#ef4444] border-[#ef4444]/40">
              <Power className="h-4 w-4 mr-2" />
              Disable MCP
            </Button>
          )}
        </div>
      </div>

      {/* Safety note */}
      <div className={`rounded-xl border ${borderColor} ${bgSecondary} p-4 flex gap-3`}>
        <ShieldCheck className="h-5 w-5 text-[#10b981] shrink-0 mt-0.5" />
        <p className={`text-sm ${textSecondary}`}>
          Reads are free. Updates (move a lead's stage, add a remark, create a lead) always ask Claude
          to <b>confirm before applying</b>, and every change is recorded under your name. Keep the token
          secret — treat it like a password.
        </p>
      </div>

      {/* How to connect */}
      <div className={`rounded-xl border ${borderColor} ${bgCard} p-5`}>
        <h4 className={`font-semibold ${textPrimary} mb-3`}>How to connect Claude Desktop</h4>
        <ol className={`text-sm ${textSecondary} space-y-2 list-decimal list-inside`}>
          <li>Generate a token above and copy it.</li>
          <li>Open <b>Claude Desktop → Settings → Connectors → Add custom connector</b>.</li>
          <li>Paste the <b>Connection URL</b> above.</li>
          <li>Set the header <code className={`px-1 ${bgInput} rounded`}>Authorization: Bearer &lt;token&gt;</code>.</li>
          <li>Save, then ask Claude e.g. <i>“What does my leads pipeline look like?”</i> or <i>“Move Rajesh to Appointment.”</i></li>
        </ol>
      </div>
    </div>
  );
}
