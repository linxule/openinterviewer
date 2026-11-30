import { vi } from 'vitest';

/**
 * Where focus is when `drawn()` first holds after `act()`, on a machine so
 * busy that every task of React's scheduler overruns its slice: work React
 * schedules after a commit runs in a later task, after the change is drawn.
 * Focus that follows an awaited reply is on its target here, not on the page.
 */
export async function focusWhenDrawn(drawn: () => boolean, act: () => void): Promise<Element | null> {
  const real = performance.now.bind(performance);
  let late = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => real() + (late += 6));
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const acting = environment.IS_REACT_ACT_ENVIRONMENT;
  try {
    return await new Promise((resolve) => {
      const watch = new MutationObserver(() => {
        if (!drawn()) return;
        watch.disconnect();
        resolve(document.activeElement);
      });
      watch.observe(document.body, { childList: true, subtree: true, characterData: true });
      act();
      environment.IS_REACT_ACT_ENVIRONMENT = false;
    });
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = acting;
    clock.mockRestore();
  }
}
