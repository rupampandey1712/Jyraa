/**
 * Confirmations for work item actions, shared so the wording and the Undo
 * behaviour are the same wherever the action happens.
 */
import { toast } from '@/lib/toast';
import { announceWorkChanged } from '@/lib/useAutoRefresh';
import { errorMessage, workAPI } from '@/lib/work';

type Ref = { id: number; type: string };

/** "User Story 51 moved to the Recycle Bin. [Undo]" - Undo restores every item. */
export function toastDeleted(items: Ref[]): void {
  if (items.length === 0) return;
  const label = items.length === 1 ? `${items[0].type} ${items[0].id}` : `${items.length} work items`;
  toast(`${label} moved to the Recycle Bin`, {
    action: {
      label: 'Undo',
      onClick: async () => {
        try {
          for (const item of items) await workAPI.restore(item.id);
          announceWorkChanged();
          toast(`${label} restored`);
        } catch (caught) {
          toast(errorMessage(caught, 'Could not restore'), { kind: 'error' });
        }
      },
    },
  });
}
