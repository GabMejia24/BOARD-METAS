import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { CURRENT_YEAR } from '@/lib/edition';
import { useDocumentTitle } from '@/lib/useDocumentTitle';

/** `aside` sits beside the heading, and the year links move above both. */
type Props = { title: string; heading?: ReactNode; aside?: ReactNode; children: ReactNode };

export function Screen({ title, heading = title, aside, children }: Props) {
  useDocumentTitle(title);

  return (
    <>
      <header className={aside ? 'header with-aside' : 'header'}>
        <h1 tabIndex={-1}>{heading}</h1>
        {aside}
        <div className="actions">
          <Link className="pill" to="/anos" aria-label={`Mis años, ahora ${CURRENT_YEAR}`}>
            {CURRENT_YEAR}
          </Link>
          <Link className="settings" to="/ajustes">
            Ajustes
          </Link>
        </div>
      </header>
      {children}
    </>
  );
}
