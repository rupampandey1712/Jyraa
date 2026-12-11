'use client';

import { toastDeleted } from '@/lib/work-toasts';
import { GridSkeleton } from '@/components/work/Skeletons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAutoRefresh } from '@/lib/useAutoRefresh';
import { ArrowPathIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useAuth } from '@/lib/auth-context';
import { WorkItem, WorkItemState, errorMessage, parseApiDate, sprintIterations, workAPI } from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader, NewWorkItemMenu, Pivot } from '@/components/work/HubHeader';
import { EMPTY_FILTERS, FilterBar, ItemFilters, matchesFilters } from '@/components/work/Filters';
import { GridColumn, WorkItemGrid } from '@/components/work/WorkItemGrid';
import { WorkItemDialog, WorkItemDialogTarget } from '@/components/work/WorkItemForm';
import { ConfirmDialog, IdentityPicker, Menu, MessageBar, StateLabel } from '@/components/work/ui';
import { RecycleBin } from '@/components/work/RecycleBin';

type View = 'assigned' | 'updated' | 'created' | 'completed' | 'all' | 'recycle';

const VIEWS: { id: View; label: string }[] = [
  { id: 'assigned', label: 'Assigned to me' },
  { id: 'updated', label: 'Recently updated' },
  { id: 'created', label: 'Recently created' },
  { id: 'completed', label: 'Recently completed' },
  { id: 'all', label: 'All' },
  { id: 'recycle', label: 'Recycle bin' },
];

const COLUMNS: GridColumn[] = ['id', 'title', 'assigned_to', 'state', 'area_path', 'iteration_path', 'tags', 'changed_at'];
const THIRTY_DAYS = 30 * 24 * 3600 * 1000;

function within30Days(value: string | null): boolean {
  const date = parseApiDate(value);
  return date !== null && Date.now() - date.getTime() <= THIRTY_DAYS;
}

