import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { useStyles } from './shared';

// A list the owner can add to, edit and remove from.
const ListEditor = ({ label, hint, items, onChange, placeholder, multiline }) => {
  const s = useStyles();
  const [text, setText] = useState('');
  const add = () => {
    const v = text.trim();
    if (v && !items.includes(v)) onChange([...items, v]);
    setText('');
  };
  const Field = multiline ? Textarea : Input;
  return (
    <div>
      <p className={`text-sm font-medium ${s.text}`}>{label}</p>
      {hint && <p className={`text-xs ${s.muted}`}>{hint}</p>}
      <div className={`mt-2 gap-2 ${multiline ? 'grid' : 'grid sm:grid-cols-2'}`}>
        {items.map((item, i) => (
          <div key={i} className="flex gap-1 items-start">
            <Field aria-label={`${label} ${i + 1}`} value={item} rows={multiline ? 2 : undefined} className={s.input}
              onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${item || 'entry'}`} className={`shrink-0 ${s.muted}`}
              onClick={() => onChange(items.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>
          </div>
        ))}
      </div>
      <div className="flex gap-2 mt-2">
        <Input aria-label={`Add to ${label}`} placeholder={placeholder} value={text} className={s.input} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button type="button" variant="outline" className={s.outline} onClick={add} disabled={!text.trim()}><Plus className="h-4 w-4 mr-1" />Add</Button>
      </div>
    </div>
  );
};

export default ListEditor;
