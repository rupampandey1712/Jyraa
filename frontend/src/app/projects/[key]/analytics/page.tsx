'use client';

import AnalyticsPage from '@/app/analytics/page';
import { HubHeader } from '@/components/work/HubHeader';

/** Delivery analytics, scoped to the current project by the project context. */
export default function ProjectAnalyticsPage() {
  return (
    <>
      <HubHeader title="Analytics" />
      <div className="px-4 py-4 sm:px-6">
        <AnalyticsPage />
      </div>
    </>
  );
}
