/** Global search box for the top bar (SPEC -> Search). Ctrl/Cmd+K focuses it from anywhere. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { buildSearchIndex, search, type SearchResult } from '../../engine/search.ts';
import { useRateContext } from '../state/engine.ts';
import { hrefFor } from '../state/router.ts';
import { Icon } from './Icon.tsx';
import './search.css';

const LIMIT = 12;

/** Items first, then actions (keeps the engine's order inside each group). */
export function groupResults(results: SearchResult[]): SearchResult[] {
  return [...results.filter((r) => r.kind === 'item'), ...results.filter((r) => r.kind === 'action')];
}

export function hrefOfResult(r: SearchResult): string {
  return r.kind === 'item' ? hrefFor.item(r.id) : hrefFor.skill(r.skillId!, r.id);
}

/** Pure dropdown body: `results` must already be grouped (see groupResults). */
export function SearchResults(props: {
  results: SearchResult[];
  query: string;
  hasPlayer: boolean;
  active?: number;
  onPick?: (r: SearchResult) => void;
  onHover?: (i: number) => void;
}) {
  if (!props.hasPlayer) return <div class="search-empty muted">Import a save to search.</div>;
  if (!props.query.trim()) return <div class="search-empty muted">Type to search items and actions.</div>;
  if (props.results.length === 0) return <div class="search-empty muted">No matches.</div>;
  const out: preact.ComponentChildren[] = [];
  let last = '';
  props.results.forEach((r, i) => {
    if (r.kind !== last) {
      last = r.kind;
      out.push(<div class="search-group" key={`g-${r.kind}`}>{r.kind === 'item' ? 'Items' : 'Actions'}</div>);
    }
    const dim = r.kind === 'action' && !r.unlocked;
    out.push(
      <a
        key={`${r.kind}:${r.skillId ?? ''}:${r.id}`}
        id={`search-opt-${i}`}
        role="option"
        aria-selected={props.active === i}
        class={`search-item${props.active === i ? ' active' : ''}${dim ? ' dim' : ''}`}
        href={hrefOfResult(r)}
        onMouseEnter={() => props.onHover?.(i)}
        onClick={() => props.onPick?.(r)}
      >
        <Icon res={r.icon} label={r.name} size={20} />
        <span class="search-name">{r.name}</span>
        {r.hint && <span class="search-hint muted">{r.hint}</span>}
      </a>,
    );
  });
  return <>{out}</>;
}

export function SearchBox() {
  const rc = useRateContext();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const index = useMemo(() => (rc ? buildSearchIndex(rc) : null), [rc]);
  const results = useMemo(() => (index && query.trim() ? groupResults(search(index, query, { limit: LIMIT })) : []), [index, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setExpanded(true);
        setOpen(true);
        setTimeout(() => {
          input.current?.focus();
          input.current?.select();
        }, 0);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) {
        setOpen(false);
        setExpanded(false);
      }
    };
    addEventListener('keydown', onKey);
    addEventListener('mousedown', onDown);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('mousedown', onDown);
    };
  }, []);

  const close = () => {
    setOpen(false);
    setExpanded(false);
    input.current?.blur();
  };
  const pick = (r: SearchResult) => {
    location.hash = hrefOfResult(r);
    setQuery('');
    close();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (results.length) setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length);
    } else if (e.key === 'Enter') {
      const r = results[active];
      if (r) {
        e.preventDefault();
        pick(r);
      }
    } else if (e.key === 'Escape') {
      close();
    }
  };

  return (
    <div class={`search${expanded ? ' expanded' : ''}`} ref={root}>
      <button
        class="search-toggle"
        type="button"
        aria-label="Search"
        onClick={() => {
          setExpanded(true);
          setOpen(true);
          setTimeout(() => input.current?.focus(), 0);
        }}
      >
        &#128269;
      </button>
      <input
        ref={input}
        class="search-input"
        type="search"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="search-list"
        placeholder="Search items and actions  (Ctrl+K)"
        value={query}
        autocomplete="off"
        spellcheck={false}
        onInput={(e) => {
          setQuery((e.target as HTMLInputElement).value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div class="search-drop" id="search-list" role="listbox">
          <SearchResults results={results} query={query} hasPlayer={!!rc} active={active} onPick={pick} onHover={setActive} />
        </div>
      )}
    </div>
  );
}
