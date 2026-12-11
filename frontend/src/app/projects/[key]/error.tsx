'use client';

import { useParams } from 'next/navigation';
import { ErrorPanel } from '@/components/work/ErrorPanel';

/** Errors inside a hub keep the project navigation on screen. */
export default function ProjectError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const params = useParams<{ key: string }>();
  return <ErrorPanel error={error} reset={reset} homeHref={params?.key ? `/projects/${params.key}` : '/'} />;
}
