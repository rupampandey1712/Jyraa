'use client';

import { toast } from '@/lib/toast';
import { BoardSkeleton } from '@/components/work/Skeletons';
import { DragEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import Link from 'next/link';
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from '@heroicons/react/24/outline';
import {
  ACTIVITIES,
  Capacity,
  IterationNode,
  WorkItem,
  WorkItemState,
  errorMessage,
  formatDate,
  isDone,
  sprintIterations,
  workAPI,
} from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader, Pivot } from '@/components/work/HubHeader';
import { EMPTY_FILTERS, FilterBar, ItemFilters, matchesFilters } from '@/components/work/Filters';
import { WorkItemDialog, WorkItemDialogTarget } from '@/components/work/WorkItemForm';
import { EmptyState, Menu, MessageBar, PersonLabel, Spinner, StateDot, StateLabel, TypeIcon, typeStripe } from '@/components/work/ui';

type Tab = 'taskboard' | 'backlog' | 'capacity';
const TASK_COLUMNS: WorkItemState[] = ['New', 'Active', 'Closed'];
const SPRINT_KEY = 'zyraa.sprint.selected';

function Bar({ value, max, over }: { value: number; max: number; over?: boolean }) {
  const ratio = max > 0 ? Math.min(value / max, 1) : value > 0 ? 1 : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-sm bg-[color:var(--neutral-8)]">
      <div className="h-full" style={{ width: `${ratio * 100}%`, background: over ? 'var(--status-error)' : '#339933' }} />
    </div>
  );
}