export default function WorkItemsPage() {
  const { projectKey, people, iterations } = useProject();
  const { user } = useAuth();
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('assigned');
  const [filters, setFilters] = useState<ItemFilters>(EMPTY_FILTERS);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [dialog, setDialog] = useState<WorkItemDialogTarget>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // A search from the top bar lands here as ?q=...; start on All so it finds everything.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q');
    if (q) {
      setFilters({ ...EMPTY_FILTERS, keyword: q });
      setView('all');
    }
  }, []);

  const load = useCallback(() => {
    workAPI
      .items(projectKey)
      .then((rows) => {
        setItems(rows);
        setSelected((current) => new Set(Array.from(current).filter((id) => rows.some((row) => row.id === id))));
      })
      .catch((caught) => setError(errorMessage(caught, 'Could not load work items')));
  }, [projectKey]);

  useEffect(load, [load]);
  useAutoRefresh(load, 30000, dialog !== null);

  const visible = useMemo(() => {
    if (!items) return [];
    let rows = items;
    if (view === 'assigned') rows = rows.filter((item) => item.assigned_to?.username === user?.username && item.state !== 'Removed');
    if (view === 'updated') rows = rows.filter((item) => within30Days(item.changed_at));
    if (view === 'created') rows = rows.filter((item) => within30Days(item.created_at));
    if (view === 'completed') rows = rows.filter((item) => item.state === 'Closed' && within30Days(item.closed_at));
    return rows.filter((item) => matchesFilters(item, filters));
  }, [items, view, filters, user?.username]);

  const initialSort = view === 'created' ? 'created_at' : view === 'completed' ? 'closed_at' : 'changed_at';

  const bulk = async (patch: Parameters<typeof workAPI.update>[1]) => {
    setError(null);
    const ids = Array.from(selected);
    const failures: string[] = [];
    for (const id of ids) {
      try {
        await workAPI.update(id, patch);
      } catch (caught) {
        failures.push(`${id}: ${errorMessage(caught)}`);
      }
    }
    if (failures.length) setError(`Some items were not updated — ${failures.join('; ')}`);
    load();
  };

  const selectedStates = useMemo(() => {
    const common: WorkItemState[] = ['New', 'Active', 'Resolved', 'Closed', 'Removed'];
    return common;
  }, []);

  return (
    <>
      <HubHeader
        title="Work items"
        actions={<NewWorkItemMenu primary onPick={(type) => setDialog({ defaults: { type } })} />}
        pivots={VIEWS.map((entry) => (
          <Pivot key={entry.id} selected={view === entry.id} onClick={() => setView(entry.id)}>
            {entry.label}
          </Pivot>
        ))}
        commands={
          <>
            <button type="button" className="command-button" onClick={load}>
              <ArrowPathIcon className="h-4 w-4" /> Refresh
            </button>
            {selected.size ? (
              <>
                <span className="mx-2 text-[13px] text-[color:var(--text-secondary)]">{selected.size} selected</span>
                <Menu trigger={(toggle) => <button type="button" className="command-button" onClick={toggle}>Change state</button>}>
                  {(close) =>
                    selectedStates.map((state) => (
                      <button
                        key={state}
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          close();
                          void bulk({ state });
                        }}
                      >
                        <StateLabel state={state} />
                      </button>
                    ))
                  }
                </Menu>
                <Menu width={260} trigger={(toggle) => <button type="button" className="command-button" onClick={toggle}>Assign to</button>}>
                  {(close) => (
                    <div className="p-2">
                      <IdentityPicker
                        autoFocus
                        value={null}
                        suggestions={people}
                        onChange={(person) => {
                          close();
                          void bulk({ assigned_to: person?.username ?? null });
                        }}
                      />
                    </div>
                  )}
                </Menu>
                <Menu width={260} trigger={(toggle) => <button type="button" className="command-button" onClick={toggle}>Move to iteration</button>}>
                  {(close) =>
                    [...iterations.filter((iteration) => iteration.parent_id === null), ...sprintIterations(iterations)].map((iteration) => (
                      <button
                        key={iteration.id}
                        type="button"
                        className="menu-item"
                        onClick={() => {
                          close();
                          void bulk({ iteration_id: iteration.id });
                        }}
                      >
                        {iteration.parent_id === null ? 'Backlog (no sprint)' : iteration.name}
                        {iteration.is_current ? <span className="ml-auto text-[11px] text-[color:var(--text-secondary)]">Current</span> : null}
                      </button>
                    ))
                  }
                </Menu>
                <button type="button" className="command-button text-[color:var(--status-error)]" onClick={() => setConfirmDelete(true)}>
                  <TrashIcon className="h-4 w-4" /> Delete
                </button>
              </>
            ) : null}
          </>
        }
      />
      {view === 'recycle' ? null : <FilterBar filters={filters} onChange={setFilters} items={items ?? []} people={people} />}
      {error ? (
        <div className="px-4 pt-3 sm:px-6">
          <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
        </div>
      ) : null}
      {view === 'recycle' ? <RecycleBin projectKey={projectKey} onRestored={load} /> : null}
      <div className={view === 'recycle' ? 'hidden' : 'px-2 pb-6 sm:px-4'}>
        {!items ? (
          <GridSkeleton label="Loading work items" columns={5} />
        ) : (
          <WorkItemGrid
            key={view}
            items={visible}
            columns={COLUMNS}
            selectable
            selected={selected}
            onSelectionChange={setSelected}
            onOpen={(item) => setDialog({ id: item.id })}
            initialSort={{ column: initialSort, direction: 'desc' }}
            emptyText={view === 'assigned' ? 'Nothing is assigned to you in this project.' : 'No work items match.'}
          />
        )}
      </div>
      <WorkItemDialog target={dialog} onClose={() => setDialog(null)} onChanged={load} />
      {confirmDelete ? (
        <ConfirmDialog
          title={`Delete ${selected.size} work item${selected.size === 1 ? '' : 's'}?`}
          message="They move to the recycle bin, where they can be restored."
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            const removed: { id: number; type: string }[] = [];
            for (const id of Array.from(selected)) {
              try {
                await workAPI.remove(id);
                removed.push({ id, type: items?.find((item) => item.id === id)?.type ?? 'Work item' });
              } catch (caught) {
                setError(errorMessage(caught, `Could not delete ${id}`));
              }
            }
            toastDeleted(removed);
            setConfirmDelete(false);
            setSelected(new Set());
            load();
          }}
        />
      ) : null}
    </>
  );
}
