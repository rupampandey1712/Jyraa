'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { errorMessage, workAPI } from '@/lib/work';
import { EmptyState, Spinner } from '@/components/work/ui';

/** Old /issues/:id links open the work item inside its project. */
export default function LegacyIssueRoute() {
  const params = useParams<{ issueId: string }>();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    workAPI
      .item(Number(params?.issueId))
      .then((item) => router.replace(`/projects/${item.project_key}/workitems/${item.id}`))
      .catch((caught) => setError(errorMessage(caught, 'Work item not found')));
  }, [params, router]);
  return error ? <EmptyState title="Work item not found">{error}</EmptyState> : <div className="px-6"><Spinner label="Opening work item" /></div>;
}
