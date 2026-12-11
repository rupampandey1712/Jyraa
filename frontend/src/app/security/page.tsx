'use client';

import { DocumentSkeleton } from '@/components/work/Skeletons';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircleIcon, ShieldCheckIcon } from '@heroicons/react/24/outline';
import { authAPI, MfaStatus } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { errorMessage } from '@/lib/work';
import { HubHeader } from '@/components/work/HubHeader';
import { Field, MessageBar } from '@/components/work/ui';

type Step =
  | { kind: 'idle' }
  | { kind: 'scan'; secret: string; uri: string }
  | { kind: 'codes'; codes: string[] }
  | { kind: 'confirm'; action: 'disable' | 'regenerate' };

/** Group the setup key in fours so it can be typed into an app reliably. */
function grouped(secret: string) {
  return secret.match(/.{1,4}/g)?.join(' ') ?? secret;
}

function CodeInput({ value, onChange, autoFocus }: { value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  return (
    <input
      value={value}
      onChange={(event) => onChange(event.target.value.trim())}
      autoFocus={autoFocus}
      autoComplete="one-time-code"
      maxLength={11}
      placeholder="123456"
      className="ghost-input h-8 w-40 border border-[color:var(--line)] px-2 font-mono tracking-[0.2em]"
    />
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([`ZYRAA recovery codes\nEach code works once.\n\n${text}\n`], { type: 'text/plain' }));
    link.download = 'zyraa-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <div className="space-y-3">
      <MessageBar kind="info">
        Save these recovery codes somewhere safe. Each one signs you in once if you lose your authenticator. They won&apos;t be shown again.
      </MessageBar>
      <ul className="grid max-w-md grid-cols-2 gap-x-6 gap-y-1 rounded-sm border border-[color:var(--line)] bg-[color:var(--nav-bg)] px-4 py-3 font-mono text-[14px]">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => void navigator.clipboard?.writeText(text)}>
          Copy
        </button>
        <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={download}>
          Download
        </button>
        <button type="button" className="button-primary h-8 px-4 text-[13px]" onClick={onDone}>
          I&apos;ve saved them
        </button>
      </div>
    </div>
  );
}

