'use client';

import DashboardsPage from '@/app/dashboards/page';
import { HubHeader } from '@/components/work/HubHeader';

/** Dashboards, with new gadgets scoped to the current project by default. */
export default function ProjectDashboardsPage() {
  return (
    <>
      <HubHeader title="Dashboards" />
      <div className="px-4 py-4 sm:px-6">
        <DashboardsPage />
      </div>
    </>
  );
}
