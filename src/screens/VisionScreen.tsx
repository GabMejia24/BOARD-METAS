import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { LAST_YEAR } from '@/lib/edition';
import { ErrorText } from '@/plan/fields';
import { PlanGate } from '@/plan/PlanGate';
import type { PlanData } from '@/plan/types';
import { useDrafts } from '@/plan/useDraft';
import { useSave } from '@/plan/useSave';
import { Screen } from '@/screens/Screen';
import { useOnline } from '@/ui/useOnline';

export function VisionScreen() {
  return (
    <Screen title="Visión" heading={`Visión ${LAST_YEAR}`}>
      <PlanGate>{(data) => <Vision data={data} />}</PlanGate>
    </Screen>
  );
}

/** The vision belongs to no year, so it stays editable when the year is closed. */
function Vision({ data }: { data: PlanData }) {
  const drafts = useDrafts();
  const { busy, error, save } = useSave();
  const online = useOnline();
  const [done, setDone] = useState('');
  const text = drafts.value('vision', data.vision);

  function submit(event: FormEvent) {
    event.preventDefault();
    const sent = drafts.changed('vision');
    if (sent === undefined) return setDone('No hay cambios por guardar.');
    setDone('');
    drafts.start('vision', sent);
    void save(
      (api) =>
        drafts.inOrder('vision', async () => {
          await api.saveVision(sent);
          drafts.accept('vision', sent);
        }),
      () => setDone('Visión guardada.'),
      { confirmed: (current) => ({ ...current, vision: drafts.latest('vision') ?? sent }) },
      // Also when the screen was left while saving.
    ).finally(() => drafts.finish('vision'));
  }

  return (
    <>
      <p className="intro">Cómo quieres que sea tu vida a finales de {LAST_YEAR}. Léela de vez en cuando.</p>
      {!online && <p className="card">Sin conexión. Puedes leer tu visión; para guardarla necesitas conexión.</p>}
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span>Tu visión</span>
          <textarea
            className="vision-text"
            rows={10}
            maxLength={4000}
            value={text}
            placeholder="Todavía sin escribir."
            onChange={(event) => {
              setDone('');
              drafts.write('vision', event.target.value, data.vision);
            }}
          />
        </label>
        <ErrorText>{error}</ErrorText>
        <button className="button large" type="submit" disabled={busy || !online}>
          {busy ? 'Guardando' : 'Guardar visión'}
        </button>
        <p className="saved" role="status">
          {done}
        </p>
      </form>
      <Link className="link as-link" to="/anos">
        Ir a Mis años
      </Link>
    </>
  );
}
