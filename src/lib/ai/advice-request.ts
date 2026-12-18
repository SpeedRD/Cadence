/**
 * When a screen asks for AI advice by itself (fix 4: Afford's note under the
 * verdict; fix 5: the subscription review on Recurring): only when AI is on
 * and there is something valid to ask about, and debounced, so a burst of
 * checks makes one call - for the latest - and an answer that arrives after
 * a newer request is dropped. Pure timing logic with no React, so
 * scripts/verify-domain.ts drives it directly.
 */

/** How long a new verdict waits before the advice is asked, so only the latest of several quick checks calls. */
export const ADVICE_DEBOUNCE_MS = 600;

/** Whether to ask at all: AI on (switch and key), a current (not stale) verdict for a valid purchase. */
export function shouldAskAdvice(state: { aiEnabled: boolean; hasVerdict: boolean; stale: boolean; valid: boolean }): boolean {
  return state.aiEnabled && state.hasVerdict && !state.stale && state.valid;
}

/** What the screen shows for an answer: the text, or nothing at all for any failure (AI off, no key, budget spent, a rejected answer). */
export function adviceView<T extends { ok: boolean }>(result: T | null | undefined): Extract<T, { ok: true }> | null {
  return result && result.ok ? (result as Extract<T, { ok: true }>) : null;
}

export interface AdviceScheduler<P> {
  /** Ask for `payload` after the debounce; replaces any request not yet sent, and makes any answer still on its way stale. */
  request(payload: P): void;
  /** Drop the pending request and any answer still on its way. */
  cancel(): void;
}

/**
 * A debounced asker: `ask` runs `delayMs` after the last request(), and
 * `onResult` receives its answer only if no request came after it.
 * `timers` is injectable for the harness.
 */
export function createAdviceScheduler<P, R>(
  ask: (payload: P) => Promise<R>,
  onResult: (result: R | null) => void,
  delayMs = ADVICE_DEBOUNCE_MS,
  timers: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void } = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
): AdviceScheduler<P> {
  let pending: unknown = null;
  let generation = 0;
  return {
    request(payload) {
      generation += 1;
      const mine = generation;
      if (pending !== null) timers.clear(pending);
      pending = timers.set(() => {
        pending = null;
        ask(payload).then(
          (result) => {
            if (mine === generation) onResult(result);
          },
          () => {
            if (mine === generation) onResult(null);
          },
        );
      }, delayMs);
    },
    cancel() {
      generation += 1;
      if (pending !== null) timers.clear(pending);
      pending = null;
    },
  };
}
