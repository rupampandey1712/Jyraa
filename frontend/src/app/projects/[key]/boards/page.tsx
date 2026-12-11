'use client';

import { toast } from '@/lib/toast';
import { BoardSkeleton } from '@/components/work/Skeletons';
import { DragEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from '@heroicons/react/24/outline';
import {
  BACKLOG_LEVELS,
  BacklogLevel,
  STATES_BY_TYPE,
  WorkItem,
  WorkItemState,
  errorMessage,
  isDone,
  workAPI,
} from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader, Pivot } from '@/components/work/HubHeader';
import { EMPTY_FILTERS, FilterBar, ItemFilters, matchesFilters } from '@/components/work/Filters';
import { WorkItemDialog, WorkItemDialogTarget } from '@/components/work/WorkItemForm';
import { MessageBar, PersonLabel, StateDot, Tag, TypeIcon, typeStripe } from '@/components/work/ui';

const LEVEL_KEY = 'zyraa.board.level';
const COLUMN_LIMIT = 40;

function Card({
  item,
  tasks,
  onOpen,
  onToggleTask,
  onDragStart,
  onDropBefore,
}: {
  item: WorkItem;
  tasks: WorkItem[];
  onOpen: (id: number) => void;
  onToggleTask: (task: WorkItem) => void;
  onDragStart: (event: DragEvent, item: WorkItem) => void;
  onDropBefore: (event: DragEvent, item: WorkItem) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [over, setOver] = useState(false);
  const [lifted, setLifted] = useState(false);
  const done = tasks.filter((task) => isDone(task.state)).length;

  return (
    <div
      draggable
      onDragStart={(event) => {
        setLifted(true);
        onDragStart(event, item);
      }}
      onDragEnd={() => setLifted(false)}
      onDragOver={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        setOver(false);
        onDropBefore(event, item);
      }}
      className={`wi-card px-3 py-2${lifted ? ' dragging' : ''}`}
      style={{ ...typeStripe(item.type), boxShadow: over ? 'inset 0 2px 0 var(--accent)' : undefined }}
    >
      <div className="flex items-start gap-1.5">
        <TypeIcon type={item.type} size={13} />
        <button type="button" onClick={() => onOpen(item.id)} className="min-w-0 text-left text-[13px] leading-[18px]">
          <span className="mr-1 font-semibold">{item.id}</span>
          <span className="hover:underline">{item.title}</span>
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2 text-[12px]">
        <PersonLabel person={item.assigned_to} size={18} />
      </div>
      {item.story_points !== null || item.tags.length ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[12px] text-[color:var(--text-secondary)]">
          {item.story_points !== null ? (
            <span className="mr-1">
              {item.type === 'Epic' || item.type === 'Feature' ? 'Effort' : 'Story Points'} <span className="text-[color:var(--text-primary)]">{item.story_points}</span>
            </span>
          ) : null}
          {item.tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </div>
      ) : null}
      {tasks.length ? (
        <div className="mt-2 border-t border-[color:var(--neutral-8)] pt-1.5">
          <button type="button" onClick={() => setExpanded((value) => !value)} className="inline-flex items-center gap-1 text-[12px] text-[color:var(--text-secondary)]">
            {expanded ? <ChevronDownIcon className="h-3 w-3" /> : <ChevronRightIcon className="h-3 w-3" />}
            {done}/{tasks.length} {item.type === 'Epic' ? 'features' : item.type === 'Feature' ? 'stories' : 'tasks'}
            <span className="ml-1 inline-block h-1 w-12 overflow-hidden rounded-sm bg-[color:var(--neutral-8)] align-middle">
              <span className="block h-full bg-[#339933]" style={{ width: `${(done / tasks.length) * 100}%` }} />
            </span>
          </button>
          {expanded ? (
            <ul className="mt-1 space-y-1">
              {tasks.map((task) => (
                <li key={task.id} className="flex items-center gap-1.5 text-[12px]">
                  <input type="checkbox" checked={isDone(task.state)} onChange={() => onToggleTask(task)} aria-label={`Mark ${task.id} done`} />
                  <button type="button" className={`min-w-0 truncate text-left hover:underline ${isDone(task.state) ? 'text-[color:var(--text-disabled)] line-through' : ''}`} onClick={() => onOpen(task.id)}>
                    {task.title}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default function BoardsPage() {
  const { projectKey, people } = useProject();
  const [level, setLevel] = useState<BacklogLevel>('stories');
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ItemFilters>(EMPTY_FILTERS);
  const [dialog, setDialog] = useState<WorkItemDialogTarget>(null);
  const [dragging, setDragging] = useState<WorkItem | null>(null);
  const [overColumn, setOverColumn] = useState<WorkItemState | null>(null);
  const [adding, setAdding] = useState('');
  const [showAllClosed, setShowAllClosed] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(LEVEL_KEY) as BacklogLevel | null;
      if (saved && BACKLOG_LEVELS.some((entry) => entry.id === saved)) setLevel(saved);
    } catch {
      // Default level is fine.
    }
  }, []);

  const pickLevel = (next: BacklogLevel) => {
    setLevel(next);
    setFilters(EMPTY_FILTERS);
    try {
      window.localStorage.setItem(LEVEL_KEY, next);
    } catch {
      // Not persisted.
    }
  };

  const load = useCallback(() => {
    workAPI
      .items(projectKey)
      .then(setItems)
      .catch((caught) => setError(errorMessage(caught, 'Could not load the board')));
  }, [projectKey]);
  useEffect(load, [load]);
  useAutoRefresh(load, 30000, dragging !== null);

  const config = BACKLOG_LEVELS.find((entry) => entry.id === level)!;
  const columns = useMemo<WorkItemState[]>(() => {
    const states = new Set<WorkItemState>();
    for (const type of config.types) STATES_BY_TYPE[type].forEach((state) => states.add(state));
    states.delete('Removed');
    return (['New', 'Active', 'Resolved', 'Closed'] as WorkItemState[]).filter((state) => states.has(state));
  }, [config]);

  const levelItems = useMemo(
    () => (items ?? []).filter((item) => config.types.includes(item.type) && item.state !== 'Removed'),
    [items, config],
  );
  const visible = useMemo(() => levelItems.filter((item) => matchesFilters(item, filters)), [levelItems, filters]);
  const childrenOf = useMemo(() => {
    const map = new Map<number, WorkItem[]>();
    for (const item of items ?? []) {
      if (item.parent_id === null || item.state === 'Removed') continue;
      const list = map.get(item.parent_id) ?? [];
      list.push(item);
      map.set(item.parent_id, list);
    }
    map.forEach((list) => list.sort((a, b) => a.stack_rank - b.stack_rank));
    return map;
  }, [items]);

  const byColumn = (state: WorkItemState) =>
    visible.filter((item) => item.state === state).sort((a, b) => a.stack_rank - b.stack_rank || a.id - b.id);

  const applyLocal = (updated: WorkItem) => setItems((current) => current?.map((item) => (item.id === updated.id ? updated : item)) ?? current);

  const move = async (item: WorkItem, state: WorkItemState, before: WorkItem | null) => {
    setError(null);
    try {
      if (item.state !== state) {
        if (!STATES_BY_TYPE[item.type].includes(state)) {
          setError(`A ${item.type} cannot be ${state}.`);
          return;
        }
        applyLocal({ ...item, state });
        applyLocal(await workAPI.update(item.id, { state }));
        toast(`${item.type} ${item.id} moved to ${state}`);
      }
      const column = byColumn(state).filter((other) => other.id !== item.id);
      const index = before ? column.findIndex((other) => other.id === before.id) : column.length;
      const previous = index > 0 ? column[index - 1] : null;
      const next = index >= 0 && index < column.length ? column[index] : null;
      if (previous || next) applyLocal(await workAPI.reorder(item.id, { previous_id: previous?.id ?? null, next_id: next?.id ?? null }));
    } catch (caught) {
      setError(errorMessage(caught, 'Could not move the card'));
      load();
    }
  };

  const onDragStart = (event: DragEvent, item: WorkItem) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(item.id));
    setDragging(item);
  };

  const addItem = async () => {
    const title = adding.trim();
    if (!title) return;
    setAdding('');
    try {
      const created = await workAPI.create(projectKey, { type: config.addType, title, position: 'top' });
      setItems((current) => [...(current ?? []), created]);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not add the item'));
    }
  };

  const toggleTask = async (task: WorkItem) => {
    try {
      applyLocal(await workAPI.update(task.id, { state: isDone(task.state) ? 'Active' : 'Closed' }));
    } catch (caught) {
      setError(errorMessage(caught, 'Could not update the task'));
    }
  };

  return (
    <>
      <HubHeader
        title="Boards"
        titleAddon={<span className="text-[13px] text-[color:var(--text-secondary)]">{config.label}</span>}
        pivots={BACKLOG_LEVELS.map((entry) => (
          <Pivot key={entry.id} selected={entry.id === level} onClick={() => pickLevel(entry.id)}>
            {entry.label}
          </Pivot>
        ))}
      />
      <FilterBar filters={filters} onChange={setFilters} items={levelItems} people={people} showStates={false} showTypes={config.types.length > 1} />
      {error ? (
        <div className="px-4 pt-3 sm:px-6">
          <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
        </div>
      ) : null}
      {!items ? (
        <BoardSkeleton />
      ) : (
        <div className="overflow-x-auto px-4 py-4 sm:px-6">
          <div className="flex min-w-max gap-3">
            {columns.map((state) => {
              const cards = byColumn(state);
              const limited = state === 'Closed' && !showAllClosed ? cards.slice(0, COLUMN_LIMIT) : cards;
              const storyPoints = cards.reduce((sum, card) => sum + (card.story_points ?? 0), 0);
              return (
                <section
                  key={state}
                  className="board-column flex w-[280px] flex-col"
                  data-over={overColumn === state && dragging?.state !== state}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setOverColumn(state);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node)) setOverColumn(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setOverColumn(null);
                    if (dragging) void move(dragging, state, null);
                    setDragging(null);
                  }}
                  aria-label={`${state} column`}
                >
                  <header className="flex items-center gap-2 px-3 pb-2 pt-3">
                    <StateDot state={state} />
                    <h2 className="text-[14px] font-semibold">{state}</h2>
                    <span className="text-[13px] text-[color:var(--text-secondary)]">{cards.length}</span>
                    {storyPoints ? <span className="ml-auto text-[11px] text-[color:var(--text-secondary)]">{storyPoints} pts</span> : null}
                  </header>
                  {state === 'New' ? (
                    <div className="px-2 pb-2">
                      <div className="flex items-center gap-1 rounded-sm bg-[color:var(--surface)] px-2" style={typeStripe(config.addType)}>
                        <PlusIcon className="h-4 w-4 text-[color:var(--text-secondary)]" />
                        <input
                          value={adding}
                          onChange={(event) => setAdding(event.target.value)}
                          onKeyDown={(event) => event.key === 'Enter' && void addItem()}
                          placeholder={`New ${config.addType}`}
                          className="h-8 w-full border-0 bg-transparent px-1 text-[13px]"
                          style={{ outline: 'none' }}
                          aria-label={`New ${config.addType} title`}
                        />
                      </div>
                    </div>
                  ) : null}
                  <div className="flex min-h-[120px] flex-1 flex-col gap-2 px-2 pb-3">
                    {limited.map((card) => (
                      <Card
                        key={card.id}
                        item={card}
                        tasks={childrenOf.get(card.id) ?? []}
                        onOpen={(id) => setDialog({ id })}
                        onToggleTask={(task) => void toggleTask(task)}
                        onDragStart={onDragStart}
                        onDropBefore={(event, target) => {
                          event.preventDefault();
                          event.stopPropagation();
                          setOverColumn(null);
                          if (dragging && dragging.id !== target.id) void move(dragging, state, target);
                          setDragging(null);
                        }}
                      />
                    ))}
                    {cards.length > limited.length ? (
                      <button type="button" className="link py-1 text-[13px]" onClick={() => setShowAllClosed(true)}>
                        Show {cards.length - limited.length} more
                      </button>
                    ) : null}
                    {cards.length === 0 ? (
                      <div className="py-6 text-center text-[12px] text-[color:var(--text-disabled)]">Drop items here</div>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
      <WorkItemDialog target={dialog} onClose={() => setDialog(null)} onChanged={load} />
    </>
  );
}
