import type { InputHTMLAttributes } from "react";

export function Field({ label, help, value, onText, ...input }: { label: string; help?: string; value: string; onText?: (value: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "onChange">) {
  return <label className="field"><span className="field__label">{label}</span><input {...input} value={value} onChange={(event) => onText?.(event.target.value)} />{help && <span className="field__help">{help}</span>}</label>;
}

export function Choice<V extends string>({ label, options, value, onChange }: { label: string; options: { value: V; label: string }[]; value: V | null; onChange: (value: V) => void }) {
  return (
    <div className="field" role="radiogroup" aria-label={label}><span className="field__label">{label}</span>
      <div className="seg">{options.map((option) => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} className={value === option.value ? "is-active" : ""} onClick={() => onChange(option.value)}>{option.label}</button>)}</div>
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`switch${checked ? " is-on" : ""}`} disabled={disabled} onClick={onChange}><span /></button>;
}
