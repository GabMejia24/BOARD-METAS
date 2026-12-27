import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppProps } from '@/App';
import { authError, createFakeAuth, session, sessionFor } from '@/test/fakeAuth';

const config = { ok: true, url: 'https://example.supabase.co', key: 'test-key' } as const;
const NOT_CHANGED = 'La contraseña no se cambió porque ahora hay otra cuenta abierta.';
const OFFLINE = 'No hay conexión. Inténtalo de nuevo cuando vuelva.';

function setup({ signedIn = false, ...props }: Partial<AppProps> & { signedIn?: boolean } = {}) {
  const fake = createFakeAuth(signedIn ? session : null);
  render(<App config={config} client={fake.client} {...props} />);
  return { ...fake, user: userEvent.setup() };
}

async function fillSignIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Correo'), 'ana@example.test');
  await user.type(screen.getByLabelText('Contraseña'), 'test-password-1');
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('missing configuration', () => {
  it('explains which variables are missing', () => {
    render(<App config={{ ok: false, missing: ['VITE_SUPABASE_URL'] }} />);
    expect(screen.getByRole('heading', { name: 'Falta conectar la app' })).toBeInTheDocument();
    expect(screen.getByText('VITE_SUPABASE_URL')).toBeInTheDocument();
  });
});

