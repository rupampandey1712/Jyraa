'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { WORK_ITEM_TYPES, WorkItemType, workAPI } from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { NewItemDefaults, WorkItemForm } from '@/components/work/WorkItemForm';
import { Spinner } from '@/components/work/ui';

/** /workitems/new?type=Task&parent=12 — a full-page form for a new item. */
export default function NewWorkItemPage() {
  const router = useRouter();
  const { projectKey } = useProject();
  const [defaults, setDefaults] = useState<NewItemDefaults | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requested = params.get('type') as WorkItemType | null;
    const type = requested && WORK_ITEM_TYPES.includes(requested) ? requested : 'User Story';
    const parentId = Number(params.get('parent'));
    if (parentId) {
      workAPI
        .item(parentId)
        .then((parent) => setDefaults({ type, parent_id: parent.id, iteration_id: parent.iteration_id, area_id: parent.area_id }))
        .catch(() => setDefaults({ type }));
    } else {
      setDefaults({ type });
    }
  }, []);

  if (!defaults) return <div className="px-6"><Spinner label="Preparing form" /></div>;

  return (
    <WorkItemForm
      itemId={null}
      defaults={defaults}
      variant="page"
      onSaved={(item) => router.replace(`/projects/${projectKey}/workitems/${item.id}`)}
    />
  );
}
