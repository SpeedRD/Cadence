/**
 * Which recurring things are subscriptions - a service paid on a schedule
 * (streaming, music, software, storage, games, a gym membership) - as
 * opposed to an installment plan, money sent to a person, a bank fee or a
 * tax. Read by the subscription review (src/lib/data/ai-subscriptions.ts),
 * which looks at subscriptions only, and by recurring-pattern detection
 * (src/lib/recurring-detection.ts), which shows an untracked subscription in
 * the review's card and the Inbox as "You pay this monthly but it isn't
 * tracked".
 *
 * Positive evidence is required: a category whose name says subscriptions
 * or entertainment, a merchant the CSV categorization rules already file
 * under Subscriptions (suggestCategoryName - the one merchant list, not a
 * second copy), or a description that says it is a subscription or
 * membership. Anything that reads as a transfer, a fee, a tax or a loan
 * installment is never one, whatever its category. Pure, no Prisma.
 */
import { suggestCategoryName } from "@/lib/categorization-rules";

function plain(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/**
 * Transfers to people, bank fees, taxes and loan or installment payments,
 * in English and Spanish (Banco Popular's "MB a" / "IB a" transfer prefixes
 * included). Whole words or clear stems, so "Office" never reads as "fee".
 */
const NOT_A_SUBSCRIPTION =
  /(\btransfer|\btransferencia|\b(mb|ib)\s+a\b|\bpago\s+ach\b|\bach\b|\benvio\b|\bremesa|\bfees?\b|\bcomision|\bcargos?\s+(por|de)\b|\bmanejo\s+de\s+cuenta|\bmantenimiento\b|\bservice\s+charge|\boverdraft|\bsobregiro|\bimpuesto|\btax(es)?\b|\bitbis\b|\bdgii\b|\bretencion|\bcuota\b|\bcuotas\b|\binstal+ments?\b|\bprestamo|\bloan\b|\bmortgage|\bhipoteca|\bfinanciamiento|\bfinancing\b|\binteres(es)?\b|\binterest\b|\bseguro\b|\binsurance\b)/;

/** A description that says it is a subscription or membership. */
const SERVICE_WORDS = /(subscri|suscrip|membership|membresia|streaming|premium\b)/;

/** Category names that hold subscriptions: Subscriptions / Suscripciones, Streaming, Entertainment / Entretenimiento. */
const SUBSCRIPTION_CATEGORY = /(subscri|suscrip|streaming|entertain|entreten)/;
/**
 * Category names that hold services only: Subscriptions / Suscripciones,
 * Streaming. Entertainment / Entretenimiento also holds activities (a
 * concert, a class), so on a detected pattern it needs a service sign too.
 */
const SERVICE_CATEGORY = /(subscri|suscrip|streaming)/;

/** True when the text reads as a transfer, fee, tax, insurance or loan payment. */
export function readsAsNonSubscription(text: string | null | undefined): boolean {
  return Boolean(text) && NOT_A_SUBSCRIPTION.test(plain(text as string));
}

/** True when the text names a known service (the categorization rules' Subscriptions merchants) or says it is a subscription. */
export function readsAsService(text: string | null | undefined): boolean {
  if (!text) return false;
  return suggestCategoryName(text, "EXPENSE") === "Subscriptions" || SERVICE_WORDS.test(plain(text));
}

/** True for a category whose name holds subscriptions (Subscriptions, Suscripciones, Streaming, Entertainment). */
export function isSubscriptionCategoryName(name: string | null | undefined): boolean {
  return Boolean(name) && SUBSCRIPTION_CATEGORY.test(plain(name as string));
}

/** True for a category that holds services only (Subscriptions, Suscripciones, Streaming) - not Entertainment. */
export function isServiceCategoryName(name: string | null | undefined): boolean {
  return Boolean(name) && SERVICE_CATEGORY.test(plain(name as string));
}

/** A RecurringItem as the review's filter reads it. */
export interface SubscriptionCandidateItem {
  name: string;
  note?: string | null;
  kind: string;
  categoryName: string | null;
  /** Set on an installment plan (a payment count); null on an open-ended item. */
  remainingOccurrences: number | null;
  fromAfford: boolean;
  isTaxedTransfer: boolean;
}

/**
 * Is this recurring item a subscription the review should read? Never a
 * goal contribution, a plan recorded from Afford, an installment plan (any
 * payment count, even one paid off), a taxed transfer to a person, or
 * anything whose name or note reads as a transfer, fee, tax, insurance or
 * loan; otherwise only with positive evidence (category or name). Active
 * and paused alike: the caller decides what a paused one means.
 */
export function isSubscriptionItem(item: SubscriptionCandidateItem): boolean {
  if (item.kind !== "SUBSCRIPTION" || item.fromAfford || item.remainingOccurrences !== null || item.isTaxedTransfer) return false;
  if (readsAsNonSubscription(item.name) || readsAsNonSubscription(item.note) || readsAsNonSubscription(item.categoryName)) return false;
  return isSubscriptionCategoryName(item.categoryName) || readsAsService(item.name) || readsAsService(item.note);
}

/** A detected charge pattern as the classifier reads it. */
export interface SubscriptionPatternShape {
  cadence: string;
  /** The charges' description (the most recent one). */
  description: string;
  /** Whether the pattern's category holds services only (isServiceCategoryName: Subscriptions, Streaming). */
  subscriptionCategory: boolean;
  /**
   * Whether the pattern's category is Entertainment / Entretenimiento (a
   * name isSubscriptionCategoryName accepts but isServiceCategoryName does
   * not): not enough on its own, the charges need a service sign too.
   */
  entertainmentCategory?: boolean;
  /** Whether any of the charges was filed under a category that reads as a fee, tax, transfer or loan. */
  nonSubscriptionCategory?: boolean;
  /** The charges were entered in another currency than their account's (a card charge in dollars or euros). */
  enteredForeign: boolean;
  /** Any of the charges is a taxed transfer to another person. */
  taxedTransfer?: boolean;
}

/**
 * Is a detected pattern an untracked subscription? Monthly or yearly only
 * (a weekly or twice-a-month pattern is a bill or a transfer, and stays in
 * "Looks recurring"), never one that reads as a transfer, fee, tax or loan,
 * and then with one positive sign: a Subscriptions / Streaming category, a
 * known service name (or service words), or a monthly card charge entered in
 * a foreign currency. An Entertainment category alone is no sign - an
 * activity paid twice a month apart is not a service - so a pattern filed
 * there needs the service name or words; a foreign-currency entry does not
 * stand in for them.
 */
export function isSubscriptionPattern(pattern: SubscriptionPatternShape): boolean {
  if (pattern.cadence !== "MONTHLY" && pattern.cadence !== "YEARLY") return false;
  if (pattern.taxedTransfer || pattern.nonSubscriptionCategory || readsAsNonSubscription(pattern.description)) return false;
  if (pattern.subscriptionCategory || readsAsService(pattern.description)) return true;
  if (pattern.entertainmentCategory) return false;
  return pattern.enteredForeign;
}