export default function SecurityPage() {
  const { user, token, isLoading, refreshProfile } = useAuth();
  const router = useRouter();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [requiredByRedirect, setRequiredByRedirect] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus((await authAPI.mfaStatus()).data);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not load your security settings'));
    }
  }, []);

  useEffect(() => {
    if (isLoading) return;
    if (!token) {
      router.push('/login?next=/security');
      return;
    }
    setRequiredByRedirect(new URLSearchParams(window.location.search).get('required') === '1');
    void load();
  }, [isLoading, token, router, load]);

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      setError(errorMessage(caught, failure));
    } finally {
      setBusy(false);
      setCode('');
    }
  };

  const startSetup = () =>
    run(async () => {
      const { data } = await authAPI.mfaSetup();
      setStep({ kind: 'scan', secret: data.secret, uri: data.otpauth_uri });
    }, 'Could not start setup');

  const confirmSetup = () =>
    run(async () => {
      const { data } = await authAPI.mfaEnable(code);
      setStep({ kind: 'codes', codes: data.recovery_codes });
      await Promise.all([load(), refreshProfile()]);
    }, 'That code did not work');

  const confirmAction = (action: 'disable' | 'regenerate') =>
    run(async () => {
      if (action === 'disable') {
        await authAPI.mfaDisable(code);
        setStep({ kind: 'idle' });
        setNotice('Two-step verification is off.');
        await Promise.all([load(), refreshProfile()]);
      } else {
        const { data } = await authAPI.mfaNewRecoveryCodes(code);
        setStep({ kind: 'codes', codes: data.recovery_codes });
        await load();
      }
    }, 'That code did not work');

  if (isLoading || (!status && !error)) {
    return (
      <div className="px-6 py-6">
        <DocumentSkeleton label="Loading security settings" lines={5} />
      </div>
    );
  }

  const managed = status?.managed_by_identity_provider ?? false;

  return (
    <>
      <HubHeader title="Security" />
      <div className="max-w-3xl space-y-6 px-4 py-5 sm:px-6">
        {error ? <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar> : null}
        {notice ? (
          <MessageBar kind="success" onDismiss={() => setNotice(null)}>
            {notice}
          </MessageBar>
        ) : null}
        {status?.required && !status.enabled ? (
          <MessageBar kind="info">
            {requiredByRedirect ? 'Your organization requires two-step verification. ' : ''}
            Set it up below to keep using ZYRAA.
          </MessageBar>
        ) : null}

        <section>
          <h2 className="section-title">Sign-in method</h2>
          <p className="mt-1 text-[13px] text-[color:var(--text-secondary)]">
            {managed
              ? 'You sign in through your organization’s identity provider (single sign-on).'
              : `You sign in with the username ${user?.username ?? ''} and a password.`}
          </p>
        </section>

        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheckIcon className="h-5 w-5 text-[color:var(--text-secondary)]" />
            <h2 className="section-title">Two-step verification</h2>
            {status?.enabled ? (
              <span className="ado-pill inline-flex items-center gap-1">
                <CheckCircleIcon className="h-4 w-4 text-green-600" /> On
              </span>
            ) : (
              <span className="ado-pill">Off</span>
            )}
          </div>

          {managed ? (
            <p className="text-[13px] text-[color:var(--text-secondary)]">
              Two-step verification for your account is managed by your organization&apos;s identity provider.
            </p>
          ) : step.kind === 'codes' ? (
            <RecoveryCodes codes={step.codes} onDone={() => setStep({ kind: 'idle' })} />
          ) : step.kind === 'scan' ? (
            <div className="space-y-4 rounded-sm border border-[color:var(--line)] p-4">
              <ol className="list-decimal space-y-3 pl-5 text-[13px]">
                <li>
                  Open an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password…) and add an account
                  using this setup key:
                  <div className="mt-2 select-all rounded-sm bg-[color:var(--nav-bg)] px-3 py-2 font-mono text-[15px] tracking-wide">
                    {grouped(step.secret)}
                  </div>
                  <div className="mt-1 text-[12px] text-[color:var(--text-secondary)]">
                    Choose a time-based code. On a phone you can also{' '}
                    <a className="link" href={step.uri}>
                      open the key in your authenticator
                    </a>
                    .
                  </div>
                </li>
                <li>
                  Enter the 6-digit code the app shows:
                  <div className="mt-2 flex items-center gap-2">
                    <CodeInput value={code} onChange={setCode} autoFocus />
                    <button
                      type="button"
                      className="button-primary h-8 px-4 text-[13px]"
                      disabled={busy || code.length !== 6}
                      onClick={() => void confirmSetup()}
                    >
                      {busy ? 'Checking…' : 'Turn on'}
                    </button>
                    <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => setStep({ kind: 'idle' })}>
                      Cancel
                    </button>
                  </div>
                </li>
              </ol>
            </div>
          ) : step.kind === 'confirm' ? (
            <div className="space-y-3 rounded-sm border border-[color:var(--line)] p-4">
              <Field label="Enter a code from your authenticator (or a recovery code) to continue">
                <CodeInput value={code} onChange={setCode} autoFocus />
              </Field>
              <div className="flex gap-2">
                <button
                  type="button"
                  className={`${step.action === 'disable' ? 'button-danger' : 'button-primary'} h-8 px-4 text-[13px]`}
                  disabled={busy || code.length < 6}
                  onClick={() => void confirmAction(step.action)}
                >
                  {step.action === 'disable' ? 'Turn off' : 'Create new codes'}
                </button>
                <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => setStep({ kind: 'idle' })}>
                  Cancel
                </button>
              </div>
            </div>
          ) : status?.enabled ? (
            <div className="space-y-3">
              <p className="text-[13px] text-[color:var(--text-secondary)]">
                Signing in asks for a code from your authenticator app after your password.{' '}
                {status.recovery_codes_left} recovery code{status.recovery_codes_left === 1 ? '' : 's'} left.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => setStep({ kind: 'confirm', action: 'regenerate' })}>
                  New recovery codes
                </button>
                {!status.required ? (
                  <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => setStep({ kind: 'confirm', action: 'disable' })}>
                    Turn off
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-[13px] text-[color:var(--text-secondary)]">
                Protect your account with a code from an authenticator app in addition to your password.
              </p>
              <button type="button" className="button-primary h-8 px-4 text-[13px]" disabled={busy} onClick={() => void startSetup()}>
                Set up authenticator app
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
