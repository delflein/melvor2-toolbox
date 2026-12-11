import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useApp } from '../state/app.tsx';
import { hrefFor, type Route } from '../state/router.ts';
import { skillEntries } from '../state/skills.ts';
import { timeAgo, useNow } from '../state/time.ts';
import { Icon } from './Icon.tsx';
import { REPO_URL } from '../../legal.ts';
import '../pages/legal.css';
import { SearchBox } from './SearchBox.tsx';
import { HistoryNav } from './HistoryNav.tsx';

function NavLink(props: { href: string; active: boolean; children: ComponentChildren; onClick: () => void }) {
  return (
    <a class={`nav-item${props.active ? ' active' : ''}`} href={props.href} onClick={props.onClick}>
      {props.children}
    </a>
  );
}

export function Layout(props: { route: Route; children: ComponentChildren }) {
  const app = useApp();
  const now = useNow();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const { route } = props;
  const skills = skillEntries(app.data, app.player);
  const meta = app.player?.meta;

  return (
    <div class={`shell${open ? ' sidebar-open' : ''}`}>
      <header class="topbar">
        <button class="burger" aria-label="Menu" onClick={() => setOpen(!open)}>
          &#9776;
        </button>
        <a class="brand" href={hrefFor.dashboard()}>
          Melvor Toolbox
        </a>
        {app.desktop && <HistoryNav />}
        <SearchBox />
        <div class="who">
          {meta ? (
            <>
              <a class="char" href={hrefFor.profiles()}>
                {meta.characterName}
              </a>
              <span class="age" title={new Date(meta.timestamp).toLocaleString()}>
                saved {timeAgo(meta.timestamp, now)}
              </span>
            </>
          ) : (
            <span class="age">no save loaded</span>
          )}
        </div>
        {app.desktop?.update?.state === 'ready' && (
          <a
            class="update-link"
            href="#"
            title={`Version ${app.desktop.update.latest ?? ''} is downloaded`}
            onClick={(e) => {
              e.preventDefault();
              void app.desktop?.installUpdate();
            }}
          >
            Update ready: restart
          </a>
        )}
        <a class="btn primary" href={hrefFor.import()}>
          Import
        </a>
      </header>

      <nav class="sidebar" aria-label="Main">
        <NavLink href={hrefFor.dashboard()} active={route.name === 'dashboard'} onClick={close}>
          <Icon label="D" /> Dashboard
        </NavLink>
        <NavLink href={hrefFor.bank()} active={route.name === 'bank'} onClick={close}>
          <Icon label="B" /> Bank
        </NavLink>
        <div class="nav-head">Skills</div>
        {skills.length === 0 && <div class="nav-empty">Import a save to see skills.</div>}
        {skills.map((s) => (
          <NavLink
            key={s.id}
            href={hrefFor.skill(s.id)}
            active={route.name === 'skill' && route.skillId === s.id}
            onClick={close}
          >
            <Icon res={s.icon} label={s.name} /> <span class="grow">{s.name}</span>
            <span class="lvl">{s.level}</span>
          </NavLink>
        ))}
        <div class="nav-head">Tools</div>
        <span class="nav-item disabled" aria-disabled="true">
          <Icon label="T" /> <span class="grow">Tools</span>
          <span class="soon">coming later</span>
        </span>
        <div class="nav-spacer" />
        <NavLink href={hrefFor.profiles()} active={route.name === 'profiles'} onClick={close}>
          <Icon label="P" /> Profiles
        </NavLink>
      </nav>
      {open && <div class="scrim" onClick={close} />}

      <main class="content">
        {app.dataError && <p class="notice error">Game data failed to load: {app.dataError}</p>}
        {props.children}
        <footer class="site-footer">
          <div>
            Fan-made planning tool. Not affiliated with or endorsed by Jagex Ltd. or Games by Malcs PTY LTD. Melvor Idle,
            game content and graphics are the property of their respective owners. All numbers are estimates.
          </div>
          <nav>
            <a href={hrefFor.impressum()}>Legal notice (Impressum)</a>
            <a href={hrefFor.privacy()}>Privacy</a>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer">Source</a>
          </nav>
        </footer>
      </main>
    </div>
  );
}