function WorkDetails({ capacity, tasks }: { capacity: Capacity | null; tasks: WorkItem[] }) {
  if (!capacity) return null;
  const remaining = tasks.filter((task) => !isDone(task.state)).reduce((sum, task) => sum + (task.remaining_work ?? 0), 0);
  const over = remaining > capacity.total_capacity && capacity.total_capacity > 0;
  return (
    <aside className="w-full shrink-0 border-l border-[color:var(--line)] bg-[color:var(--surface-alt)] px-4 py-3 xl:w-[280px]">
      <h2 className="section-title mb-2">Work details</h2>
      <div className="mb-4">
        <div className="mb-1 flex justify-between text-[12px]">
          <span className="font-semibold">Work</span>
          <span className={over ? 'text-[color:var(--status-error)]' : 'text-[color:var(--text-secondary)]'}>
            {remaining}h of {capacity.total_capacity}h
          </span>
        </div>
        <Bar value={remaining} max={capacity.total_capacity} over={over} />
        {capacity.total_capacity === 0 ? (
          <p className="mt-1 text-[11px] text-[color:var(--text-secondary)]">Set capacity on the Capacity tab to see who is over-allocated.</p>
        ) : null}
      </div>
      {capacity.by_activity.length ? (
        <div className="mb-4">
          <div className="mb-1 text-[12px] font-semibold text-[color:var(--text-secondary)]">By activity</div>
          <ul className="space-y-2">
            {capacity.by_activity.map((row) => (
              <li key={row.activity}>
                <div className="flex justify-between text-[12px]">
                  <span>{row.activity}</span>
                  <span className={row.assigned_work > row.capacity && row.capacity > 0 ? 'text-[color:var(--status-error)]' : 'text-[color:var(--text-secondary)]'}>
                    {row.assigned_work}h / {row.capacity}h
                  </span>
                </div>
                <Bar value={row.assigned_work} max={row.capacity} over={row.assigned_work > row.capacity && row.capacity > 0} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>
        <div className="mb-1 text-[12px] font-semibold text-[color:var(--text-secondary)]">By person</div>
        <ul className="space-y-2">
          {capacity.members
            .filter((member) => member.capacity || member.assigned_work)
            .map((member) => (
              <li key={member.user.user_id}>
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <PersonLabel person={member.user} size={16} />
                  <span className={member.assigned_work > member.capacity ? 'shrink-0 text-[color:var(--status-error)]' : 'shrink-0 text-[color:var(--text-secondary)]'}>
                    {member.assigned_work}h / {member.capacity}h
                  </span>
                </div>
                <Bar value={member.assigned_work} max={member.capacity} over={member.assigned_work > member.capacity} />
              </li>
            ))}
          {capacity.unassigned_work ? (
            <li className="text-[12px] text-[color:var(--text-secondary)]">Unassigned: {capacity.unassigned_work}h</li>
          ) : null}
        </ul>
      </div>
    </aside>
  );
}

function TaskCard({
  task,
  onOpen,
  onDragStart,
  onRemaining,
}: {
  task: WorkItem;
  onOpen: () => void;
  onDragStart: (event: DragEvent) => void;
  onRemaining: (value: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(task.remaining_work === null ? '' : String(task.remaining_work));
  useEffect(() => setValue(task.remaining_work === null ? '' : String(task.remaining_work)), [task.remaining_work]);
  return (
    <div draggable onDragStart={onDragStart} className="wi-card px-2.5 py-2" style={typeStripe('Task')}>
      <button type="button" onClick={onOpen} className="block w-full text-left text-[13px] leading-[18px]">
        <span className="mr-1 font-semibold">{task.id}</span>
        <span className={`hover:underline ${isDone(task.state) ? 'text-[color:var(--text-disabled)]' : ''}`}>{task.title}</span>
      </button>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
        <PersonLabel person={task.assigned_to} size={16} />
        {editing ? (
          <input
            autoFocus
            type="number"
            min={0}
            step="any"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onBlur={() => {
              setEditing(false);
              const parsed = value.trim() === '' ? null : Number(value);
              if (parsed !== task.remaining_work) onRemaining(parsed);
            }}
            onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
            className="h-6 w-14 px-1 text-right text-[12px]"
            aria-label="Remaining work"
          />
        ) : (
          <button type="button" onClick={() => setEditing(true)} className="field-button shrink-0 px-1 text-[12px]" title="Remaining work (hours)">
            {task.remaining_work ?? '–'}h
          </button>
        )}
      </div>
    </div>
  );
}

export default function SprintsPage() {
  const { projectKey, iterations, people } = useProject();
  const sprints = useMemo(() => sprintIterations(iterations), [iterations]);
  const [sprintId, setSprintId] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>('taskboard');
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [capacity, setCapacity] = useState<Capacity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ItemFilters>(EMPTY_FILTERS);
  const [dialog, setDialog] = useState<WorkItemDialogTarget>(null);
  const [dragging, setDragging] = useState<WorkItem | null>(null);
  const [collapsedRows, setCollapsedRows] = useState<Set<number>>(new Set());
  const [newStory, setNewStory] = useState('');
  const [capacityDraft, setCapacityDraft] = useState<Record<number, { activity: string; per_day: string; days_off: string }>>({});
  const [savingCapacity, setSavingCapacity] = useState(false);

  useEffect(() => {
    if (sprintId !== null || sprints.length === 0) return;
    let saved: number | null = null;
    try {
      saved = Number(window.localStorage.getItem(`${SPRINT_KEY}.${projectKey}`)) || null;
    } catch {
      saved = null;
    }
    const pick = sprints.find((sprint) => sprint.id === saved) ?? sprints.find((sprint) => sprint.is_current) ?? sprints.find((sprint) => sprint.timeframe === 'future') ?? sprints[sprints.length - 1];
    setSprintId(pick.id);
  }, [sprints, sprintId, projectKey]);

  const selectSprint = (id: number) => {
    setSprintId(id);
    try {
      window.localStorage.setItem(`${SPRINT_KEY}.${projectKey}`, String(id));
    } catch {
      // Not persisted.
    }
  };

  const sprint: IterationNode | undefined = sprints.find((entry) => entry.id === sprintId);

  const load = useCallback(() => {
    workAPI
      .items(projectKey)
      .then(setItems)
      .catch((caught) => setError(errorMessage(caught, 'Could not load the sprint')));
  }, [projectKey]);

  const loadCapacity = useCallback(() => {
    if (!sprintId) return;
    workAPI
      .capacity(sprintId)
      .then((data) => {
        setCapacity(data);
        setCapacityDraft(
          Object.fromEntries(
            data.members.map((member) => [
              member.user.user_id,
              { activity: member.activity ?? '', per_day: member.capacity_per_day ? String(member.capacity_per_day) : '', days_off: member.days_off ? String(member.days_off) : '' },
            ]),
          ),
        );
      })
      .catch((caught) => setError(errorMessage(caught, 'Could not load capacity')));
  }, [sprintId]);

  useEffect(load, [load]);
  useEffect(loadCapacity, [loadCapacity]);
  useAutoRefresh(() => {
    load();
    loadCapacity();
  }, 30000, dragging !== null);

  const refresh = () => {
    load();
    loadCapacity();
  };

  const byId = useMemo(() => new Map((items ?? []).map((item) => [item.id, item])), [items]);
  const sprintItems = useMemo(() => (items ?? []).filter((item) => item.iteration_id === sprintId && item.state !== 'Removed'), [items, sprintId]);
  const tasks = useMemo(() => sprintItems.filter((item) => item.type === 'Task'), [sprintItems]);

  /** Rows: requirements in the sprint, plus parents of sprint tasks that live elsewhere. */
  const rows = useMemo(() => {
    const requirementIds = new Set(sprintItems.filter((item) => item.type !== 'Task').map((item) => item.id));
    for (const task of tasks) if (task.parent_id && byId.has(task.parent_id)) requirementIds.add(task.parent_id);
    const requirements = Array.from(requirementIds)
      .map((id) => byId.get(id)!)
      .filter((item) => item && item.type !== 'Epic' && item.type !== 'Feature')
      .sort((a, b) => a.stack_rank - b.stack_rank || a.id - b.id);
    const tasksFor = (id: number | null) =>
      tasks.filter((task) => (id === null ? !task.parent_id || !requirementIds.has(task.parent_id) : task.parent_id === id)).filter((task) => matchesFilters(task, filters));
    const result = requirements
      .filter((requirement) => matchesFilters(requirement, filters) || tasksFor(requirement.id).length > 0)
      .map((requirement) => ({ requirement, tasks: tasksFor(requirement.id) }));
    const orphans = tasksFor(null);
    return { result, orphans };
  }, [sprintItems, tasks, byId, filters]);

  const replace = (updated: WorkItem) => setItems((current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? current);

  const moveTask = async (task: WorkItem, state: WorkItemState) => {
    if (task.state === state) return;
    replace({ ...task, state });
    try {
      const patch: Parameters<typeof workAPI.update>[1] = { state };
      if (state === 'Closed' && task.remaining_work) patch.remaining_work = 0;
      replace(await workAPI.update(task.id, patch));
      loadCapacity();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not move the task'));
      load();
    }
  };

  const addStoryToSprint = async () => {
    const title = newStory.trim();
    if (!title || !sprintId) return;
    setNewStory('');
    try {
      const created = await workAPI.create(projectKey, { type: 'User Story', title, iteration_id: sprintId });
      setItems((current) => [...(current ?? []), created]);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not add the story'));
    }
  };

  const saveCapacity = async () => {
    if (!sprintId || !capacity) return;
    setSavingCapacity(true);
    try {
      const members = capacity.members.map((member) => {
        const draft = capacityDraft[member.user.user_id] ?? { activity: '', per_day: '', days_off: '' };
        return {
          user_id: member.user.user_id,
          activity: draft.activity || null,
          capacity_per_day: Number(draft.per_day) || 0,
          days_off: Number(draft.days_off) || 0,
        };
      });
      const saved = await workAPI.setCapacity(sprintId, members);
      setCapacity(saved);
      toast('Capacity saved');
    } catch (caught) {
      setError(errorMessage(caught, 'Could not save capacity'));
    } finally {
      setSavingCapacity(false);
    }
  };

  if (sprints.length === 0) {
    return (
      <>
        <HubHeader title="Sprints" />
        <EmptyState
          title="No sprints yet"
          action={
            <Link href={`/projects/${projectKey}/settings?tab=iterations`} className="button-primary inline-flex h-8 items-center px-4 text-[13px]">
              Set up iterations
            </Link>
          }
        >
          Sprints are iterations with dates. Create them in Project settings, then plan work into them from the backlog.
        </EmptyState>
      </>
    );
  }

  const completedRequirements = sprintItems.filter((item) => item.type !== 'Task' && isDone(item.state)).length;
  const requirementCount = sprintItems.filter((item) => item.type !== 'Task').length;

  const sprintPicker = (
    <Menu
      width={280}
      trigger={(toggle) => (
        <button type="button" onClick={toggle} className="field-button inline-flex h-8 items-center gap-1 px-2 text-[14px] font-semibold">
          {sprint?.name ?? 'Choose sprint'} <ChevronDownIcon className="h-4 w-4" />
        </button>
      )}
    >
      {(close) =>
        [...sprints].reverse().map((entry) => (
          <button
            key={entry.id}
            type="button"
            className="menu-item"
            data-active={entry.id === sprintId}
            onClick={() => {
              close();
              selectSprint(entry.id);
            }}
          >
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            <span className="text-[11px] text-[color:var(--text-secondary)]">{entry.is_current ? 'Current' : entry.timeframe === 'past' ? 'Past' : entry.timeframe === 'future' ? 'Future' : ''}</span>
          </button>
        ))
      }
    </Menu>
  );

  return (
    <>
      <HubHeader
        title="Sprints"
        titleAddon={
          <div className="flex flex-wrap items-center gap-3">
            {sprintPicker}
            {sprint ? (
              <span className="text-[13px] text-[color:var(--text-secondary)]">
                {sprint.start_date ? `${formatDate(sprint.start_date, { month: 'long', day: 'numeric' })} – ${formatDate(sprint.end_date, { month: 'long', day: 'numeric' })}` : 'No dates set'}
                {capacity ? ` · ${capacity.working_days_left} of ${capacity.working_days} work days remaining` : ''}
              </span>
            ) : null}
          </div>
        }
        actions={
          <span className="text-[13px] text-[color:var(--text-secondary)]">
            {completedRequirements}/{requirementCount} items done
          </span>
        }
        pivots={(['taskboard', 'backlog', 'capacity'] as Tab[]).map((name) => (
          <Pivot key={name} selected={tab === name} onClick={() => setTab(name)}>
            {name === 'taskboard' ? 'Taskboard' : name === 'backlog' ? 'Backlog' : 'Capacity'}
          </Pivot>
        ))}
      />
      {tab !== 'capacity' ? <FilterBar filters={filters} onChange={setFilters} items={sprintItems} people={people} showStates={false} /> : null}
      {error ? (
        <div className="px-4 pt-3 sm:px-6">
          <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
        </div>
      ) : null}

      {!items ? (
        <BoardSkeleton label="Loading sprint" columns={3} />
      ) : tab === 'taskboard' ? (
        <div className="flex flex-col xl:flex-row">
          <div className="min-w-0 flex-1 overflow-x-auto px-4 py-4 sm:px-6">
            {rows.result.length === 0 && rows.orphans.length === 0 ? (
              <EmptyState title="Nothing planned for this sprint">
                Drag stories onto this sprint from the Backlogs planning pane, or add one on the Backlog tab.
              </EmptyState>
            ) : (
              <table className="w-full min-w-[820px] border-collapse text-[13px]">
                <thead>
                  <tr>
                    <th className="w-[260px] px-2 pb-2 text-left text-[12px] font-semibold text-[color:var(--text-secondary)]">Backlog item</th>
                    {TASK_COLUMNS.map((state) => (
                      <th key={state} className="px-2 pb-2 text-left">
                        <span className="inline-flex items-center gap-2 text-[14px] font-semibold">
                          <StateDot state={state} /> {state}
                          <span className="text-[12px] font-normal text-[color:var(--text-secondary)]">{tasks.filter((task) => task.state === state).length}</span>
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...rows.result.map((row) => ({ key: row.requirement.id, requirement: row.requirement as WorkItem | null, tasks: row.tasks })), ...(rows.orphans.length ? [{ key: -1, requirement: null as WorkItem | null, tasks: rows.orphans }] : [])].map(
                    (row) => {
                      const collapsed = collapsedRows.has(row.key);
                      const remaining = row.tasks.filter((task) => !isDone(task.state)).reduce((sum, task) => sum + (task.remaining_work ?? 0), 0);
                      return (
                        <tr key={row.key} className="border-t border-[color:var(--line)] align-top">
                          <td className="px-2 py-2">
                            <div className="flex items-start gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setCollapsedRows((current) => {
                                    const next = new Set(current);
                                    if (next.has(row.key)) next.delete(row.key);
                                    else next.add(row.key);
                                    return next;
                                  })
                                }
                                className="command-button mt-1 h-5 w-5 shrink-0 justify-center px-0"
                                aria-label={collapsed ? 'Expand row' : 'Collapse row'}
                              >
                                {collapsed ? <ChevronRightIcon className="h-3.5 w-3.5" /> : <ChevronDownIcon className="h-3.5 w-3.5" />}
                              </button>
                              {row.requirement ? (
                                <div className="wi-card min-w-0 flex-1 cursor-default px-2.5 py-2" style={typeStripe(row.requirement.type)}>
                                  <button type="button" onClick={() => setDialog({ id: row.requirement!.id })} className="flex items-start gap-1.5 text-left leading-[18px]">
                                    <span className="pt-0.5">
                                      <TypeIcon type={row.requirement.type} size={12} />
                                    </span>
                                    <span>
                                      <span className="font-semibold">{row.requirement.id}</span> <span className="hover:underline">{row.requirement.title}</span>
                                    </span>
                                  </button>
                                  <div className="mt-1.5 flex items-center justify-between text-[12px]">
                                    <StateLabel state={row.requirement.state} />
                                    <span className="text-[color:var(--text-secondary)]">{remaining}h</span>
                                  </div>
                                  {row.requirement.iteration_id !== sprintId ? (
                                    <div className="mt-1 text-[11px] text-[color:var(--text-secondary)]">In {row.requirement.iteration_path.split('\\').pop()}</div>
                                  ) : null}
                                </div>
                              ) : (
                                <div className="px-1 py-1 text-[13px] font-semibold text-[color:var(--text-secondary)]">Unparented tasks</div>
                              )}
                            </div>
                            {row.requirement && !collapsed ? (
                              <button
                                type="button"
                                className="link ml-6 mt-1 inline-flex items-center gap-1 text-[12px]"
                                onClick={() => setDialog({ defaults: { type: 'Task', parent_id: row.requirement!.id, iteration_id: sprintId, area_id: row.requirement!.area_id } })}
                              >
                                <PlusIcon className="h-3.5 w-3.5" /> Add task
                              </button>
                            ) : null}
                          </td>
                          {TASK_COLUMNS.map((state) => {
                            const cell = row.tasks.filter((task) => (state === 'Closed' ? isDone(task.state) : task.state === state)).sort((a, b) => a.stack_rank - b.stack_rank);
                            return (
                              <td
                                key={state}
                                className="board-column px-2 py-2"
                                style={{ borderRadius: 0, borderLeft: '2px solid var(--surface)' }}
                                onDragOver={(event) => {
                                  if (dragging && row.tasks.some((task) => task.id === dragging.id)) event.preventDefault();
                                }}
                                onDrop={(event) => {
                                  event.preventDefault();
                                  if (dragging) void moveTask(dragging, state);
                                  setDragging(null);
                                }}
                              >
                                {collapsed ? (
                                  cell.length ? <span className="text-[12px] text-[color:var(--text-secondary)]">{cell.length} task{cell.length === 1 ? '' : 's'}</span> : null
                                ) : (
                                  <div className="flex min-h-[48px] flex-col gap-2">
                                    {cell.map((task) => (
                                      <TaskCard
                                        key={task.id}
                                        task={task}
                                        onOpen={() => setDialog({ id: task.id })}
                                        onDragStart={(event) => {
                                          event.dataTransfer.effectAllowed = 'move';
                                          event.dataTransfer.setData('text/plain', String(task.id));
                                          setDragging(task);
                                        }}
                                        onRemaining={async (value) => {
                                          try {
                                            replace(await workAPI.update(task.id, { remaining_work: value }));
                                            loadCapacity();
                                          } catch (caught) {
                                            setError(errorMessage(caught, 'Could not update remaining work'));
                                          }
                                        }}
                                      />
                                    ))}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    },
                  )}
                </tbody>
              </table>
            )}
          </div>
          <WorkDetails capacity={capacity} tasks={tasks} />
        </div>
      ) : tab === 'backlog' ? (
        <div className="px-4 py-4 sm:px-6">
          <div className="mb-3 flex max-w-2xl gap-2">
            <input
              value={newStory}
              onChange={(event) => setNewStory(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void addStoryToSprint()}
              placeholder="Add a User Story to this sprint"
              className="h-8 flex-1 px-2 text-[13px]"
            />
            <button type="button" className="button-primary inline-flex h-8 items-center gap-1 px-3 text-[13px]" onClick={() => void addStoryToSprint()} disabled={!newStory.trim()}>
              <PlusIcon className="h-4 w-4" /> Add
            </button>
          </div>
          <table className="ado-table">
            <thead>
              <tr>
                <th className="w-full">Title</th>
                <th>State</th>
                <th>Assigned To</th>
                <th>Story Points</th>
                <th>Remaining Work</th>
              </tr>
            </thead>
            <tbody>
              {rows.result.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[color:var(--text-secondary)]">
                    No backlog items in this sprint.
                  </td>
                </tr>
              ) : null}
              {rows.result.flatMap(({ requirement, tasks: rowTasks }) => [
                <tr key={requirement.id} className="cursor-pointer" onClick={() => setDialog({ id: requirement.id })}>
                  <td className="max-w-0">
                    <span className="flex min-w-0 items-center gap-2">
                      <TypeIcon type={requirement.type} />
                      <span className="text-[color:var(--text-secondary)]">{requirement.id}</span>
                      <span className="truncate">{requirement.title}</span>
                    </span>
                  </td>
                  <td>
                    <StateLabel state={requirement.state} />
                  </td>
                  <td>
                    <PersonLabel person={requirement.assigned_to} size={18} emptyText="" />
                  </td>
                  <td>{requirement.story_points ?? ''}</td>
                  <td>{rowTasks.filter((task) => !isDone(task.state)).reduce((sum, task) => sum + (task.remaining_work ?? 0), 0) || ''}</td>
                </tr>,
                ...rowTasks.map((task) => (
                  <tr key={`t${task.id}`} className="cursor-pointer" onClick={() => setDialog({ id: task.id })}>
                    <td className="max-w-0">
                      <span className="flex min-w-0 items-center gap-2 pl-6">
                        <TypeIcon type="Task" />
                        <span className="text-[color:var(--text-secondary)]">{task.id}</span>
                        <span className="truncate">{task.title}</span>
                      </span>
                    </td>
                    <td>
                      <StateLabel state={task.state} />
                    </td>
                    <td>
                      <PersonLabel person={task.assigned_to} size={18} emptyText="" />
                    </td>
                    <td />
                    <td>{task.remaining_work ?? ''}</td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="max-w-4xl px-4 py-4 sm:px-6">
          {!capacity ? (
            <Spinner label="Loading capacity" />
          ) : (
            <>
              <p className="mb-3 text-[13px] text-[color:var(--text-secondary)]">
                {capacity.working_days} working days in this sprint, {capacity.working_days_left} remaining. Capacity is hours per day × remaining working days, less days off.
              </p>
              <table className="ado-table">
                <thead>
                  <tr>
                    <th>Team member</th>
                    <th>Activity</th>
                    <th>Capacity per day (h)</th>
                    <th>Days off</th>
                    <th>Capacity</th>
                    <th>Assigned work</th>
                  </tr>
                </thead>
                <tbody>
                  {capacity.members.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[color:var(--text-secondary)]">
                        Add project members in Project settings to plan their capacity.
                      </td>
                    </tr>
                  ) : null}
                  {capacity.members.map((member) => {
                    const draft = capacityDraft[member.user.user_id] ?? { activity: '', per_day: '', days_off: '' };
                    const update = (patch: Partial<typeof draft>) =>
                      setCapacityDraft((current) => ({ ...current, [member.user.user_id]: { ...draft, ...patch } }));
                    return (
                      <tr key={member.user.user_id}>
                        <td>
                          <PersonLabel person={member.user} size={22} />
                        </td>
                        <td>
                          <select value={draft.activity} onChange={(event) => update({ activity: event.target.value })} className="h-8 px-2 text-[13px]">
                            <option value="">Unassigned</option>
                            {ACTIVITIES.map((activity) => (
                              <option key={activity} value={activity}>
                                {activity}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input type="number" min={0} max={24} step="0.5" value={draft.per_day} onChange={(event) => update({ per_day: event.target.value })} className="h-8 w-24 px-2 text-[13px]" />
                        </td>
                        <td>
                          <input type="number" min={0} step="1" value={draft.days_off} onChange={(event) => update({ days_off: event.target.value })} className="h-8 w-20 px-2 text-[13px]" />
                        </td>
                        <td>{member.capacity}h</td>
                        <td className={member.assigned_work > member.capacity ? 'text-[color:var(--status-error)]' : ''}>{member.assigned_work}h</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="mt-3 flex items-center gap-3">
                <button type="button" className="button-primary h-8 px-4 text-[13px]" onClick={() => void saveCapacity()} disabled={savingCapacity}>
                  {savingCapacity ? 'Saving…' : 'Save capacity'}
                </button>
                <span className="text-[13px] text-[color:var(--text-secondary)]">
                  Team total: {capacity.total_capacity}h capacity · {capacity.total_work}h assigned
                </span>
              </div>
            </>
          )}
        </div>
      )}
      <WorkItemDialog target={dialog} onClose={() => setDialog(null)} onChanged={refresh} />
    </>
  );
}
