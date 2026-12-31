import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import useAutoRefresh from './useAutoRefresh';

const API = process.env.REACT_APP_BACKEND_URL;
const OFF = { enabled: false, items: [], accounts: [], repositories: [] };

/**
 * Completed tasks imported from GitHub (Git Info) for a date range. Loaded on
 * their own, so nothing here can delay or break the normal task list: when Git
 * Info is off or unreachable this is simply empty.
 */
export default function useGitTasks({ from, to, headers }) {
  const [state, setState] = useState(OFF);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      let first = null;
      const items = [];
      for (let page = 1; ; page += 1) {
        const { data } = await axios.get(`${API}/api/git-info/my-tasks`, { headers, params: { date_from: from, date_to: to, page } });
        if (request !== latest.current) return; // the dates changed meanwhile
        if (!first) first = data;
        items.push(...(data.items || []));
        if (!data.has_more) break;
      }
      setState(first.enabled ? { enabled: true, items, accounts: first.accounts || [], repositories: first.repositories || [] } : OFF);
    } catch {
      if (request === latest.current) setState((s) => ({ ...s, items: [] }));
    }
  }, [from, to, headers]);

  useEffect(() => { load(); }, [load]);
  useAutoRefresh(load, { interval: 120000, enabled: state.enabled });
  return { ...state, reload: load };
}
