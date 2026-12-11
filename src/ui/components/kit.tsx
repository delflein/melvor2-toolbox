/**
 * Small shared building blocks. Styles in kit.css. Pages own their own CSS files for anything else.
 */
import type { ComponentChildren } from 'preact';
import { Icon } from './Icon.tsx';
import './kit.css';
import { useViewState } from '../state/viewState.ts';

/** Horizontal tab bar; controlled. */
export function Tabs<T extends string>(props: { tabs: readonly { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div class="tabs" role="tablist">
      {props.tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === props.value}
          class={`tab${t.id === props.value ? ' active' : ''}`}
          onClick={() => props.onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Progress bar, fraction 0..1. */
export function Bar(props: { value: number; title?: string; tone?: 'accent' | 'ok' | 'muted' }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(props.value) ? props.value : 0));
  return (
    <div class={`bar ${props.tone ?? 'accent'}`} title={props.title}>
      <div style={{ width: `${v * 100}%` }} />
    </div>
  );
}

/** Labelled on/off switch. */
export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; children: ComponentChildren; title?: string }) {
  return (
    <label class="toggle" title={props.title}>
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange((e.currentTarget as HTMLInputElement).checked)} />
      <span class="track" aria-hidden="true" />
      {props.children}
    </label>
  );
}

/** Segmented control (e.g. sort order). */
export function Segmented<T extends string>(props: { options: readonly { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div class="seg">
      {props.options.map((o) => (
        <button key={o.id} class={o.id === props.value ? 'on' : ''} onClick={() => props.onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Icon + name, optionally a quantity ("×12"). */
export function ItemLabel(props: { name: string; icon?: string; qty?: number | string; size?: number }) {
  return (
    <span class="item-label">
      <Icon res={props.icon} label={props.name} size={props.size ?? 20} />
      <span>{props.name}</span>
      {props.qty !== undefined && <span class="muted">×{props.qty}</span>}
    </span>
  );
}

/** Click-to-expand section. */
export function Expander(props: { summary: ComponentChildren; children: ComponentChildren; open?: boolean; /** Remember open/closed under this key (see useViewState). */ stateKey?: string }) {
  const [open, setOpen] = useViewState(props.stateKey ?? null, false, props.open);
  return (
    <div class={`expander${open ? ' open' : ''}`}>
      <button class="expander-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span class="chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
        {props.summary}
      </button>
      {open && <div class="expander-body">{props.children}</div>}
    </div>
  );
}

/** Small "label: value" stat block for headers. */
export function Stat(props: { label: string; value: ComponentChildren; hint?: string }) {
  return (
    <div class="stat" title={props.hint}>
      <div class="stat-label">{props.label}</div>
      <div class="stat-value">{props.value}</div>
    </div>
  );
}

/** Empty state line. */
export function Empty(props: { children: ComponentChildren }) {
  return <p class="muted empty">{props.children}</p>;
}
