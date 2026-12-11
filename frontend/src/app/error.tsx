'use client';

import { ErrorPanel } from '@/components/work/ErrorPanel';

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorPanel error={error} reset={reset} />;
}
