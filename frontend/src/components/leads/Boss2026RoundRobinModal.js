import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '../ui/dialog';

const API = process.env.REACT_APP_BACKEND_URL;

// Sales > Pre-sales > "Round robin" (admins): which lead owners new Boss2026
// leads are given to, in turn, and a one-off "assign the unassigned ones".
const Boss2026RoundRobinModal = ({ open, onClose, teamMembers, headers, onAssigned, isDark }) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [ownerIds, setOwnerIds] = useState([]);
  const [saved, setSaved] = useState({ enabled: false, owner_ids: [] });
  const [unassigned, setUnassigned] = useState(0);

  const apply = (data) => {
    setEnabled(data.enabled);
    setOwnerIds(data.owner_ids);
    setSaved({ enabled: data.enabled, owner_ids: data.owner_ids });
    setUnassigned(data.unassigned);
  };

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    axios.get(`${API}/api/leads-v2/boss2026/round-robin`, { headers })
      .then((res) => apply(res.data))
      .catch(() => toast.error('Could not load round robin settings'))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (id) => setOwnerIds((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  const dirty = enabled !== saved.enabled || ownerIds.join() !== saved.owner_ids.join();

  const save = async () => {
    setSaving(true);
    try {
      const res = await axios.put(`${API}/api/leads-v2/boss2026/round-robin`, { enabled, owner_ids: ownerIds }, { headers });
      apply(res.data);
      toast.success(enabled ? 'Round robin is on' : 'Round robin is off');
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const assignUnassigned = async () => {
    if (!window.confirm(`Give the ${unassigned} Boss2026 leads without an owner to the ${saved.owner_ids.length} chosen owners in turn?`)) return;
    setAssigning(true);
    try {
      const res = await axios.post(`${API}/api/leads-v2/boss2026/round-robin/assign-unassigned`, {}, { headers });
      toast.success(`${res.data.assigned} leads assigned`);
      setUnassigned(0);
      onAssigned?.();
    } catch (e) {
      toast.error(e.response?.data?.detail || 'Could not assign');
    } finally {
      setAssigning(false);
    }
  };

  const muted = isDark ? 'text-[#a1a1aa]' : 'text-gray-500';
  const rowBg = isDark ? 'bg-[#27272a]' : 'bg-gray-50';
  const turn = (id) => ownerIds.indexOf(id) + 1;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md" data-testid="boss2026-round-robin-modal">
        <DialogHeader>
          <DialogTitle>Boss2026 round robin</DialogTitle>
        </DialogHeader>
        {loading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : (
          <div className="space-y-4">
            <p className={`text-sm ${muted}`}>
              Each new Boss2026 lead gets the next owner in turn. The order is the order you tick them in.
            </p>
            <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} data-testid="rr-enabled" />
              Assign new Boss2026 leads automatically
            </label>
            <div className="max-h-64 overflow-y-auto space-y-1">
              {teamMembers.map((m) => (
                <label key={m.user_id} className={`flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer ${rowBg}`}>
                  <input type="checkbox" checked={ownerIds.includes(m.user_id)} onChange={() => toggle(m.user_id)} />
                  <span className="text-sm flex-1">{m.name}</span>
                  {turn(m.user_id) > 0 && <span className={`text-xs ${muted}`}>#{turn(m.user_id)}</span>}
                </label>
              ))}
            </div>
            {unassigned > 0 && saved.owner_ids.length > 0 && (
              <div className={`rounded-md p-3 text-sm ${rowBg} flex items-center justify-between gap-3`}>
                <span>{unassigned} Boss2026 leads have no owner.</span>
                <Button size="sm" variant="outline" onClick={assignUnassigned} disabled={assigning || dirty} data-testid="rr-assign-unassigned">
                  {assigning ? 'Assigning…' : 'Assign them now'}
                </Button>
              </div>
            )}
            {unassigned > 0 && dirty && saved.owner_ids.length > 0 && (
              <p className={`text-xs ${muted}`}>Save first to assign them to the owners you've ticked.</p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={save} disabled={saving || loading || !dirty} data-testid="rr-save">
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default Boss2026RoundRobinModal;
