import type {
  HumanQueueCounts,
  HumanQueueResponse,
  WaitingHumanExecutionDTO,
} from '@agent-pm/shared';

export const EMPTY_HUMAN_QUEUE_COUNTS: HumanQueueCounts = {
  total: 0,
  awaiting_start: 0,
  starting: 0,
  awaiting_action: 0,
  refresh_requested: 0,
  revoked: 0,
};

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: unknown }).name === 'AbortError';
}

/**
 * Defensively keeps only human-queue entries that explicitly belong to `projectId`.
 * Entries missing `project_id` or belonging to another project are dropped.
 */
export function filterHumanQueueItemsForProject(
  items: readonly WaitingHumanExecutionDTO[],
  projectId: string,
): WaitingHumanExecutionDTO[] {
  if (!projectId) return [];
  return items.filter((item) => item.project_id === projectId);
}

/**
 * Reconciles a `HumanQueueResponse` to guarantee strict single-project ownership
 * for both `items` and `counts`.
 *
 * When every item in `response.items` belongs to `projectId`, `response.counts`
 * (which includes stage counts even when filtered by `human_stage`) is preserved.
 * If any foreign-project item is detected defensively, items are filtered to
 * `projectId` and stage counts are recomputed strictly from those project items.
 */
export function reconcileHumanQueueForProject(
  response: Pick<HumanQueueResponse, 'counts' | 'items'>,
  projectId: string,
): { counts: HumanQueueCounts; items: WaitingHumanExecutionDTO[]; hadForeignItems: boolean } {
  const scopedItems = filterHumanQueueItemsForProject(response.items, projectId);
  const hadForeignItems = scopedItems.length !== response.items.length;

  if (!hadForeignItems) {
    return {
      counts: response.counts,
      items: scopedItems,
      hadForeignItems: false,
    };
  }

  const recomputed: HumanQueueCounts = { ...EMPTY_HUMAN_QUEUE_COUNTS };
  for (const item of scopedItems) {
    if (item.human_stage === 'revoked') {
      recomputed.revoked += 1;
    } else if (
      item.human_stage === 'awaiting_start' ||
      item.human_stage === 'starting' ||
      item.human_stage === 'awaiting_action' ||
      item.human_stage === 'refresh_requested'
    ) {
      recomputed[item.human_stage] += 1;
      recomputed.total += 1;
    }
  }

  return {
    counts: recomputed,
    items: scopedItems,
    hadForeignItems: true,
  };
}
