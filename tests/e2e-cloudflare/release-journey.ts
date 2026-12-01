// Shared 6.0 Analysis ("Ask about whole transcripts" & "Compare marked
// passages") and Files deletion journeys.
import { expect, type Page } from '@playwright/test';
import { EXPLORATION_TEXT, UNSAID } from './fixtureData.mjs';
import { rpcCall } from './journey';

export const EXPLORATION_QUESTION = 'Generate three provisional archetypes and show the evidence and exceptions.';

export async function askWholeTranscripts(page: Page, studyId: string): Promise<void> {
  await page.goto(`/studies/${studyId}/analysis`);
  await page.getByText('Ask about whole transcripts', { exact: true }).click();
  await page.getByLabel('Question', { exact: true }).fill(EXPLORATION_QUESTION);

  const path = `/api/studies/${studyId}/ask`;
  const responded = page.waitForResponse((response) => new URL(response.url()).pathname === path && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Ask transcripts', exact: true }).click();
  expect((await responded).status()).toBe(200);

  await expect(page.getByText(EXPLORATION_TEXT, { exact: true })).toBeVisible();
  await expect(page.getByText(`“${UNSAID}”`, { exact: true })).toBeVisible();
}

export async function deletePopulatedStudy(page: Page, studyId: string): Promise<void> {
  await page.goto(`/studies/${studyId}/files`);
  await page.getByRole('button', { name: 'Delete study', exact: true }).click();
  await page.getByRole('button', { name: 'Delete study', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Study deleted', exact: true })).toBeVisible();

  const studyRead = await rpcCall<{ status: string }>(page, 'readStudy', { studyId });
  expect(studyRead.status).toBe('not-found');
  const exportStatus = await page.evaluate(async (id) => (await fetch(`/api/export/studies/${id}`, { cache: 'no-store' })).status, studyId);
  expect(exportStatus).toBe(404);
}
