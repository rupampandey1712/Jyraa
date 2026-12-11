'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/work/ui';

/** Client redirect for routes the project-scoped hubs replaced. */
export function Redirect({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(to);
  }, [router, to]);
  return (
    <div className="px-6">
      <Spinner label="Redirecting" />
    </div>
  );
}
