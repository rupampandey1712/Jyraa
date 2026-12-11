'use client';

import { toast } from '@/lib/toast';
import { Bone } from '@/components/work/Skeletons';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { PencilIcon } from '@heroicons/react/24/outline';
import { ProjectSummary, STATE_COLOR, WORK_ITEM_TYPES, WorkItemState, errorMessage, formatDate, relativeTime, workAPI } from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader, NewWorkItemMenu } from '@/components/work/HubHeader';
import { Markdown, MarkdownEditor } from '@/components/work/Markdown';
import { WorkItemDialog, WorkItemDialogTarget } from '@/components/work/WorkItemForm';
import { Avatar, MessageBar, PersonLabel, StateLabel, TypeIcon } from '@/components/work/ui';

const STATE_ORDER: WorkItemState[] = ['New', 'Active', 'Resolved', 'Closed', 'Removed'];

function Tile({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-[12px] font-semibold text-[color:var(--text-secondary)]">{label}</div>
      <div className="mt-1 text-[28px] font-semibold leading-9">{value}</div>
      {hint ? <div className="text-[12px] text-[color:var(--text-secondary)]">{hint}</div> : null}
    </div>
  );
}

export default function ProjectSummaryPage() {
  const { projectKey, project, reloadProject } = useProject();
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingAbout, setEditingAbout] = useState(false);
  const [about, setAbout] = useState('');
  const [dialog, setDialog] = useState<WorkItemDialogTarget>(null);

  const load = useCallback(() => {
    workAPI
      .summary(projectKey)
      .then(setSummary)
      .catch((caught) => setError(errorMessage(caught, 'Could not load the project summary')));
  }, [projectKey]);

  useEffect(load, [load]);

  const saveAbout = async () => {
    try {
      await workAPI.updateProject(projectKey, { description: about });
      await reloadProject();
      setEditingAbout(false);
      toast('Project description saved');
    } catch (caught) {
      setError(errorMessage(caught, 'Could not save the description'));
    }
  };

  const sprint = summary?.current_sprint;

  return (
    <>
      <HubHeader
        title={project?.name ?? projectKey}
        titleAddon={<span className="ado-pill">{projectKey}</span>}
        actions={<NewWorkItemMenu primary onPick={(type) => setDialog({ defaults: { type } })} />}
      />
      <div className="px-4 py-5 sm:px-6">
        {error ? (
          <div className="mb-4">
            <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-5">
            <section className="card p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-[16px] font-semibold">About this project</h2>
                {project?.can_admin && !editingAbout ? (
                  <button
                    type="button"
                    className="command-button"
                    onClick={() => {
                      setAbout(project?.description ?? '');
                      setEditingAbout(true);
                    }}
                  >
                    <PencilIcon className="h-4 w-4" /> Edit
                  </button>
                ) : null}
              </div>
              {editingAbout ? (
                <>
                  <MarkdownEditor value={about} onChange={setAbout} projectKey={projectKey} placeholder="Goals, stakeholders, links to environments, how the team works…" />
                  <div className="mt-2 flex justify-end gap-2">
                    <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => setEditingAbout(false)}>
                      Cancel
                    </button>
                    <button type="button" className="button-primary h-8 px-3 text-[13px]" onClick={() => void saveAbout()}>
                      Save
                    </button>
                  </div>
                </>
              ) : (
                <Markdown
                  source={project?.description}
                  projectKey={projectKey}
                  emptyText="No description yet. Describe the project's goals, stakeholders and links so everyone has the context."
                />
              )}
              <div className="mt-4 flex flex-wrap gap-4 border-t border-[color:var(--line)] pt-3 text-[12px] text-[color:var(--text-secondary)]">
                <span>
                  Lead: <span className="text-[color:var(--text-primary)]">{project?.lead?.display_name ?? '—'}</span>
                </span>
                <span>Created {formatDate(project?.created_at)}</span>
                <span>Process: Agile</span>
              </div>
            </section>

            {!summary ? (
              <div role="status" aria-label="Loading project stats" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="rounded border border-[color:var(--line)] p-4">
                    <Bone className="h-3 w-20" />
                    <Bone className="mt-3 h-7 w-12" />
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Tile label="Work items" value={summary.total} />
                  <Tile label="Active" value={summary.active} />
                  <Tile label="Created" value={summary.created_last_7_days} hint="Last 7 days" />
                  <Tile label="Completed" value={summary.completed_last_7_days} hint="Last 7 days" />
                </div>

                <section className="card p-5">
                  <h2 className="mb-3 text-[16px] font-semibold">Work by type and state</h2>
                  {summary.total === 0 ? (
                    <p className="text-[13px] text-[color:var(--text-secondary)]">
                      No work yet. Start with an Epic for each major goal, then break it into Features and User Stories in{' '}
                      <Link href={`/projects/${projectKey}/backlogs`} className="link">
                        Backlogs
                      </Link>
                      .
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {WORK_ITEM_TYPES.filter((type) => summary.by_type[type]).map((type) => {
                        const counts = summary.by_type[type] ?? {};
                        const total = Object.values(counts).reduce((sum, value) => sum + (value ?? 0), 0);
                        return (
                          <div key={type}>
                            <div className="mb-1 flex items-center gap-2 text-[13px]">
                              <TypeIcon type={type} />
                              <span className="font-semibold">{type}</span>
                              <span className="text-[color:var(--text-secondary)]">{total}</span>
                              <span className="ml-auto flex flex-wrap gap-3 text-[12px] text-[color:var(--text-secondary)]">
                                {STATE_ORDER.filter((state) => counts[state]).map((state) => (
                                  <span key={state}>
                                    {state} {counts[state]}
                                  </span>
                                ))}
                              </span>
                            </div>
                            <div className="flex h-2 overflow-hidden rounded-sm bg-[color:var(--neutral-6)]" role="img" aria-label={`${type} by state`}>
                              {STATE_ORDER.filter((state) => counts[state]).map((state) => (
                                <span
                                  key={state}
                                  style={{
                                    width: `${((counts[state] ?? 0) / total) * 100}%`,
                                    background: state === 'Removed' ? '#c8c6c4' : STATE_COLOR[state],
                                  }}
                                  title={`${state}: ${counts[state]}`}
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="card">
                  <div className="flex items-center justify-between px-5 pb-2 pt-4">
                    <h2 className="text-[16px] font-semibold">Recently updated</h2>
                    <Link href={`/projects/${projectKey}/workitems`} className="link text-[13px]">
                      View all work items
                    </Link>
                  </div>
                  {summary.recent.length === 0 ? (
                    <p className="px-5 pb-4 text-[13px] text-[color:var(--text-secondary)]">Nothing has changed yet.</p>
                  ) : (
                    <table className="ado-table">
                      <tbody>
                        {summary.recent.map((item) => (
                          <tr key={item.id} className="cursor-pointer" onClick={() => setDialog({ id: item.id })}>
                            <td className="w-16 text-[color:var(--text-secondary)]">{item.id}</td>
                            <td>
                              <span className="flex min-w-0 items-center gap-2">
                                <TypeIcon type={item.type} />
                                <span className="truncate">{item.title}</span>
                              </span>
                            </td>
                            <td className="hidden w-28 sm:table-cell">
                              <StateLabel state={item.state} />
                            </td>
                            <td className="hidden w-44 md:table-cell">
                              <PersonLabel person={item.assigned_to} size={18} />
                            </td>
                            <td className="w-28 whitespace-nowrap text-[color:var(--text-secondary)]">{relativeTime(item.changed_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              </>
            )}
          </div>

          <div className="space-y-5">
            <section className="card p-5">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-[16px] font-semibold">Current sprint</h2>
                <Link href={`/projects/${projectKey}/sprints`} className="link text-[13px]">
                  Open
                </Link>
              </div>
              {!summary ? null : sprint ? (
                <>
                  <div className="text-[14px] font-semibold">{sprint.name}</div>
                  <div className="text-[12px] text-[color:var(--text-secondary)]">
                    {formatDate(sprint.start_date, { month: 'short', day: 'numeric' })} – {formatDate(sprint.end_date, { month: 'short', day: 'numeric' })} ·{' '}
                    {sprint.timeframe === 'current' ? `${sprint.working_days_left} working days left` : sprint.timeframe === 'future' ? 'Upcoming' : 'Finished'}
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div>
                      <div className="text-[20px] font-semibold">{sprint.item_count}</div>
                      <div className="text-[11px] text-[color:var(--text-secondary)]">Items</div>
                    </div>
                    <div>
                      <div className="text-[20px] font-semibold">{sprint.completed_count}</div>
                      <div className="text-[11px] text-[color:var(--text-secondary)]">Completed</div>
                    </div>
                    <div>
                      <div className="text-[20px] font-semibold">{sprint.remaining_work}h</div>
                      <div className="text-[11px] text-[color:var(--text-secondary)]">Remaining</div>
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-[13px] text-[color:var(--text-secondary)]">
                  No dated sprints. Add one in{' '}
                  <Link href={`/projects/${projectKey}/settings?tab=iterations`} className="link">
                    Project settings
                  </Link>
                  .
                </p>
              )}
            </section>

            <section className="card p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-[16px] font-semibold">Members {summary ? `(${summary.members.length})` : ''}</h2>
                {project?.can_admin ? (
                  <Link href={`/projects/${projectKey}/settings?tab=members`} className="link text-[13px]">
                    Manage
                  </Link>
                ) : null}
              </div>
              <ul className="space-y-2">
                {summary?.members.map((member) => (
                  <li key={member.user.user_id} className="flex items-center gap-2 text-[13px]">
                    <Avatar person={member.user} size={28} />
                    <span className="min-w-0 flex-1 truncate">{member.user.display_name}</span>
                    <span className="text-[12px] capitalize text-[color:var(--text-secondary)]">{member.is_lead ? 'Lead' : member.role}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      </div>
      <WorkItemDialog target={dialog} onClose={() => setDialog(null)} onChanged={load} />
    </>
  );
}
