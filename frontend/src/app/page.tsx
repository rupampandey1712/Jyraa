'use client';

import { CardsSkeleton, GridSkeleton } from '@/components/work/Skeletons';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PlusIcon } from '@heroicons/react/24/outline';
import { useAuth } from '@/lib/auth-context';
import { OrgProject, WorkItem, avatarColor, errorMessage, relativeTime, workAPI } from '@/lib/work';
import { HubHeader, Pivot } from '@/components/work/HubHeader';
import { NewProjectDialog } from '@/components/work/NewProjectDialog';
import { EmptyState, MessageBar, StateLabel, TypeIcon } from '@/components/work/ui';

type Tab = 'projects' | 'mywork';

/** Strip markdown punctuation for a one-line card preview. */
function plainText(markdown: string | null): string {
  return (markdown ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Line-level markers (headings, quotes, list bullets, checkboxes) start a line.
    .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '')
    // Inline emphasis and code marks; hyphens inside words are left alone.
    .replace(/[*_`~]+/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function ProjectCard({ project }: { project: OrgProject }) {
  return (
    <Link href={`/projects/${project.project_key}`} className="card interactive-card flex flex-col p-4">
      <div className="flex items-center gap-3">
        <span className="project-tile h-10 w-10 text-[18px]" style={{ background: avatarColor(project.project_key) }}>
          {project.name.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0">
          <div className="truncate text-[15px] font-semibold">{project.name}</div>
          <div className="text-[12px] text-[color:var(--text-secondary)]">
            {project.project_key}
            {project.is_archived ? ' · Archived' : ''}
          </div>
        </div>
      </div>
      <p className="mt-3 line-clamp-2 min-h-[36px] text-[13px] text-[color:var(--text-secondary)]">{plainText(project.description) || 'No description'}</p>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-[color:var(--line)] pt-2 text-[12px] text-[color:var(--text-secondary)]">
        <span>
          <span className="font-semibold text-[color:var(--text-primary)]">{project.open_count}</span> open of {project.work_item_count}
        </span>
        <span>{project.member_count} member{project.member_count === 1 ? '' : 's'}</span>
        <span className="ml-auto">Updated {relativeTime(project.last_changed)}</span>
      </div>
    </Link>
  );
}

export default function OrganizationHome() {
  const { token, user } = useAuth();
  const canCreate = Boolean(user?.can_create_projects);
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('projects');
  const [projects, setProjects] = useState<OrgProject[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [myWork, setMyWork] = useState<WorkItem[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    if (!token) {
      router.push('/login');
      return;
    }
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) setFilter(q);
    workAPI
      .projects()
      .then(setProjects)
      .catch((caught) => setError(errorMessage(caught, 'Could not load projects')));
  }, [token, router]);

  useEffect(() => {
    if (tab !== 'mywork' || !projects || myWork) return;
    Promise.all(projects.filter((project) => !project.is_archived).map((project) => workAPI.items(project.project_key, { assigned_to: '@me' }).catch(() => [] as WorkItem[])))
      .then((lists) =>
        setMyWork(
          lists
            .flat()
            .filter((item) => item.state !== 'Closed' && item.state !== 'Removed')
            .sort((a, b) => b.changed_at.localeCompare(a.changed_at)),
        ),
      )
      .catch((caught) => setError(errorMessage(caught, 'Could not load your work')));
  }, [tab, projects, myWork]);

  const visible = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return (projects ?? [])
      .filter((project) => showArchived || !project.is_archived)
      .filter((project) => !term || `${project.name} ${project.project_key} ${project.description ?? ''}`.toLowerCase().includes(term));
  }, [projects, filter, showArchived]);

  const archivedCount = (projects ?? []).filter((project) => project.is_archived).length;

  return (
    <>
      <HubHeader
        title={user ? `Welcome, ${user.display_name.split(' ')[0]}` : 'ZYRAA'}
        actions={
          canCreate ? (
            <button type="button" className="button-primary inline-flex h-8 items-center gap-1 px-3 text-[13px]" onClick={() => setCreating(true)}>
              <PlusIcon className="h-4 w-4" /> New project
            </button>
          ) : null
        }
        pivots={
          <>
            <Pivot selected={tab === 'projects'} onClick={() => setTab('projects')}>
              Projects
            </Pivot>
            <Pivot selected={tab === 'mywork'} onClick={() => setTab('mywork')}>
              My work items
            </Pivot>
          </>
        }
      />
      <div className="px-4 py-5 sm:px-6">
        {error ? (
          <div className="mb-4">
            <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
          </div>
        ) : null}

        {tab === 'projects' ? (
          !projects ? (
            <CardsSkeleton label="Loading projects" />
          ) : projects.length === 0 && !canCreate ? (
            <EmptyState title="No projects yet">
              Projects appear here once a project administrator adds you as a member.
            </EmptyState>
          ) : projects.length === 0 ? (
            <EmptyState
              title="Create your first project"
              action={
                <button type="button" className="button-primary h-8 px-4 text-[13px]" onClick={() => setCreating(true)}>
                  New project
                </button>
              }
            >
              A project holds your backlog, boards, sprints, queries and wiki. Projects other people created appear here once they add you as a member.
            </EmptyState>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter projects" className="h-8 w-64 px-2 text-[13px]" aria-label="Filter projects" />
                {archivedCount ? (
                  <label className="inline-flex items-center gap-1.5 text-[13px]">
                    <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
                    Show archived ({archivedCount})
                  </label>
                ) : null}
              </div>
              {visible.length === 0 ? (
                <p className="text-[13px] text-[color:var(--text-secondary)]">No projects match “{filter}”.</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                  {visible.map((project) => (
                    <ProjectCard key={project.project_id} project={project} />
                  ))}
                </div>
              )}
            </>
          )
        ) : !myWork ? (
          <GridSkeleton label="Gathering your work across projects" rows={5} columns={3} />
        ) : myWork.length === 0 ? (
          <EmptyState title="Nothing assigned to you">Open work assigned to you in any project shows up here.</EmptyState>
        ) : (
          <table className="ado-table">
            <thead>
              <tr>
                <th>ID</th>
                <th className="w-full">Title</th>
                <th>Project</th>
                <th>State</th>
                <th>Changed</th>
              </tr>
            </thead>
            <tbody>
              {myWork.map((item) => (
                <tr key={item.id} className="cursor-pointer" onClick={() => router.push(`/projects/${item.project_key}/workitems/${item.id}`)}>
                  <td className="text-[color:var(--text-secondary)]">{item.id}</td>
                  <td className="max-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <TypeIcon type={item.type} />
                      <span className="truncate">{item.title}</span>
                    </span>
                  </td>
                  <td className="whitespace-nowrap">{item.project_key}</td>
                  <td>
                    <StateLabel state={item.state} />
                  </td>
                  <td className="whitespace-nowrap text-[color:var(--text-secondary)]">{relativeTime(item.changed_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {creating ? <NewProjectDialog onClose={() => setCreating(false)} onCreated={(key) => router.push(`/projects/${key}`)} /> : null}
    </>
  );
}
