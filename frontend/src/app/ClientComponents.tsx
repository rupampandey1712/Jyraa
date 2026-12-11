'use client';

import { AppFrame } from '@/app/AppFrame';
import { Toaster } from '@/components/Toaster';

export function ClientComponents({ children }: { children: React.ReactNode }) {
  return (
    <>
      <AppFrame>{children}</AppFrame>
      <Toaster />
    </>
  );
}
