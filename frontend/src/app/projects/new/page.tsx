'use client';

import { useRouter } from 'next/navigation';
import { HubHeader } from '@/components/work/HubHeader';
import { NewProjectForm } from '@/components/work/NewProjectDialog';
import { EmptyState } from '@/components/work/ui';
import { useAuth } from '@/lib/auth-context';

export default function CreateProjectPage() {
  const router = useRouter();
  const { user } = useAuth();
  if (user && !user.can_create_projects) {
    return (
      <>
        <HubHeader title="Create new project" />
        <EmptyState title="Only organization administrators can create projects">
          Ask an administrator to create the project and add you to it.
        </EmptyState>
      </>
    );
  }
  return (
    <>
      <HubHeader title="Create new project" />
      <div className="max-w-xl px-4 py-5 sm:px-6">
        <NewProjectForm onCreated={(key) => router.push(`/projects/${key}`)} onCancel={() => router.push('/')} />
      </div>
    </>
  );
}
