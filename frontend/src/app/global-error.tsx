'use client';

/** Last resort when the root layout itself fails; it must render its own <html>. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'Segoe UI, system-ui, sans-serif', padding: 48, textAlign: 'center' }}>
        <h1 style={{ fontSize: 20 }}>ZYRAA could not load</h1>
        <p style={{ color: '#605e5c' }}>{error.message || 'Unknown error'}</p>
        <button type="button" onClick={reset} style={{ marginTop: 16, padding: '6px 16px' }}>
          Try again
        </button>
      </body>
    </html>
  );
}
