export interface LightboxKeyableItem {
  id?: string;
  src: string;
}

export interface PinnedLightboxState<T extends LightboxKeyableItem> {
  items: T[];
  activeKey: string;
}

/**
 * Returns a stable identity key for a lightbox image item so that background
 * polling refreshes (which allocate new array/object references) keep the user
 * pinned on the exact same image even if items are added or reordered.
 */
export function getLightboxItemKey(item: LightboxKeyableItem): string {
  const id = item.id?.trim();
  return id && id.length > 0 ? id : item.src;
}

/**
 * Resolves the current array index of a pinned lightbox key.
 * Returns null if the lightbox is closed or the pinned image was genuinely deleted.
 */
export function resolvePinnedLightboxIndex<T extends LightboxKeyableItem>(
  items: readonly T[],
  activeKey: string | null,
): number | null {
  if (!activeKey || items.length === 0) return null;
  const idx = items.findIndex((item) => getLightboxItemKey(item) === activeKey);
  return idx >= 0 ? idx : null;
}

/**
 * Reconciles an open lightbox gallery against a newly refreshed item list.
 * Keeps the lightbox open and pinned to the same item when present; returns null
 * only when the previously active image was genuinely removed.
 */
export function reconcilePinnedLightboxState<T extends LightboxKeyableItem>(
  current: PinnedLightboxState<T> | null,
  latestItems: readonly T[],
): (PinnedLightboxState<T> & { activeIndex: number }) | null {
  if (!current) return null;
  const idx = resolvePinnedLightboxIndex(latestItems, current.activeKey);
  if (idx === null) return null;
  return {
    items: [...latestItems],
    activeKey: current.activeKey,
    activeIndex: idx,
  };
}

/**
 * Keeps the user's selected log/text artifact pinned across background refreshes
 * unless the active artifact was genuinely removed from the list.
 */
export function reconcileSelectedArtifactId(
  currentId: string | null,
  items: ReadonlyArray<{ id: string }>,
): string | null {
  if (items.length === 0) return null;
  if (currentId && items.some((a) => a.id === currentId)) {
    return currentId;
  }
  return items[0].id;
}
