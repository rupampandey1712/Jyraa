'use client';

import { useParams, useRouter } from 'next/navigation';
import { useProject } from '@/components/work/ProjectContext';
import { WorkItemForm } from '@/components/work/WorkItemForm';
import { EmptyState } from '@/components/work/ui';

export default function WorkItemPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { projectKey } = useProject();
  const id = Number(params?.id);

  if (!Number.isInteger(id) || id <= 0) {
    return <EmptyState title="That isn't a work item ID" />;
  }

  return (
    <WorkItemForm
      key={id}
      itemId={id}
      variant="page"
      onDeleted={() => router.push(`/projects/${projectKey}/workitems`)}
      onCreateChild={(parent, type) =>
        router.push(`/projects/${projectKey}/workitems/new?type=${encodeURIComponent(type)}&parent=${parent.id}`)
      }
    />
  );
}
