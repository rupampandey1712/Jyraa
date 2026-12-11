'use client';

import { toastDeleted } from '@/lib/work-toasts';
import { toast } from '@/lib/toast';
import { GridSkeleton } from '@/components/work/Skeletons';
import { DragEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import {
  ALLOWED_PARENTS,
  BACKLOG_LEVELS,
  BacklogLevel,
  CHILD_TYPE,
  IterationNode,
  WorkItem,
  WorkItemType,
  errorMessage,
  formatDate,
  isDone,
  sprintIterations,
  workAPI,
} from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader, Pivot } from '@/components/work/HubHeader';
import { EMPTY_FILTERS, FilterBar, ItemFilters, hasFilters, matchesFilters } from '@/components/work/Filters';
import { WorkItemDialog, WorkItemDialogTarget } from '@/components/work/WorkItemForm';
import { ConfirmDialog, EmptyState, Menu, MessageBar, PersonLabel, StateLabel, Tag, TypeIcon } from '@/components/work/ui';

const LEVEL_RANK: Record<WorkItemType, number> = { Epic: 0, Feature: 1, 'User Story': 2, Bug: 2, Task: 3 };
const PREFS_KEY = 'zyraa.backlog.prefs';

type DropPosition = 'before' | 'after' | 'inside';

interface Row {
  item: WorkItem;
  depth: number;
  context: boolean; // an ancestor shown only for context
  hasChildren: boolean;
}

