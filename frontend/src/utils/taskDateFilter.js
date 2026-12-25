// Date presets of the Operations task filters (Yesterday / This Week / This
// Month / This Year). Counted from the same UTC "today" the page's existing
// Today filter uses, so Yesterday is always the day before what Today shows.
const day = (d) => d.toISOString().slice(0, 10);

export function presetRange(preset) {
  const t = new Date();
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  const d = t.getUTCDate();
  const at = (yy, mm, dd) => day(new Date(Date.UTC(yy, mm, dd)));
  if (preset === 'yesterday') return { from: at(y, m, d - 1), to: at(y, m, d - 1) };
  if (preset === 'week') {
    const monday = d - ((t.getUTCDay() + 6) % 7);
    return { from: at(y, m, monday), to: at(y, m, monday + 6) };
  }
  if (preset === 'month') return { from: at(y, m, 1), to: at(y, m + 1, 0) };
  if (preset === 'year') return { from: at(y, 0, 1), to: at(y, 11, 31) };
  return null;
}

// The dates the current filters cover; empty strings mean "no limit".
export function filterRange(filters) {
  const preset = presetRange(filters.dateFilter);
  if (preset) return preset;
  if (filters.dateFilter === 'today') return { from: day(new Date()), to: day(new Date()) };
  if (filters.dateFilter === 'single') return { from: filters.singleDate || '', to: filters.singleDate || '' };
  if (filters.dateFilter === 'range') return { from: filters.dateFrom || '', to: filters.dateTo || '' };
  return { from: '', to: '' };
}
