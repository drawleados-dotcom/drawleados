import React, { useEffect, useState } from 'react';
import api from '../../utils/api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import { toast } from 'sonner';
import { Globe, CheckCircle2, AlertCircle, ExternalLink } from 'lucide-react';

const SCOPES = [
  ['insights:read', 'Read'],
  ['insights:write', 'Upload and edit'],
  ['insights:publish', 'Publish'],
];

/**
 * WebsiteInsightsCard — connects the OS to drawlead.com/insights (super_admin only).
 * The backend checks the key with the website and stores it; no .env editing.
 */
export default function WebsiteInsightsCard({ bgCard, bgSecondary, bgInput, textPrimary, textSecondary, borderColor }) {
  const [status, setStatus] = useState(null);
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (request, done) => {
    setBusy(true);
    setError('');
    try {
      const { data } = await request();
      setStatus(data);
      if (done) {
        setKey('');
        setReplacing(false);
        toast.success(done);
      }
    } catch (e) {
      const detail = e?.response?.data?.detail;
      setError(typeof detail === 'string' ? detail : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    run(() => api.get('/website-insights/connection'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = (e) => {
    e.preventDefault();
    run(() => api.put('/website-insights/connection', { api_key: key.trim() }), 'Website Insights connected');
  };

  const disconnect = () => {
    if (!window.confirm('Disconnect Website Insights? The OS forgets this key.')) return;
    run(() => api.delete('/website-insights/connection'), 'Key removed from the OS');
  };

  const connected = status?.connected;
  const showForm = status && (!connected || replacing);

  return (
    <div className={`${bgCard} border ${borderColor} rounded-2xl p-6 space-y-5`} data-testid="integrations-insights-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-600 flex items-center justify-center shadow-md shrink-0">
            <Globe className="h-5 w-5 text-white" />
          </div>
          <div>
            <h3 className={`text-lg font-semibold ${textPrimary}`}>Website Insights</h3>
            <p className={`text-sm ${textSecondary} mt-0.5`}>
              Lets the OS work with the articles and demo pages on drawlead.com/insights.
            </p>
          </div>
        </div>
        {status && (connected ? (
          <Badge className="bg-emerald-500/15 text-emerald-500 border-emerald-500/30 shrink-0">
            <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Connected
          </Badge>
        ) : (
          <Badge className="bg-rose-500/15 text-rose-500 border-rose-500/30 shrink-0">
            <AlertCircle className="h-3.5 w-3.5 mr-1" /> Not connected
          </Badge>
        ))}
      </div>

      {connected && (
        <div className={`${bgSecondary} border ${borderColor} rounded-xl p-4 space-y-3`}>
          <p className={`text-sm ${textPrimary}`}>
            <span className="font-medium">{status.key_name || 'API key'}</span>{' '}
            <code className={`text-xs font-mono ${textSecondary}`}>{status.key_hint}</code>
          </p>
          {status.scopes.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {SCOPES.map(([scope, label]) => {
                const has = status.scopes.includes(scope);
                return (
                  <Badge key={scope} className={has ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30' : 'bg-amber-500/15 text-amber-500 border-amber-500/30'}>
                    {has ? label : `${label}: not allowed`}
                  </Badge>
                );
              })}
            </div>
          )}
          {status.source === 'env' && (
            <p className={`text-xs ${textSecondary}`}>This key comes from the server settings. A key saved here is used instead.</p>
          )}
        </div>
      )}

      {showForm && (
        <form onSubmit={connect} className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="insights-api-key" className={textPrimary}>API key</Label>
            <a href="https://drawlead.com/admin/api-keys.php" target="_blank" rel="noopener noreferrer" className="text-xs text-[#6366f1] hover:underline inline-flex items-center gap-1">
              Create a key on the website <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              id="insights-api-key"
              data-testid="insights-api-key-input"
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="dl_live_…"
              disabled={busy}
              className={`${bgInput || bgCard} ${borderColor} ${textPrimary} font-mono text-sm`}
            />
            <Button type="submit" disabled={busy || !key.trim()} className="bg-[#6366f1] hover:bg-[#4f46e5] text-white" data-testid="insights-connect-btn">
              {busy ? 'Checking…' : 'Connect'}
            </Button>
          </div>
          <p className={`text-xs ${textSecondary}`}>The key is checked with the website, then saved on the server. It is not shown again.</p>
        </form>
      )}

      {error && <p className="text-sm text-rose-500" role="alert" data-testid="insights-error">{error}</p>}

      {connected && (
        <div className={`flex flex-wrap justify-end gap-2 pt-4 border-t ${borderColor}`}>
          {status.source === 'app' && (
            <Button type="button" variant="outline" size="sm" onClick={disconnect} disabled={busy} data-testid="insights-disconnect-btn">Disconnect</Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => { setReplacing(!replacing); setKey(''); setError(''); }} disabled={busy} data-testid="insights-replace-btn">
            {replacing ? 'Cancel' : 'Change key'}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => run(() => api.post('/website-insights/connection/test'), 'The connection works')} disabled={busy} data-testid="insights-test-btn">Test connection</Button>
        </div>
      )}
    </div>
  );
}
