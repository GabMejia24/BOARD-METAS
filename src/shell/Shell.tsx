import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigationType } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { BAD_LINK, NOT_CHANGED } from '@/auth/messages';
import { usePlan } from '@/plan/PlanProvider';
import { SyncIndicator } from '@/plan/SyncIndicator';
import { Icon, type IconName } from '@/ui/icons';

const SECTIONS: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Hoy', icon: 'navHoy' },
  { to: '/mandala', label: 'Mandala', icon: 'navMandala' },
  { to: '/premios', label: 'Premios', icon: 'navPremios' },
  { to: '/revision', label: 'Revisión', icon: 'navRevision' },
];

/** After following a link, starts the new screen at the top with focus on its heading. */
function useScreenStart() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  const previous = useRef(pathname);

  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    // Going back or forward keeps the browser's own position.
    if (type !== 'PUSH') return;
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
  }, [pathname, type]);
}

export function Shell() {
  const { linkError, accountChanged, dismissNotices } = useAuth();
  const notice = accountChanged ? NOT_CHANGED : linkError ? BAD_LINK : null;
  const { markError, dismissMarkError, announcement } = usePlan();
  useScreenStart();
  // A new section fades in; moving inside one (blocks, guide steps) does not.
  const { pathname, search } = useLocation();
  const section = pathname.split('/')[1];

  return (
    <div className="shell">
      <nav className="nav">
        {SECTIONS.map(({ to, label, icon }) => (
          // Tapping the tab of the mandala on screen keeps the one chosen.
          <NavLink key={to} to={to === '/mandala' && section === 'mandala' ? to + search : to} end={to === '/'}>
            <Icon name={icon} />
            {label}
          </NavLink>
        ))}
        {/* The phone tab bar has no room for it; there the year in the header opens it. */}
        <NavLink className="nav-years" to="/anos">
          <Icon name="calendario" />
          Mis años
        </NavLink>
      </nav>
      <main className="screen">
        {notice && (
          <div className="card notice">
            <p role="alert">{notice}</p>
            <button className="link" type="button" onClick={dismissNotices}>
              Cerrar aviso
            </button>
          </div>
        )}
        <SyncIndicator />
        <div className="page" key={section}>
          <Outlet />
        </div>
        {markError && (
          <div className="card toast">
            <p role="alert">{markError}</p>
            <button className="link" type="button" onClick={dismissMarkError}>
              Cerrar aviso
            </button>
          </div>
        )}
        <p className="visually-hidden" role="status">
          {announcement}
        </p>
      </main>
    </div>
  );
}
