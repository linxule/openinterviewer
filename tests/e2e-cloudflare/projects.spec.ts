import { test, expect } from '@playwright/test';
import { control, count, fixtureState } from './journey';
import { projectsJourney } from './projects-journey';

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('artifact projects manage people, preserve participant link authority across moves, and export verified archives', async ({ page, browser, request, baseURL }) => {
  await projectsJourney(page, browser, baseURL!, {
    providerCount: async () => (await fixtureState(request)).calls.length,
    settled: async (readings) => {
      await expect.poll(() => count(request, 'reading'), { timeout: 60_000 }).toBe(readings);
    },
  });
  expect((await fixtureState(request)).refused).toEqual([]);
});