describe('sign in', () => {
  it('uses the right autocomplete values', async () => {
    setup();
    expect(await screen.findByLabelText('Correo')).toHaveAttribute('autocomplete', 'email');
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('autocomplete', 'current-password');
  });

  it('enters the app with email and password', async () => {
    const { user, auth } = setup();
    await fillSignIn(user);
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: 'ana@example.test', password: 'test-password-1' });
    expect(await screen.findByRole('navigation')).toBeInTheDocument();
  });

  it.each([
    [authError('AuthApiError', 'invalid_credentials', 400), 'El correo o la contraseña no coinciden.'],
    [authError('AuthRetryableFetchError', undefined, 0), OFFLINE],
    [authError('AuthApiError', 'unexpected_failure', 500), 'No se pudo entrar. Inténtalo en unos minutos.'],
  ])('shows a message for %o and keeps the email', async (error, message) => {
    const { user, auth } = setup();
    auth.signInWithPassword.mockResolvedValueOnce({ data: { session: null as never }, error });
    await fillSignIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('Correo')).toHaveValue('ana@example.test');
  });

  it('survives a client that throws', async () => {
    const { user, auth } = setup();
    auth.signInWithPassword.mockRejectedValueOnce(new Error('boom'));
    await fillSignIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo entrar.');
  });

  it('asks for both fields before calling the server', async () => {
    const { user, auth } = setup();
    await user.click(await screen.findByRole('button', { name: 'Entrar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe tu correo y tu contraseña.');
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('sign up', () => {
  it('is hidden by default', async () => {
    setup();
    await screen.findByLabelText('Correo');
    expect(screen.queryByRole('button', { name: 'Crear cuenta' })).not.toBeInTheDocument();
  });

  it('creates an account when allowed', async () => {
    const { user, auth } = setup({ allowSignup: true });
    await user.click(await screen.findByRole('button', { name: 'Crear cuenta' }));
    await user.type(screen.getByLabelText('Correo'), 'ana@example.test');
    expect(screen.getByLabelText('Contraseña')).toHaveAttribute('autocomplete', 'new-password');
    await user.type(screen.getByLabelText('Contraseña'), 'test-password-1');
    await user.click(screen.getByRole('button', { name: 'Crear cuenta' }));
    expect(auth.signUp).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ana@example.test', password: 'test-password-1' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Revisa tu correo para confirmar la cuenta.');
  });
});

describe('password reset', () => {
  const SENT = 'Si hay una cuenta con ese correo, te llegará un enlace para elegir una contraseña nueva.';

  it.each([null, authError('AuthApiError', 'over_email_send_rate_limit', 429)])(
    'answers the same whether or not the account exists (%o)',
    async (error) => {
      const { user, auth } = setup();
      auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error });
      await user.type(await screen.findByLabelText('Correo'), 'ana@example.test');
      await user.click(screen.getByRole('button', { name: 'Olvidé mi contraseña' }));
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('ana@example.test', {
        redirectTo: `${window.location.origin}/`,
      });
      expect(await screen.findByRole('status')).toHaveTextContent(SENT);
    },
  );

  it('says when there is no connection', async () => {
    const { user, auth } = setup();
    auth.resetPasswordForEmail.mockResolvedValueOnce({
      data: {},
      error: authError('AuthRetryableFetchError', undefined, 0),
    });
    await user.type(await screen.findByLabelText('Correo'), 'ana@example.test');
    await user.click(screen.getByRole('button', { name: 'Olvidé mi contraseña' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(OFFLINE);
  });

  it('asks for the email first', async () => {
    const { user, auth } = setup();
    await user.click(await screen.findByRole('button', { name: 'Olvidé mi contraseña' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe tu correo para enviarte el enlace.');
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });
});

describe('recovery link', () => {
  const heading = { name: 'Elige una contraseña nueva' };

  it('opens the new password screen on PASSWORD_RECOVERY and stays there', async () => {
    const { emit } = setup();
    await screen.findByLabelText('Correo');
    act(() => emit('PASSWORD_RECOVERY', session));
    act(() => emit('SIGNED_IN', session));
    expect(screen.getByRole('heading', heading)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('never shows Hoy first when the address is a recovery link', async () => {
    setup({ signedIn: true, link: { recovery: true, error: false } });
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', heading)).toBeInTheDocument();
  });

  it('explains a recovery link the server rejects', async () => {
    const fake = createFakeAuth();
    fake.auth.initialize.mockResolvedValueOnce({ error: authError('AuthImplicitGrantRedirectError') });
    render(<App config={config} client={fake.client} link={{ recovery: true, error: false }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('El enlace no es válido o ya venció.');
    expect(screen.getByLabelText('Correo')).toBeInTheDocument();
  });

  it('explains an expired link on the sign in screen', async () => {
    setup({ link: { recovery: false, error: true } });
    expect(await screen.findByRole('alert')).toHaveTextContent('El enlace no es válido o ya venció.');
  });

  it('explains an expired link when a session is already open', async () => {
    const { user } = setup({ signedIn: true, link: { recovery: false, error: true } });
    expect(await screen.findByRole('alert')).toHaveTextContent('El enlace no es válido o ya venció.');
    await user.click(screen.getByRole('button', { name: 'Cerrar aviso' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  async function openRecovery() {
    const context = setup({ signedIn: true, link: { recovery: true, error: false } });
    await screen.findByRole('heading', heading);
    return context;
  }

  it('is left when another account takes over', async () => {
    const { emit } = await openRecovery();
    act(() => emit('SIGNED_IN', sessionFor('user-other')));
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(NOT_CHANGED);
  });

  it('does not change the password of another account', async () => {
    const { user, auth, updatePassword } = await openRecovery();
    auth.getSession.mockResolvedValueOnce({ data: { session: sessionFor('user-other') }, error: null });
    await user.type(screen.getByLabelText('Contraseña nueva'), 'test-password-2');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_CHANGED);
    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(updatePassword).not.toHaveBeenCalled();
  });

  it('starts an empty form when a different account recovers', async () => {
    const { user, emit } = await openRecovery();
    await user.type(screen.getByLabelText('Contraseña nueva'), 'test-password-2');
    act(() => emit('PASSWORD_RECOVERY', sessionFor('user-other')));
    expect(screen.getByLabelText('Contraseña nueva')).toHaveValue('');
  });

  it('keeps the form of the same account while the token is refreshed', async () => {
    const { user, emit } = await openRecovery();
    await user.type(screen.getByLabelText('Contraseña nueva'), 'test-password-2');
    act(() => emit('TOKEN_REFRESHED', session));
    expect(screen.getByLabelText('Contraseña nueva')).toHaveValue('test-password-2');
  });

  it('cannot be cancelled while saving', async () => {
    const { user, updatePassword } = await openRecovery();
    updatePassword.mockImplementationOnce(() => new Promise(() => {}));
    await user.type(screen.getByLabelText('Contraseña nueva'), 'test-password-2');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByRole('button', { name: 'Guardando' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  });

  it('requires at least 10 characters', async () => {
    const { user, updatePassword } = await openRecovery();
    const input = screen.getByLabelText('Contraseña nueva');
    expect(input).toHaveAttribute('autocomplete', 'new-password');
    await user.type(input, '123456789');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Usa al menos 10 caracteres.');
    expect(updatePassword).not.toHaveBeenCalled();
  });

  it('saves the password and enters the app', async () => {
    const { user, updatePassword } = await openRecovery();
    await user.type(screen.getByLabelText('Contraseña nueva'), 'test-password-2');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(updatePassword).toHaveBeenCalledWith(session, 'test-password-2');
    expect(await screen.findByRole('navigation')).toBeInTheDocument();
  });

  it.each([
    [authError('AuthSessionMissingError', undefined, 400), 'El enlace no es válido o ya venció.'],
    [authError('AuthApiError', 'same_password', 422), 'La contraseña nueva debe ser distinta de la anterior.'],
    [authError('AuthRetryableFetchError', undefined, 0), OFFLINE],
  ])('explains why it could not save (%o)', async (error, message) => {
    const { user, updatePassword } = await openRecovery();
    updatePassword.mockResolvedValueOnce({ error });
    await user.type(screen.getByLabelText('Contraseña nueva'), 'test-password-2');
    await user.click(screen.getByRole('button', { name: 'Guardar contraseña' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('can be abandoned', async () => {
    const { user, auth } = await openRecovery();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument();
  });
});

describe('name and years', () => {
  it('greets with the plan name and what it is for', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 1, name: 'Mi plan 2027' })).toBeInTheDocument();
    expect(screen.getByText(/Tus metas, hábitos y premios/)).toHaveTextContent(
      'Tus metas, hábitos y premios en un solo lugar.',
    );
  });

  it.each(['/', '/mandala', '/premios', '/revision', '/ajustes', '/anos'])(
    'offers the years from the header of %s',
    async (path) => {
      window.history.replaceState(null, '', path);
      setup({ signedIn: true });
      expect(await screen.findByRole('link', { name: 'Mis años, ahora 2027' })).toHaveAttribute('href', '/anos');
    },
  );

  it('lists this year and the ones to come, which cannot be opened', async () => {
    const { user } = setup({ signedIn: true });
    await user.click(await screen.findByRole('link', { name: 'Mis años, ahora 2027' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Mis años' })).toBeInTheDocument();
    expect(document.title).toBe('Mis años · Mi plan 2027');
    expect(screen.getByText('Tu plan de ahora')).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual(
      [2028, 2029, 2030, 2031].map((year) => `${year}Aún no empieza`),
    );
    for (const row of rows) {
      expect(within(row).queryByRole('link')).not.toBeInTheDocument();
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
    }
    expect(screen.getByText('Cuando cierres 2027 podrás preparar 2028 desde cero.')).toBeInTheDocument();
  });

  it('also links the years from the navigation, for the sidebar', async () => {
    setup({ signedIn: true });
    const nav = await screen.findByRole('navigation');
    expect(within(nav).getByRole('link', { name: 'Mis años' })).toHaveAttribute('href', '/anos');
  });
});

describe('moving between screens', () => {
  const heading = () => screen.getByRole('heading', { level: 1 });

  it('leaves focus and scroll alone on first load', async () => {
    const scroll = vi.spyOn(window, 'scrollTo');
    setup({ signedIn: true });
    await screen.findByRole('navigation');
    expect(heading()).not.toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });

  it('goes to the top and focuses the new heading', async () => {
    const scroll = vi.spyOn(window, 'scrollTo');
    const { user } = setup({ signedIn: true });
    await user.click(await screen.findByRole('link', { name: 'Premios' }));
    await waitFor(() => expect(heading()).toHaveFocus());
    expect(heading()).toHaveAttribute('tabindex', '-1');
    expect(scroll).toHaveBeenCalledWith(0, 0);
    scroll.mockRestore();
  });

  it('leaves them alone when going back', async () => {
    const { user } = setup({ signedIn: true });
    await user.click(await screen.findByRole('link', { name: 'Premios' }));
    await waitFor(() => expect(heading()).toHaveFocus());
    const scroll = vi.spyOn(window, 'scrollTo');
    act(() => window.history.back());
    await waitFor(() => expect(heading()).not.toHaveTextContent('Premios'));
    expect(heading()).not.toHaveFocus();
    expect(scroll).not.toHaveBeenCalled();
    scroll.mockRestore();
  });
});

describe('page titles', () => {
  it('names the sign in screen', async () => {
    setup();
    await screen.findByLabelText('Correo');
    // The title is set just after the screen appears.
    await waitFor(() => expect(document.title).toBe('Entrar · Mi plan 2027'));
  });

  it('names the new password screen', async () => {
    setup({ signedIn: true, link: { recovery: true, error: false } });
    await screen.findByRole('heading', { name: 'Elige una contraseña nueva' });
    await waitFor(() => expect(document.title).toBe('Contraseña nueva · Mi plan 2027'));
  });

  it('names the setup screen', () => {
    render(<App config={{ ok: false, missing: ['VITE_SUPABASE_URL'] }} />);
    expect(document.title).toBe('Falta conectar la app · Mi plan 2027');
  });
});

describe('navigation', () => {
  const links = [
    ['Hoy', '/'],
    ['Mandala', '/mandala'],
    ['Premios', '/premios'],
    ['Revisión', '/revision'],
  ] as const;

  it('links the four screens', async () => {
    setup({ signedIn: true });
    const nav = await screen.findByRole('navigation');
    for (const [name, path] of links) {
      expect(within(nav).getByRole('link', { name })).toHaveAttribute('href', path);
    }
  });

  it.each([
    ['Mandala', 'Mi plan 2027', /Prepara tu 2027/],
    ['Premios', 'Premios', /tus premios/],
    ['Revisión', 'Tu semana', /repasarás cada semana/],
  ])('opens %s with its title and empty state', async (name, heading, empty) => {
    const { user } = setup({ signedIn: true });
    await user.click(await screen.findByRole('link', { name }));
    expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(await screen.findByText(empty)).toBeInTheDocument();
    expect(screen.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Hoy' })).not.toHaveAttribute('aria-current');
    expect(document.title).toBe(`${name} · Mi plan 2027`);
  });

  it('shows today in Spanish and follows the date when the app comes back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2031, 2, 4, 22, 30));
    setup({ signedIn: true });
    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Martes 4 de marzo');
    expect(await screen.findByRole('link', { name: 'Empezar la guía' })).toHaveAttribute('href', '/guia');
    expect(document.title).toBe('Hoy · Mi plan 2027');
    vi.setSystemTime(new Date(2031, 2, 5, 8, 0));
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(heading).toHaveTextContent('Miércoles 5 de marzo');
  });

  it('sends an unknown address to Hoy', async () => {
    window.history.replaceState(null, '', '/nada');
    setup({ signedIn: true });
    await screen.findByRole('navigation');
    expect(window.location.pathname).toBe('/');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Hoy' })).toHaveAttribute('aria-current', 'page'));
  });

  it('reaches Ajustes from the header and signs out of this device', async () => {
    const { user, auth } = setup({ signedIn: true });
    await user.click(await screen.findByRole('link', { name: 'Ajustes' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Ajustes' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Salir de la sesión' }));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it.each([
    ['fails', () => Promise.resolve({ error: authError('AuthRetryableFetchError', undefined, 0) as unknown })],
    ['throws', () => Promise.reject(new Error('offline'))],
    ['never answers', () => new Promise<{ error: unknown }>(() => {})],
  ])('signs out even if the server call %s', async (_, respond) => {
    window.history.replaceState(null, '', '/ajustes');
    const { user, auth } = setup({ signedIn: true });
    auth.signOut.mockImplementationOnce(respond);
    await user.click(await screen.findByRole('button', { name: 'Salir de la sesión' }));
    expect(await screen.findByLabelText('Correo')).toBeInTheDocument();
  });

  it('returns to sign in when the session expires', async () => {
    const { emit } = setup({ signedIn: true });
    await screen.findByRole('navigation');
    act(() => emit('SIGNED_OUT', null));
    expect(screen.getByLabelText('Correo')).toBeInTheDocument();
  });
});

describe('published under a subpath', () => {
  const BASE = '/mi-plan/';

  beforeEach(() => vi.stubEnv('BASE_URL', BASE));
  afterEach(() => vi.unstubAllEnvs());

  it('opens a deep link and keeps the base in its own links', async () => {
    window.history.replaceState(null, '', `${BASE}mandala`);
    setup({ signedIn: true });
    const nav = await screen.findByRole('navigation');
    expect(screen.getByRole('link', { name: 'Mandala' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Hoy' })).toHaveAttribute('href', BASE);
    expect(within(nav).getByRole('link', { name: 'Premios' })).toHaveAttribute('href', `${BASE}premios`);
  });

  it('sends an unknown address to Hoy inside the base', async () => {
    window.history.replaceState(null, '', `${BASE}nada`);
    setup({ signedIn: true });
    await waitFor(() => expect(window.location.pathname).toBe(BASE));
  });

  it('asks for the recovery email to come back to the base', async () => {
    window.history.replaceState(null, '', BASE);
    const { user, auth } = setup();
    await user.type(await screen.findByLabelText('Correo'), 'ana@example.test');
    await user.click(screen.getByRole('button', { name: 'Olvidé mi contraseña' }));
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('ana@example.test', {
      redirectTo: `${window.location.origin}${BASE}`,
    });
  });

  it('asks for the confirmation email to come back to the base', async () => {
    window.history.replaceState(null, '', BASE);
    const { user, auth } = setup({ allowSignup: true });
    await user.click(await screen.findByRole('button', { name: 'Crear cuenta' }));
    await user.type(screen.getByLabelText('Correo'), 'ana@example.test');
    await user.type(screen.getByLabelText('Contraseña'), 'test-password-1');
    await user.click(screen.getByRole('button', { name: 'Crear cuenta' }));
    expect(auth.signUp).toHaveBeenCalledWith(
      expect.objectContaining({ options: { emailRedirectTo: `${window.location.origin}${BASE}` } }),
    );
  });
});
