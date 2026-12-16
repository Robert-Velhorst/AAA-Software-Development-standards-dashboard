import { useState, type SyntheticEvent } from 'react';
import { aaaApi, type OperatorSessionInfo } from '../api/client';
import { useI18n } from '../i18n/useI18n';

export function LoginPage(props: { onAuthenticated: (session: OperatorSessionInfo) => void }) {
  const { t } = useI18n();
  const [username, setUsername] = useState('operator');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(ev: SyntheticEvent<HTMLFormElement>): Promise<void> {
    ev.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const session = await aaaApi.login(username, password);
      props.onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-shell">
      <form
        className="login-card"
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <div className="brand-mark">
          <span className="brand-code">AAA / HETZNER EU</span>
          <h1 style={{ margin: '4px 0 0', fontSize: 22 }}>{t.login.heading}</h1>
        </div>

        <p className="kpi-sub" style={{ margin: 0 }}>
          {t.appSubtitle}. {t.login.demoHint}
        </p>

        {error ? (
          <div className="alert-banner" role="alert">
            {error}
          </div>
        ) : null}

        <div className="form-field">
          <label className="form-label" htmlFor="login-username">
            {t.login.username}
          </label>
          <input
            id="login-username"
            type="text"
            className="input"
            required
            autoComplete="username"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
            }}
          />
        </div>

        <div className="form-field">
          <label className="form-label" htmlFor="login-password">
            {t.login.password}
          </label>
          <input
            id="login-password"
            type="password"
            className="input"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
        </div>

        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? '...' : t.actions.login}
        </button>
      </form>
    </main>
  );
}
