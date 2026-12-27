import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/auth/AuthProvider';
import { ErrorText, EVENING_TIMES, timeInRange } from '@/plan/fields';
import { activeMandalas } from '@/plan/logic';
import { errorMessage, isConnectionError, NEEDS_CONNECTION } from '@/plan/messages';
import { usePlan } from '@/plan/PlanProvider';
import type { Mandala, PlanData } from '@/plan/types';
import { useSave } from '@/plan/useSave';
import { type DeviceState, deviceState, disableDevice, enableDevice, onDeviceChange } from '@/push/device';
import { currentSubscription } from '@/push/browser';
import { LEVELS, type ReminderLevel } from '@/push/levels';
import { Icon } from '@/ui/icons';
import { iconName } from '@/ui/iconName';

const STATE_TEXT: Record<DeviceState | 'checking', string> = {
  checking: 'Comprobando',
  on: 'Encendidas en este dispositivo.',
  off: 'Apagadas en este dispositivo.',
  unsupported:
    'Este navegador no puede recibir notificaciones. En tu teléfono, abre la app con Chrome e instálala en la pantalla de inicio.',
  denied: 'El permiso está bloqueado, así que no pueden llegar.',
  unknown: 'Sin conexión. No podemos comprobar si están encendidas en este dispositivo.',
};

