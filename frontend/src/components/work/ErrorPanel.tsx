'use client';

import { useEffect } from 'react';
import Link from 'next/link';

/**
 * What a route shows when something in it throws. Without an error boundary a
 * single failing component blanks the whole app; this keeps the shell usable
 * and offers a retry.
 */
export function ErrorPanel({ error, reset, homeHref = '/' }: { error: Error & { digest?: string }; reset: () => void; homeHref?: string }) {
  useEffect(() => {
    console.error('[ZYRAA] Page error:', error);
  }, [error]);

  return (
    <div className="mx-auto max-w-xl px-6 py-16 text-center">
      <h1 className="text-[20px] font-semibold">Something went wrong on this page</h1>
      <p className="mt-2 text-[14px] text-[color:var(--text-secondary)]">
        The rest of ZYRAA still works. Try again, and if it keeps happening, share the message below with whoever maintains this installation.
      </p>
      <pre className="md-pre mt-4 whitespace-pre-wrap text-left text-[12px]">
        {error.message || 'Unknown error'}
        {error.digest ? `\nReference: ${error.digest}` : ''}
      </pre>
      <div className="mt-5 flex justify-center gap-2">
        <button type="button" className="button-primary h-8 px-4 text-[13px]" onClick={reset}>
          Try again
        </button>
        <Link href={homeHref} className="button-secondary inline-flex h-8 items-center px-4 text-[13px]">
          Go to {homeHref === '/' ? 'projects' : 'project summary'}
        </Link>
      </div>
    </div>
  );
}
