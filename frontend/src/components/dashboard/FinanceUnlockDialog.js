import React, { useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';

const API = process.env.REACT_APP_BACKEND_URL;

/**
 * Asks for the Super Admin's own login password and hands back the
 * short-lived token the server needs for manual finance edits.
 */
export default function FinanceUnlockDialog({ isDark, open, onClose, onUnlocked }) {
  const [password, setPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const muted = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';
  const text = isDark ? 'text-[#fafafa]' : 'text-gray-900';

  const close = () => { setPassword(''); onClose(); };

  const submit = async (e) => {
    e.preventDefault();
    setUnlocking(true);
    try {
      const res = await axios.post(`${API}/api/dashboard/finance/unlock`, { password }, {
        headers: { Authorization: `Bearer ${localStorage.getItem('session_token')}` },
      });
      close();
      onUnlocked(res.data.unlock_token);
      toast.success(`Unlocked for ${Math.round(res.data.expires_in / 60)} minutes`);
    } catch (err) {
      setPassword('');
      toast.error(err.response?.data?.detail || 'Could not unlock');
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className={`max-w-sm ${isDark ? 'bg-[#18181b] border-[#27272a]' : 'bg-white'}`}>
        <DialogHeader>
          <DialogTitle className={text}>Unlock manual edit</DialogTitle>
          <DialogDescription className={muted}>Enter your Drawlead OS login password.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Input
            type="password"
            autoFocus
            autoComplete="current-password"
            aria-label="Password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={`border ${isDark ? 'bg-[#27272a] border-[#27272a]' : 'bg-gray-100 border-gray-200'} ${text}`}
            data-testid="weekly-tracker-password"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={close}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!password || unlocking} data-testid="weekly-tracker-unlock-submit">
              {unlocking ? 'Checking…' : 'Unlock'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
