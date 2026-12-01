// Study deletion from the 6.0 Files place removes the study from its project
// on Studies and refuses subsequent study reads and exports.
import { expect, test } from '@playwright/test';
import { control, createStudy, rpcCall } from './journey';

test.beforeEach(async ({ request }) => {
  await control(request, 'reset');
});

test('a study without interviews is listed under its project on Studies and deleted from Files', async ({ page }) => {
  const name = `List delete study ${Date.now()}`;
  const { studyId } = await createStudy(page, name);

  await page.goto('/studies');
  await expect(page.getByRole('link', { name })).toBeVisible();

  await page.goto(`/studies/${studyId}/files`);
  await page.getByRole('button', { name: 'Delete study', exact: true }).click();
  await page.getByRole('button', { name: 'Delete study', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Study deleted', exact: true })).toBeVisible();

  await page.goto('/studies');
  await expect(page.getByRole('link', { name })).toHaveCount(0);

  const readReply = await rpcCall<{ status: string }>(page, 'readStudy', { studyId });
  expect(readReply.status).toBe('not-found');
  const exportStatus = await page.evaluate(async (id) => (await fetch(`/api/export/studies/${id}`, { cache: 'no-store' })).status, studyId);
  expect(exportStatus).toBe(404);
});
