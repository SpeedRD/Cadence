/**
 * The Recurring page's anchor for one item's row, so a link from the Inbox
 * or the subscription review lands on it (`/recurring#<anchor>`). Pure, so
 * client components and the insight detectors share it.
 */
export function recurringItemAnchor(itemId: string): string {
  return `recurring-item-${itemId}`;
}

export function recurringItemHref(itemId: string): string {
  return `/recurring#${recurringItemAnchor(itemId)}`;
}
