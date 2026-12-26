import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { CURRENT_YEAR } from '@/lib/edition';
import { useDocumentTitle } from '@/lib/useDocumentTitle';

type Props = { title: string; heading?: ReactNode; children: ReactNode };

export function Screen({ title, heading = title, children }: Props) {
  useDocumentTitle(title);

  return (
    <>
      <header className="header">
        <h1 tabIndex={-1}>{heading}</h1>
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