function SprintPane({
  sprints,
  items,
  onDropItem,
  dragging,
}: {
  sprints: IterationNode[];
  items: WorkItem[];
  onDropItem: (iteration: IterationNode) => void;
  dragging: WorkItem | null;
}) {
  const [over, setOver] = useState<number | null>(null);
  const upcoming = sprints.filter((sprint) => sprint.timeframe !== 'past');
  return (
    <aside className="w-full shrink-0 border-l border-[color:var(--line)] bg-[color:var(--surface-alt)] lg:w-[300px]">
      <div className="px-4 pb-2 pt-3">
        <h2 className="section-title">Planning</h2>
        <p className="text-[12px] text-[color:var(--text-secondary)]">Drag backlog items onto a sprint to plan them.</p>
      </div>
      <ul className="space-y-2 px-3 pb-4">
        {upcoming.length === 0 ? (
          <li className="px-1 text-[13px] text-[color:var(--text-secondary)]">No current or future sprints. Add them in Project settings → Iterations.</li>
        ) : null}
        {upcoming.map((sprint) => {
          const planned = items.filter((item) => item.iteration_id === sprint.id && item.type !== 'Task');
          const points = planned.reduce((sum, item) => sum + (item.story_points ?? 0), 0);
          return (
            <li
              key={sprint.id}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(sprint.id);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(event) => {
                event.preventDefault();
                setOver(null);
                onDropItem(sprint);
              }}
              className="card px-3 py-2"
              style={over === sprint.id && dragging ? { borderColor: 'var(--accent)', background: 'var(--accent-wash-soft)' } : undefined}
            >
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold">{sprint.name}</span>
                {sprint.is_current ? <span className="ado-pill h-[18px] px-1.5 text-[11px]" style={{ background: 'var(--accent-wash)', color: 'var(--accent-pressed)' }}>Current</span> : null}
              </div>
              <div className="text-[12px] text-[color:var(--text-secondary)]">
                {sprint.start_date ? `${formatDate(sprint.start_date, { month: 'short', day: 'numeric' })} – ${formatDate(sprint.end_date, { month: 'short', day: 'numeric' })}` : 'No dates'}
              </div>
              <div className="mt-1 text-[12px]">
                {planned.length} item{planned.length === 1 ? '' : 's'} · {points} pts
              </div>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

export default function BacklogsPage() {
  const { projectKey, people, iterations } = useProject();
  const [level, setLevel] = useState<BacklogLevel>('stories');
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ItemFilters>(EMPTY_FILTERS);
  const [showParents, setShowParents] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showPlanning, setShowPlanning] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [expandedLeaves, setExpandedLeaves] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<WorkItemDialogTarget>(null);
  const [dragging, setDragging] = useState<WorkItem | null>(null);
  const [drop, setDrop] = useState<{ id: number; position: DropPosition } | null>(null);
  const [newType, setNewType] = useState<WorkItemType>('User Story');
  const [newTitle, setNewTitle] = useState('');
  const [addAtTop, setAddAtTop] = useState(false);
  const [toDelete, setToDelete] = useState<WorkItem | null>(null);

  const config = BACKLOG_LEVELS.find((entry) => entry.id === level)!;

  useEffect(() => {
    try {
      const prefs = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}');
      if (prefs.level) setLevel(prefs.level);
      if (typeof prefs.showParents === 'boolean') setShowParents(prefs.showParents);
      if (typeof prefs.showPlanning === 'boolean') setShowPlanning(prefs.showPlanning);
    } catch {
      // Defaults.
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify({ level, showParents, showPlanning }));
    } catch {
      // Not persisted.
    }
  }, [level, showParents, showPlanning]);

  useEffect(() => setNewType(config.addType), [config]);

  const load = useCallback(() => {
    workAPI
      .items(projectKey)
      .then(setItems)
      .catch((caught) => setError(errorMessage(caught, 'Could not load the backlog')));
  }, [projectKey]);
  useEffect(load, [load]);
  useAutoRefresh(load, 30000, dragging !== null || dialog !== null);

  const byId = useMemo(() => new Map((items ?? []).map((item) => [item.id, item])), [items]);
  const children = useMemo(() => {
    const map = new Map<number, WorkItem[]>();
    for (const item of items ?? []) {
      if (item.parent_id === null || !byId.has(item.parent_id)) continue;
      if (!showCompleted && isDone(item.state)) continue;
      const list = map.get(item.parent_id) ?? [];
      list.push(item);
      map.set(item.parent_id, list);
    }
    map.forEach((list) => list.sort((a, b) => LEVEL_RANK[a.type] - LEVEL_RANK[b.type] || a.stack_rank - b.stack_rank || a.id - b.id));
    return map;
  }, [items, byId, showCompleted]);

  const levelItems = useMemo(
    () =>
      (items ?? [])
        .filter((item) => config.types.includes(item.type))
        .filter((item) => showCompleted || !isDone(item.state))
        .sort((a, b) => a.stack_rank - b.stack_rank || a.id - b.id),
    [items, config, showCompleted],
  );
  const visibleLevel = useMemo(() => levelItems.filter((item) => matchesFilters(item, filters)), [levelItems, filters]);
  const orderNumber = useMemo(() => new Map(levelItems.map((item, index) => [item.id, index + 1])), [levelItems]);

  const rows = useMemo<Row[]>(() => {
    const result: Row[] = [];
    const levelRank = LEVEL_RANK[config.types[0]];
    const visibleIds = new Set(visibleLevel.map((item) => item.id));

    const pushDescendants = (item: WorkItem, depth: number) => {
      const kids = children.get(item.id) ?? [];
      if (collapsed.has(item.id) || (LEVEL_RANK[item.type] >= levelRank && !expandedLeaves.has(item.id))) return;
      for (const kid of kids) {
        result.push({ item: kid, depth, context: false, hasChildren: (children.get(kid.id) ?? []).length > 0 });
        pushDescendants(kid, depth + 1);
      }
    };

    if (!showParents) {
      for (const item of visibleLevel) {
        result.push({ item, depth: 0, context: false, hasChildren: (children.get(item.id) ?? []).length > 0 });
        pushDescendants(item, 1);
      }
      return result;
    }

    // Parents on: walk down from top-level ancestors, showing only branches that
    // contain a visible backlog item, with ancestors drawn as context rows.
    const containsVisible = (item: WorkItem): boolean =>
      visibleIds.has(item.id) || (children.get(item.id) ?? []).some((kid) => LEVEL_RANK[kid.type] <= levelRank && containsVisible(kid));
    const roots = (items ?? [])
      .filter((item) => LEVEL_RANK[item.type] <= levelRank)
      .filter((item) => item.parent_id === null || !byId.has(item.parent_id) || LEVEL_RANK[byId.get(item.parent_id)!.type] >= LEVEL_RANK[item.type])
      .filter(containsVisible)
      .sort((a, b) => LEVEL_RANK[a.type] - LEVEL_RANK[b.type] || a.stack_rank - b.stack_rank);

    const walk = (item: WorkItem, depth: number) => {
      const isLevel = config.types.includes(item.type);
      result.push({ item, depth, context: !isLevel, hasChildren: (children.get(item.id) ?? []).length > 0 });
      if (isLevel) {
        pushDescendants(item, depth + 1);
        return;
      }
      if (collapsed.has(item.id)) return;
      for (const kid of children.get(item.id) ?? []) {
        if (LEVEL_RANK[kid.type] <= levelRank && containsVisible(kid)) walk(kid, depth + 1);
      }
    };
    roots.forEach((root) => walk(root, 0));
    // Backlog items whose parent sits outside the tree (no parent at all).
    return result;
  }, [items, byId, children, visibleLevel, collapsed, expandedLeaves, showParents, config]);

  const toggleRow = (row: Row) => {
    const levelRank = LEVEL_RANK[config.types[0]];
    const id = row.item.id;
    if (LEVEL_RANK[row.item.type] >= levelRank) {
      setExpandedLeaves((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    } else {
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }
  };

  const isExpanded = (row: Row) =>
    LEVEL_RANK[row.item.type] >= LEVEL_RANK[config.types[0]] ? expandedLeaves.has(row.item.id) : !collapsed.has(row.item.id);

  const replace = (updated: WorkItem) => setItems((current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? current);

  /** Siblings that share a rank sequence with `item`: same backlog level, same parent when parents are shown. */
  const siblingsOf = (item: WorkItem): WorkItem[] => {
    const levelOf = LEVEL_RANK[item.type];
    return (items ?? [])
      .filter((other) => LEVEL_RANK[other.type] === levelOf)
      .filter((other) => (levelOf === 3 || showParents ? other.parent_id === item.parent_id : true))
      .filter((other) => showCompleted || !isDone(other.state))
      .sort((a, b) => a.stack_rank - b.stack_rank || a.id - b.id);
  };

  const performDrop = async (target: WorkItem, position: DropPosition) => {
    const source = dragging;
    setDragging(null);
    setDrop(null);
    if (!source || source.id === target.id) return;
    setError(null);
    try {
      if (position === 'inside') {
        if (!ALLOWED_PARENTS[source.type].includes(target.type)) {
          setError(`A ${source.type} can't be placed under a ${target.type}.`);
          return;
        }
        replace(await workAPI.reorder(source.id, { change_parent: true, parent_id: target.id }));
        setCollapsed((current) => {
          const next = new Set(current);
          next.delete(target.id);
          return next;
        });
        return;
      }
      if (LEVEL_RANK[source.type] !== LEVEL_RANK[target.type]) {
        setError(`Drop a ${source.type} next to another item at the same level, or onto a ${ALLOWED_PARENTS[source.type].join(' or ')} to re-parent it.`);
        return;
      }
      const siblings = siblingsOf(target).filter((other) => other.id !== source.id);
      const index = siblings.findIndex((other) => other.id === target.id);
      const insertAt = position === 'before' ? index : index + 1;
      const previous = insertAt > 0 ? siblings[insertAt - 1] : null;
      const next = insertAt < siblings.length ? siblings[insertAt] : null;
      const reparent = target.parent_id !== source.parent_id && (showParents || source.type === 'Task');
      replace(
        await workAPI.reorder(source.id, {
          previous_id: previous?.id ?? null,
          next_id: next?.id ?? null,
          ...(reparent ? { change_parent: true, parent_id: target.parent_id } : {}),
        }),
      );
    } catch (caught) {
      setError(errorMessage(caught, 'Could not move the item'));
      load();
    }
  };

  const moveToEdge = async (item: WorkItem, edge: 'top' | 'bottom') => {
    const siblings = siblingsOf(item).filter((other) => other.id !== item.id);
    try {
      replace(
        await workAPI.reorder(item.id, edge === 'top' ? { next_id: siblings[0]?.id ?? null } : { previous_id: siblings[siblings.length - 1]?.id ?? null }),
      );
    } catch (caught) {
      setError(errorMessage(caught, 'Could not move the item'));
    }
  };

  const planInto = async (iteration: IterationNode) => {
    const source = dragging;
    setDragging(null);
    setDrop(null);
    if (!source) return;
    try {
      replace(await workAPI.reorder(source.id, { iteration_id: iteration.id }));
      // Tasks follow their story into the sprint, as on ADO's sprint backlog.
      for (const task of (items ?? []).filter((other) => other.parent_id === source.id && other.type === 'Task' && !isDone(other.state))) {
        replace(await workAPI.update(task.id, { iteration_id: iteration.id }));
      }
      toast(`${source.type} ${source.id} planned into ${iteration.name}`);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not plan the item'));
    }
  };

  const addItem = async () => {
    const title = newTitle.trim();
    if (!title) return;
    setNewTitle('');
    try {
      const created = await workAPI.create(projectKey, { type: newType, title, position: addAtTop ? 'top' : 'bottom' });
      setItems((current) => [...(current ?? []), created]);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not add the item'));
    }
  };

  const onRowDragOver = (event: DragEvent<HTMLTableRowElement>, row: Row) => {
    if (!dragging || dragging.id === row.item.id) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    const offset = (event.clientY - bounds.top) / bounds.height;
    const canNest = ALLOWED_PARENTS[dragging.type].includes(row.item.type);
    const sameLevel = LEVEL_RANK[dragging.type] === LEVEL_RANK[row.item.type];
    let position: DropPosition;
    if (canNest && (!sameLevel || (offset > 0.25 && offset < 0.75))) position = 'inside';
    else position = offset < 0.5 ? 'before' : 'after';
    if (drop?.id !== row.item.id || drop.position !== position) setDrop({ id: row.item.id, position });
  };

  const sprints = sprintIterations(iterations);
  const iterationName = (item: WorkItem) => (iterations.find((iteration) => iteration.id === item.iteration_id)?.parent_id === null ? '' : item.iteration_path.split('\\').pop());

  return (
    <>
      <HubHeader
        title="Backlogs"
        titleAddon={<span className="text-[13px] text-[color:var(--text-secondary)]">{config.label} backlog</span>}
        pivots={BACKLOG_LEVELS.map((entry) => (
          <Pivot
            key={entry.id}
            selected={entry.id === level}
            onClick={() => {
              setLevel(entry.id);
              setFilters(EMPTY_FILTERS);
            }}
          >
            {entry.label}
          </Pivot>
        ))}
        commands={
          <>
            <label className="command-button cursor-pointer">
              <input type="checkbox" checked={showParents} onChange={(event) => setShowParents(event.target.checked)} disabled={level === 'epics'} />
              Parents
            </label>
            <label className="command-button cursor-pointer">
              <input type="checkbox" checked={showCompleted} onChange={(event) => setShowCompleted(event.target.checked)} />
              Completed child items
            </label>
            <label className="command-button cursor-pointer">
              <input type="checkbox" checked={showPlanning} onChange={(event) => setShowPlanning(event.target.checked)} />
              Planning
            </label>
            <button type="button" className="command-button" onClick={() => setCollapsed(new Set((items ?? []).map((item) => item.id)))}>
              Collapse all
            </button>
            <button
              type="button"
              className="command-button"
              onClick={() => {
                setCollapsed(new Set());
                setExpandedLeaves(new Set(levelItems.map((item) => item.id)));
              }}
            >
              Expand all
            </button>
          </>
        }
      />
      <FilterBar filters={filters} onChange={setFilters} items={levelItems} people={people} showTypes={config.types.length > 1} />
      {error ? (
        <div className="px-4 pt-3 sm:px-6">
          <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
        </div>
      ) : null}

      <div className="flex flex-col lg:flex-row">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-6">
            <select value={newType} onChange={(event) => setNewType(event.target.value as WorkItemType)} className="h-8 px-2 text-[13px]" aria-label="New item type">
              {config.types.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
            <input
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void addItem()}
              placeholder="Enter a title and press Enter"
              className="h-8 min-w-[220px] flex-1 px-2 text-[13px]"
              aria-label="New item title"
            />
            <label className="inline-flex items-center gap-1.5 text-[13px]">
              <input type="checkbox" checked={addAtTop} onChange={(event) => setAddAtTop(event.target.checked)} /> Add to top
            </label>
            <button type="button" className="button-primary inline-flex h-8 items-center gap-1 px-3 text-[13px]" onClick={() => void addItem()} disabled={!newTitle.trim()}>
              <PlusIcon className="h-4 w-4" /> Add
            </button>
          </div>

          {!items ? (
            <div className="px-4 sm:px-6">
              <GridSkeleton label="Loading backlog" columns={4} />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState title={hasFilters(filters) ? 'No items match the filter' : `Your ${config.label.toLowerCase()} backlog is empty`}>
              {hasFilters(filters) ? 'Clear the filter to see the whole backlog.' : `Add a ${config.addType} above to start planning. Order the backlog by dragging rows.`}
            </EmptyState>
          ) : (
            <div className="overflow-x-auto px-2 pb-8 sm:px-4">
              <table className="ado-table" onDragEnd={() => { setDragging(null); setDrop(null); }}>
                <thead>
                  <tr>
                    <th className="w-12">Order</th>
                    <th className="w-8" aria-label="Actions" />
                    <th className="w-full min-w-[300px]">Title</th>
                    <th>State</th>
                    <th>{level === 'stories' ? 'Story Points' : 'Effort'}</th>
                    <th>Assigned To</th>
                    <th>Iteration</th>
                    <th>Tags</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const { item } = row;
                    const done = isDone(item.state);
                    return (
                      <tr
                        key={`${item.id}-${row.depth}`}
                        className="grid-row"
                        data-drop={drop?.id === item.id ? drop.position : undefined}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', String(item.id));
                          setDragging(item);
                        }}
                        onDragOver={(event) => onRowDragOver(event, row)}
                        onDrop={(event) => {
                          event.preventDefault();
                          if (drop?.id === item.id) void performDrop(item, drop.position);
                        }}
                        style={{ cursor: 'grab', opacity: dragging?.id === item.id ? 0.5 : 1 }}
                      >
                        <td className="text-[color:var(--text-secondary)]">{row.context ? '' : orderNumber.get(item.id) ?? ''}</td>
                        <td className="px-0">
                          <Menu
                            trigger={(toggle) => (
                              <button type="button" onClick={toggle} className="command-button h-6 w-6 justify-center px-0" aria-label={`Actions for ${item.id}`}>
                                <EllipsisHorizontalIcon className="h-4 w-4" />
                              </button>
                            )}
                            width={230}
                          >
                            {(close) => (
                              <>
                                <button type="button" className="menu-item" onClick={() => { close(); setDialog({ id: item.id }); }}>
                                  Open
                                </button>
                                {CHILD_TYPE[item.type] ? (
                                  <button
                                    type="button"
                                    className="menu-item"
                                    onClick={() => {
                                      close();
                                      setDialog({ defaults: { type: CHILD_TYPE[item.type]!, parent_id: item.id, iteration_id: item.iteration_id, area_id: item.area_id } });
                                    }}
                                  >
                                    <PlusIcon className="h-4 w-4" /> Add {CHILD_TYPE[item.type]}
                                  </button>
                                ) : null}
                                <button type="button" className="menu-item" onClick={() => { close(); void moveToEdge(item, 'top'); }}>
                                  <ArrowUpIcon className="h-4 w-4" /> Move to top
                                </button>
                                <button type="button" className="menu-item" onClick={() => { close(); void moveToEdge(item, 'bottom'); }}>
                                  <ArrowDownIcon className="h-4 w-4" /> Move to bottom
                                </button>
                                <div className="menu-divider" />
                                <div className="px-3 pb-1 pt-1 text-[11px] font-semibold text-[color:var(--text-secondary)]">Move to iteration</div>
                                {[...iterations.filter((iteration) => iteration.parent_id === null), ...sprints.filter((sprint) => sprint.timeframe !== 'past')].map((iteration) => (
                                  <button
                                    key={iteration.id}
                                    type="button"
                                    className="menu-item"
                                    data-active={iteration.id === item.iteration_id}
                                    onClick={async () => {
                                      close();
                                      try {
                                        replace(await workAPI.update(item.id, { iteration_id: iteration.id }));
                                      } catch (caught) {
                                        setError(errorMessage(caught, 'Could not move the item'));
                                      }
                                    }}
                                  >
                                    {iteration.parent_id === null ? 'Backlog (no sprint)' : iteration.name}
                                  </button>
                                ))}
                                <div className="menu-divider" />
                                <button type="button" className="menu-item text-[color:var(--status-error)]" onClick={() => { close(); setToDelete(item); }}>
                                  <TrashIcon className="h-4 w-4" /> Delete
                                </button>
                              </>
                            )}
                          </Menu>
                        </td>
                        <td className="max-w-0">
                          <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: row.depth * 20 }}>
                            {row.hasChildren ? (
                              <button type="button" onClick={() => toggleRow(row)} className="command-button h-5 w-5 shrink-0 justify-center px-0" aria-label={isExpanded(row) ? 'Collapse' : 'Expand'}>
                                {isExpanded(row) ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
                              </button>
                            ) : (
                              <span className="w-5 shrink-0" />
                            )}
                            <TypeIcon type={item.type} />
                            <button
                              type="button"
                              onClick={() => setDialog({ id: item.id })}
                              className={`min-w-0 truncate text-left hover:underline ${row.context ? 'text-[color:var(--text-secondary)]' : ''} ${done ? 'text-[color:var(--text-disabled)]' : ''}`}
                              title={item.title}
                            >
                              {item.title}
                            </button>
                            {CHILD_TYPE[item.type] && !row.context ? (
                              <button
                                type="button"
                                className="command-button ml-1 h-5 w-5 shrink-0 justify-center px-0 opacity-60 hover:opacity-100"
                                aria-label={`Add ${CHILD_TYPE[item.type]}`}
                                title={`Add ${CHILD_TYPE[item.type]}`}
                                onClick={() => setDialog({ defaults: { type: CHILD_TYPE[item.type]!, parent_id: item.id, iteration_id: item.iteration_id, area_id: item.area_id } })}
                              >
                                <PlusIcon className="h-3.5 w-3.5" />
                              </button>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <StateLabel state={item.state} />
                        </td>
                        <td>{item.type === 'Task' ? (item.remaining_work !== null ? `${item.remaining_work}h` : '') : item.story_points ?? ''}</td>
                        <td>
                          <PersonLabel person={item.assigned_to} size={18} emptyText="" />
                        </td>
                        <td className="whitespace-nowrap text-[color:var(--text-secondary)]">{iterationName(item)}</td>
                        <td>
                          <span className="flex flex-wrap gap-1">
                            {item.tags.map((tag) => (
                              <Tag key={tag}>{tag}</Tag>
                            ))}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="px-2 pt-3 text-[12px] text-[color:var(--text-secondary)]">
                Drag a row up or down to reorder. Drop it onto a {level === 'stories' ? 'Feature' : level === 'features' ? 'Epic' : 'parent'} (turn on Parents) to re-parent it, or onto a sprint to plan it.
              </p>
            </div>
          )}
        </div>
        {showPlanning && level === 'stories' ? (
          <SprintPane sprints={sprints} items={items ?? []} dragging={dragging} onDropItem={(iteration) => void planInto(iteration)} />
        ) : null}
      </div>

      <WorkItemDialog target={dialog} onClose={() => setDialog(null)} onChanged={load} />
      {toDelete ? (
        <ConfirmDialog
          title={`Delete ${toDelete.type} ${toDelete.id}?`}
          message={<><strong>{toDelete.title}</strong> moves to the recycle bin (Work items › Recycle bin), where it can be restored.</>}
          onClose={() => setToDelete(null)}
          onConfirm={async () => {
            try {
              await workAPI.remove(toDelete.id);
              toastDeleted([toDelete]);
              setItems((current) => current?.filter((item) => item.id !== toDelete.id).map((item) => (item.parent_id === toDelete.id ? { ...item, parent_id: null } : item)) ?? current);
            } catch (caught) {
              setError(errorMessage(caught, 'Could not delete'));
            }
            setToDelete(null);
          }}
        />
      ) : null}
    </>
  );
}