export function ReminderSettings() {
  const { state } = usePlan();
  const data = state.status === 'ready' ? state.data : null;
  const mandalas = data?.plan ? activeMandalas(data) : [];

  return (
    <>
      <h2 className="group">Notificaciones</h2>
      <ThisDevice />
      <Level />
      {mandalas.length > 0 && (
        <section className="card stack" aria-labelledby="evening-title">
          <div>
            <h3 id="evening-title">Por mandala</h3>
            <p className="muted">
              A la hora del cierre, un aviso con lo que falta por marcar. Al apagar un mandala, tampoco llegan los de sus
              hábitos.
            </p>
          </div>
          <ul className="reminder-list">
            {mandalas.map((mandala) => (
              <MandalaReminder key={mandala.id} mandala={mandala} closed={data!.plan!.status === 'closed'} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Switch({ on, label, disabled, onTap }: { on: boolean; label: string; disabled: boolean; onTap: () => void }) {
  return (
    <button
      className="switch"
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onTap}
    >
      <span />
    </button>
  );
}

function ThisDevice() {
  const { read } = usePlan();
  const { userId } = useAuth();
  const [device, setDevice] = useState<DeviceState | 'checking'>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  // A state update is too late to stop a second tap in the same frame.
  const locked = useRef(false);

  const check = useCallback(
    async () => setDevice(await read((api) => deviceState(api, userId!))),
    [read, userId],
  );

  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'visible') void check();
    };
    void check();
    // Permission and connection can change while the app is in the background.
    document.addEventListener('visibilitychange', look);
    window.addEventListener('online', look);
    // A restore, or another operation, may finish after the first look.
    const unsubscribe = onDeviceChange(() => void check());
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('online', look);
    };
  }, [check]);

  async function act(work: () => Promise<string>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setSent('');
    // Started before anything else is awaited, so asking for permission still counts as the tap.
    const problem = await work();
    await check();
    setError(problem);
    setBusy(false);
    locked.current = false;
  }

  const toggle = () =>
    act(async () => {
      const change = device === 'on' ? disableDevice : enableDevice;
      const result = await read((api) => change(api, userId!));
      return result.ok ? '' : result.message;
    });

  const test = () =>
    act(async () => {
      try {
        const subscription = await currentSubscription();
        if (!subscription) return '';
        await read((api) => api.sendTestReminder(subscription.endpoint));
        setSent('Enviamos una prueba. Debería llegar en unos segundos.');
        return '';
      } catch (failure) {
        return isConnectionError(failure)
          ? NEEDS_CONNECTION
          : 'No se pudo enviar la prueba. Si el interruptor quedó apagado, enciéndelo otra vez.';
      }
    });

  return (
    <section className="card stack" aria-label="Este dispositivo">
      <div className="switch-row">
        <div>
          <h3>En este dispositivo</h3>
          <p className="muted" role="status">
            {STATE_TEXT[device]}
          </p>
        </div>
        <Switch
          on={device === 'on'}
          label="Notificaciones en este dispositivo"
          disabled={busy || (device !== 'on' && device !== 'off')}
          onTap={() => void toggle()}
        />
      </div>
      {device === 'denied' && (
        <p className="callout">
          En Android, mantén presionado el icono de la app, toca «Información de la app», entra en «Notificaciones» y
          actívalas. Si la usas desde Chrome, toca el icono junto a la dirección, entra en «Permisos» y permite las
          notificaciones. Después vuelve aquí.
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      {device === 'on' && (
        <button className="button secondary" type="button" disabled={busy} onClick={() => void test()}>
          Enviar una de prueba
        </button>
      )}
      {sent && <p role="status">{sent}</p>}
    </section>
  );
}

function Level() {
  const { read } = usePlan();
  const { busy, error, save } = useSave();
  const [level, setLevel] = useState<ReminderLevel | null>(null);
  const [failed, setFailed] = useState('');
  // Reads are numbered, and a save drops the ones before it: they may bring the old tone.
  const reads = useRef(0);

  useEffect(() => {
    let shown = true;
    const load = () => {
      const own = ++reads.current;
      return read((api) => api.loadReminderLevel()).then(
        (value) => {
          if (!shown || own !== reads.current) return;
          setLevel(value);
          setFailed('');
        },
        (failure) => shown && own === reads.current && setFailed(errorMessage(failure)),
      );
    };
    void load();
    window.addEventListener('online', load);
    return () => {
      shown = false;
      window.removeEventListener('online', load);
    };
  }, [read]);

  return (
    <section className="card stack" aria-labelledby="level-title">
      <div>
        <h3 id="level-title">Tono</h3>
        <p className="muted">Vale para todos tus dispositivos.</p>
      </div>
      {LEVELS.map((option) => (
        <button
          key={option.value}
          className="choice level"
          type="button"
          aria-pressed={level === option.value}
          disabled={busy || level === null}
          onClick={() =>
            void save(
              (api) => api.saveReminderLevel(option.value),
              () => {
                reads.current += 1;
                setLevel(option.value);
                setFailed('');
              },
            )
          }
        >
          <b>{option.label}</b>
          <span>{option.example}</span>
        </button>
      ))}
      <ErrorText>{error || (level === null ? failed : '')}</ErrorText>
    </section>
  );
}

/** How long typing must stop before a time is saved. */
const SETTLE = 800;

function MandalaReminder({ mandala, closed }: { mandala: Mandala; closed: boolean }) {
  const { busy, error, setError, save } = useSave();
  const savedOn = mandala.remindersOn;
  const savedTime = mandala.reminderTime;
  // Only what is being typed is kept here; otherwise the field shows what is saved.
  const [typed, setTyped] = useState<string | null>(null);
  const time = typed ?? savedTime;
  // A keyboard reports each digit, and 22:01 on the way to 22:15 is a time too.
  const keyboard = useRef(false);

  // The value already sent, so a failed save is not repeated on its own.
  const tried = useRef('');

  /** Keeps what the server accepted on screen even if the plan cannot be read again. */
  const keep = (changes: Partial<Mandala>) => ({
    confirmed: (data: PlanData) => ({
      ...data,
      mandalas: data.mandalas.map((m) => (m.id === mandala.id ? { ...m, ...changes } : m)),
    }),
  });

  function store(again = false) {
    if (typed === null || busy || (!again && time === tried.current)) return;
    if (!timeInRange(time, EVENING_TIMES)) {
      if (time) setError('Elige una hora entre las 12:00 y las 23:30.');
      return;
    }
    if (time === savedTime) return setTyped(null);
    tried.current = time;
    void save(
      (api) => api.setMandalaReminder(mandala.id, { reminderTime: time }),
      () => {
        tried.current = '';
        // Something newer may have been typed meanwhile; it is saved next.
        if (current.current === time) setTyped(null);
      },
      keep({ reminderTime: time }),
    );
  }

  const current = useRef(time);
  current.current = time;

  // Some keyboards report each digit, so wait for typing to stop.
  const latest = useRef(store);
  latest.current = store;
  useEffect(() => {
    if (typed === null || keyboard.current) return;
    const timer = window.setTimeout(() => latest.current(), SETTLE);
    return () => window.clearTimeout(timer);
  }, [typed, busy]);

  return (
    <li>
      <div className="switch-row">
        <span className="reminder-name">
          <Icon name={iconName(mandala.icon)} />
          <span className="name">{mandala.name}</span>
        </span>
        <Switch
          on={savedOn}
          label={`Avisos de ${mandala.name}`}
          disabled={busy || closed}
          onTap={() =>
            void save(
              (api) => api.setMandalaReminder(mandala.id, { remindersOn: !savedOn }),
              undefined,
              keep({ remindersOn: !savedOn }),
            )
          }
        />
      </div>
      {savedOn && (
        <label className="field">
          <span>
            Cierre de la noche<span className="visually-hidden"> de {mandala.name}</span>
          </span>
          <input
            type="time"
            value={time}
            min={EVENING_TIMES.min}
            max={EVENING_TIMES.max}
            disabled={closed}
            onChange={(event) => {
              setError('');
              tried.current = '';
              setTyped(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') store(true);
              else if (/^\d$|^Arrow(Up|Down)$/.test(event.key)) keyboard.current = true;
            }}
            onBlur={() => {
              keyboard.current = false;
              store(true);
            }}
          />
        </label>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}
