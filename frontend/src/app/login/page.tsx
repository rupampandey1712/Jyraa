'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { authAPI, SsoConfig } from '@/lib/api';
import { BrandMark } from '@/components/BrandMark';
import { KeyIcon } from '@heroicons/react/24/outline';

/** Only same-site paths, so a crafted link cannot bounce the user elsewhere after sign-in. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  // Only a path on this site. "//host" and "/\host" both mean another site to a
  // browser, which would make the sign-in page an open redirect for phishing.
  return next && /^\/(?![\/\\])/.test(next) && !/[\u0000-\u001f]/.test(next) ? next : '/';
}

const INPUT =
  'block w-full rounded-sm border border-slate-200 bg-slate-50 px-4 py-3 text-slate-900 outline-none transition focus:border-blue-500 focus:bg-white focus:ring-4 focus:ring-blue-100';

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sso, setSso] = useState<SsoConfig | null>(null);
  const { login, verifyMfa, authError } = useAuth();
  const router = useRouter();

  useEffect(() => {
    // A failed SSO sign-in comes back here with the reason in the query string.
    const params = new URLSearchParams(window.location.search);
    const ssoError = params.get('sso_error');
    if (ssoError) setError(ssoError);
    authAPI
      .ssoConfig()
      .then((response) => setSso(response.data))
      .catch(() => setSso({ enabled: false, display_name: '', password_login: true, self_registration: false }));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);
    const outcome = await login(username, password);
    if (outcome.status === 'ok') {
      router.push(nextPath());
    } else if (outcome.status === 'mfa') {
      setMfaToken(outcome.mfaToken);
      setPassword('');
    }
    setIsLoading(false);
  };

  const handleCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaToken) return;
    setError('');
    setIsLoading(true);
    if (await verifyMfa(mfaToken, code)) {
      router.push(nextPath());
    } else {
      setCode('');
    }
    setIsLoading(false);
  };

  const startSso = () => {
    window.location.href = authAPI.ssoLoginUrl(nextPath());
  };

  const passwordLogin = sso?.password_login ?? true;
  const message = error || authError;

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10 sm:px-6">
      <div className="grid w-full max-w-5xl overflow-hidden rounded-md border border-[color:var(--line)] bg-[color:var(--surface)] shadow-[var(--elevation-16)] xl:grid-cols-[1.1fr_0.9fr]">
        <section className="relative hidden overflow-hidden bg-[#201f1e] px-10 py-12 text-white xl:flex xl:flex-col xl:justify-between">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,_rgba(0,120,212,0.35),_transparent_45%),radial-gradient(circle_at_bottom_right,_rgba(0,120,212,0.15),_transparent_40%)]" />
          <div className="relative">
            <BrandMark compact className="text-white" />
            <h1 className="mt-8 max-w-md text-[32px] font-semibold leading-10">
              Keep projects moving without losing the thread.
            </h1>
            <p className="mt-5 max-w-md text-base leading-7 text-slate-300">
              Sign in to track issues, organize boards, and keep your team aligned in one place.
            </p>
          </div>

          <div className="relative grid grid-cols-2 gap-4 text-sm text-slate-200">
            <div className="rounded-sm border border-white/10 bg-white/5 p-4">
              <p className="text-base font-semibold text-white">Backlogs &amp; sprints</p>
              <p className="mt-1 text-slate-300">Epics, features, stories and tasks in one ordered backlog</p>
            </div>
            <div className="rounded-sm border border-white/10 bg-white/5 p-4">
              <p className="text-base font-semibold text-white">Boards &amp; wiki</p>
              <p className="mt-1 text-slate-300">Kanban boards, taskboards and project documentation</p>
            </div>
          </div>
        </section>

        <section className="px-6 py-10 sm:px-10 sm:py-12">
          <div className="mx-auto w-full max-w-md">
            <div className="flex items-center gap-4">
              <BrandMark showWordmark={false} />
              <div>
                <p className="eyebrow">
                  Welcome back
                </p>
                <h2 className="mt-1 text-[24px] font-semibold leading-8 text-slate-950">
                  Sign in to ZYRAA
                </h2>
              </div>
            </div>

            <p className="mt-6 text-sm leading-6 text-slate-600">
              Use your account to open boards, manage project health, and keep delivery on track.
            </p>

            <div className="mt-8 rounded border border-slate-200 bg-white p-6 shadow-[var(--elevation-4)] sm:p-8">
              {message && (
                <div className="mb-5 rounded-sm border border-red-200 bg-red-50 px-4 py-3" role="alert">
                  <p className="text-sm font-medium text-red-700">{message}</p>
                </div>
              )}

              {mfaToken ? (
                <form className="space-y-5" onSubmit={handleCode}>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">Verify it&apos;s you</p>
                    <p className="mt-1 text-sm leading-6 text-slate-600">
                      Enter the 6-digit code from your authenticator app. Lost your phone? Use one of your recovery codes instead.
                    </p>
                  </div>
                  <div>
                    <label htmlFor="code" className="block text-sm font-medium text-slate-700">
                      Code
                    </label>
                    <input
                      id="code"
                      name="code"
                      required
                      autoFocus
                      autoComplete="one-time-code"
                      inputMode="text"
                      maxLength={11}
                      value={code}
                      onChange={(e) => setCode(e.target.value.trim())}
                      className={`${INPUT} mt-2 font-mono tracking-[0.3em]`}
                      placeholder="123456"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isLoading || code.length < 6}
                    className="button-primary inline-flex w-full items-center justify-center rounded-sm px-4 py-3 text-sm font-semibold disabled:cursor-not-allowed"
                  >
                    {isLoading ? 'Verifying...' : 'Verify'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMfaToken(null);
                      setCode('');
                      setError('');
                    }}
                    className="w-full text-center text-sm font-medium text-slate-600 hover:text-slate-900"
                  >
                    Use a different account
                  </button>
                </form>
              ) : (
                <>
                  {sso?.enabled ? (
                    <button
                      type="button"
                      onClick={startSso}
                      className="inline-flex w-full items-center justify-center gap-3 rounded-sm border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 transition hover:bg-slate-50"
                    >
                      {/microsoft|entra|azure/i.test(sso.display_name) ? (
                      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 21 21">
                        <rect x="1" y="1" width="9" height="9" fill="#f25022" />
                        <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
                        <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
                        <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
                      </svg>
                      ) : (
                        <KeyIcon aria-hidden="true" className="h-4 w-4 text-slate-500" />
                      )}
                      Sign in with {sso.display_name || 'single sign-on'}
                    </button>
                  ) : null}

                  {sso?.enabled && passwordLogin ? (
                    <div className="my-6 flex items-center gap-4 text-xs text-slate-400">
                      <div className="h-px flex-1 bg-slate-200" />
                      <span>Or</span>
                      <div className="h-px flex-1 bg-slate-200" />
                    </div>
                  ) : null}

                  {passwordLogin ? (
                    <form className="space-y-5" onSubmit={handleSubmit}>
                      <div>
                        <label htmlFor="username" className="block text-sm font-medium text-slate-700">
                          Username
                        </label>
                        <input
                          id="username"
                          name="username"
                          type="text"
                          required
                          autoComplete="username"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          className={`${INPUT} mt-2`}
                          placeholder="Enter your username"
                        />
                      </div>

                      <div>
                        <label htmlFor="password" className="block text-sm font-medium text-slate-700">
                          Password
                        </label>
                        <input
                          id="password"
                          name="password"
                          type="password"
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className={`${INPUT} mt-2`}
                          placeholder="Enter your password"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={isLoading}
                        className="button-primary inline-flex w-full items-center justify-center rounded-sm px-4 py-3 text-sm font-semibold disabled:cursor-not-allowed"
                      >
                        {isLoading ? 'Signing in...' : 'Sign in'}
                      </button>
                    </form>
                  ) : (
                    <details className="mt-6 text-sm text-slate-500">
                      <summary className="cursor-pointer">Administrator sign-in</summary>
                      <form className="mt-4 space-y-4" onSubmit={handleSubmit}>
                        <input aria-label="Username" required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} className={INPUT} placeholder="Username" />
                        <input aria-label="Password" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} placeholder="Password" />
                        <button type="submit" disabled={isLoading} className="button-primary inline-flex w-full items-center justify-center rounded-sm px-4 py-3 text-sm font-semibold">
                          {isLoading ? 'Signing in...' : 'Sign in'}
                        </button>
                      </form>
                    </details>
                  )}
                </>
              )}

              {passwordLogin && sso?.self_registration && !mfaToken ? (
              <p className="mt-6 text-center text-sm text-slate-600">
                Don&apos;t have an account?{' '}
                <Link href="/register" className="font-semibold text-blue-600 transition hover:text-blue-500">
                  Sign up here
                </Link>
              </p>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
