'use client';

import { toast } from '@/lib/toast';
import { useCallback, useEffect, useState } from 'react';
import { ArrowUturnLeftIcon, TrashIcon } from '@heroicons/react/24/outline';
import { Person, WorkItem, errorMessage, relativeTime, workAPI } from '@/lib/work';
import { ConfirmDialog, EmptyState, MessageBar, PersonLabel, Spinner, TypeIcon } from '@/components/work/ui';

type Binned = WorkItem & { deleted_at: string; deleted_by: Person | null };

/** Deleted work items, with restore and permanent delete, like ADO's recycle bin. */
export function RecycleBin({ projectKey, onRestored }: { projectKey: string; onRestored: () => void }) {
  const [rows, setRows] = useState<Binned[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [purge, setPurge] = useState<Binned | null>(null);

  const load = useCallback(() => {
    workAPI
      .recycleBin(projectKey)
      .then(setRows)
      .catch((caught) => setError(errorMessage(caught, 'Could not open the recycle bin')));
  }, [projectKey]);
  useEffect(load, [load]);

  const restore = async (row: Binned) => {
    setError(null);
    try {
      await workAPI.restore(row.id);
      toast(`${row.type} ${row.id} restored`);
      load();
      onRestored();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not restore'));
    }
  };

  return (
    <div className="px-2 pb-6 pt-3 sm:px-4">
      <p className="px-2 pb-3 text-[13px] text-[color:var(--text-secondary)]">
        Deleted work items stay here until restored or permanently deleted. Restoring brings back their parent and child links.
      </p>
      {error ? <div className="px-2 pb-3"><MessageBar onDismiss={() => setError(null)}>{error}</MessageBar></div> : null}
      {!rows ? (
        <div className="px-2"><Spinner label="Loading recycle bin" /></div>
      ) : rows.length === 0 ? (
        <EmptyState title="The recycle bin is empty">Deleted work items appear here.</EmptyState>
      ) : (
        <table className="ado-table">
          <thead>
            <tr>
              <th>ID</th>
              <th className="w-full">Title</th>
              <th>Deleted by</th>
              <th>Deleted</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="text-[color:var(--text-secondary)]">{row.id}</td>
                <td className="max-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <TypeIcon type={row.type} />
                    <span className="truncate">{row.title}</span>
                  </span>
                </td>
                <td><PersonLabel person={row.deleted_by} size={18} emptyText="—" /></td>
                <td className="whitespace-nowrap text-[color:var(--text-secondary)]">{relativeTime(row.deleted_at)}</td>
                <td className="whitespace-nowrap text-right">
                  <button type="button" className="command-button" onClick={() => void restore(row)}>
                    <ArrowUturnLeftIcon className="h-4 w-4" /> Restore
                  </button>
                  <button type="button" className="command-button text-[color:var(--status-error)]" onClick={() => setPurge(row)}>
                    <TrashIcon className="h-4 w-4" /> Delete permanently
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {purge ? (
        <ConfirmDialog
          title={`Permanently delete ${purge.type} ${purge.id}?`}
          message={<><strong>{purge.title}</strong> and its history, comments and attachments are removed for good. This cannot be undone.</>}
          confirmLabel="Delete permanently"
          onClose={() => setPurge(null)}
          onConfirm={async () => {
            try {
              await workAPI.destroy(purge.id);
              toast(`${purge.type} ${purge.id} permanently deleted`);
              load();
            } catch (caught) {
              setError(errorMessage(caught, 'Could not delete'));
            }
            setPurge(null);
          }}
        />
      ) : null}
    </div>
  );
}
