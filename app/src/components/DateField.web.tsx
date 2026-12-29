// Website: the browser's own date box. Value is 'YYYY-MM-DD' ('' = any date).
import { t } from '@/lib/i18n';
import { createElement, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { C, R } from '@/lib/theme';

// While a date is typed, the browser reports every half-typed one ("0002-12-17" on the way to 2026). So a typed date is
// passed on only when he pauses, presses Enter or leaves the box; a day picked in the calendar is passed on at once.
const PAUSE = 1000;

export function DateField({ label, value, onChange, min, max, placeholder = t('Any date') }: { label: string; value: string; onChange: (v: string) => void; min?: string; max?: string; placeholder?: string }) {
  const [draft, setDraft] = useState<string | null>(null); // what the box shows while it is being typed
  const now = useRef<string | null>(null); // the same, readable at once
  const typing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keep = (v: string | null) => {
    now.current = v;
    setDraft(v);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const good = (v: string) => v >= (min || '2020') && v <= (max || '2099-12-31');
  function done(left: boolean) {
    clearTimeout(timer.current);
    const v = now.current;
    if (v === null) return;
    // Half typed: wait. Leaving the box with an impossible date puts the old one back; an emptied box means "any date".
    if (v ? !good(v) : !left) return left ? keep(null) : undefined;
    keep(null);
    if (v !== value) onChange(v);
  }
  const doneRef = useRef(done); // the pause timer must use the newest value / limits
  useEffect(() => {
    doneRef.current = done;
  });

  return (
    <View style={{ flex: 1 }}>
      {label ? <Text style={{ fontSize: 13, color: C.muted, marginBottom: 4 }}>{label}</Text> : null}
      {createElement('input', {
        type: 'date',
        value: draft ?? value,
        min,
        max,
        'aria-label': label || placeholder,
        onKeyDown: (e: { key: string }) => {
          if (e.key === 'Enter') done(true);
          else if (e.key !== 'Tab') typing.current = true;
        },
        onPointerDown: () => (typing.current = false),
        onChange: (e: { target: { value: string } }) => {
          keep(e.target.value);
          clearTimeout(timer.current);
          if (typing.current) timer.current = setTimeout(() => doneRef.current(false), PAUSE);
          else done(true);
        },
        onBlur: () => {
          typing.current = false;
          done(true);
        },
        style: { font: 'inherit', fontSize: 16, padding: '10px 12px', border: `1px solid ${C.border}`, borderRadius: R.input, background: C.card, color: C.text },
      })}
    </View>
  );
}
