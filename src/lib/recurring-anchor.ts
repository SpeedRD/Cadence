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

/**
 * An untracked subscription's row in the subscription review's card, keyed
 * like the suggestion itself (account + merchant key), so the Inbox item
 * lands on it. The merchant key is reduced to letters, digits and dashes.
 */
export function untrackedSubscriptionAnchor(accountId: string, merchantKey: string): string {
  return `untracked-${accountId}-${merchantKey.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

export function untrackedSubscriptionHref(accountId: string, merchantKey: string): string {
  return `/recurring#${untrackedSubscriptionAnchor(accountId, merchantKey)}`;
}
