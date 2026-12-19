// Shared real-handler 6.0 project & People journey: project creation, People
// role invitations across independent researcher accounts, rename, study move
// without advancing study revision, project transcripts & ZIP download, empty
// project deletion, and populated study deletion.
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { expect, type Browser, type Page } from '@playwright/test';
import {
  EDITOR_EMAIL,
  closeParticipant,
  createStudy,
  ensureProject,
  generateLink,
  participantCompletes,
  rpcCall,
} from './journey';

export async function projectsJourney(
  page: Page,
  browser: Browser,
  baseURL: string,
  options: {
    settled: (readings: number) => Promise<void>;
    providerCount: () => Promise<number>;
  },
) {
  const suffix = Date.now().toString();
  const first = await ensureProject(page, `Project first ${suffix}`);
  const second = await ensureProject(page, `Project second ${suffix}`);
  const renamed = `Renamed ${suffix}`;
  const studyName = `Grouped study ${suffix}`;

  const { studyId } = await createStudy(page, studyName, { projectId: first.projectId });
  const linkPath = await generateLink(page, studyId);
  await closeParticipant(await participantCompletes(browser, linkPath));
  await options.settled(1);
  const before = await options.providerCount();

  // Open the project page: invite a colleague with edit access, verify they see the study.
  await page.goto(`/projects/${first.projectId}`);
  await expect(page.getByRole('heading', { name: first.projectName, level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Add a person', exact: true }).click();
  await page.getByLabel('Email address', { exact: true }).fill(EDITOR_EMAIL);
  await page.getByRole('button', { name: 'Add person', exact: true }).click();
  await expect(page.getByText(new RegExp(`Send ${EDITOR_EMAIL} this address`))).toBeVisible();

  const editorContext = await browser.newContext();
  await editorContext.addCookies([{ name: 'oi-e2e-email', value: EDITOR_EMAIL, url: baseURL }]);
  const editorPage = await editorContext.newPage();
  await editorPage.goto('/studies');
  await expect(editorPage.getByRole('link', { name: studyName })).toBeVisible();
  await editorContext.close();

  // Rename project 1.
  await page.getByRole('button', { name: 'Show Project settings', exact: true }).click();
  await page.getByLabel('Project name', { exact: true }).fill(renamed);
  await page.getByRole('button', { name: 'Save name', exact: true }).click();
  await expect(page.getByRole('heading', { name: renamed, level: 1 })).toBeVisible();

  // Move study to project 2; study revision stays 1 and no provider call is made.
  const moveSelect = page.getByRole('combobox', { name: 'Move to project', exact: true });
  if (await moveSelect.isVisible()) {
    await moveSelect.selectOption(second.projectId);
  }
  await page.getByRole('button', { name: 'Move study', exact: true }).click();
  await page.getByRole('button', { name: 'Move study', exact: true }).click();
  await expect(page.getByText(`Moved ${studyName} to ${second.projectName}.`)).toBeVisible();

  const readAfterMove = await rpcCall<{ status: string; study: { revision: number } }>(page, 'readStudy', { studyId });
  expect(readAfterMove).toMatchObject({ status: 'found', study: { revision: 1 } });
  expect(await options.providerCount()).toBe(before);

  // Project 1 is now empty and can be deleted cleanly.
  await page.getByRole('button', { name: 'Delete empty project', exact: true }).click();
  await page.getByRole('button', { name: 'Delete project', exact: true }).click();
  await expect(page.getByText(`Deleted ${renamed}.`, { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Studies', exact: true }).click();
  await expect(page).toHaveURL(/\/studies$/);
  await expect(page.getByRole('link', { name: renamed, exact: true })).toHaveCount(0);

  // Participant link still works after project move; second participant completes.
  await closeParticipant(await participantCompletes(browser, linkPath));
  await options.settled(2);
  const afterParticipants = await options.providerCount();

  // Download project ZIP and project transcripts from the study's Files place.
  await page.goto(`/studies/${studyId}/files`);
  const zipDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download project', exact: true }).click();
  const zipFile = await zipDownload;
  expect(await zipFile.failure()).toBeNull();
  const zip = await JSZip.loadAsync(await readFile((await zipFile.path())!));
  const manifest = JSON.parse(await zip.file('project-manifest.json')!.async('string')) as { complete: boolean; scope: string };
  expect(manifest).toMatchObject({ complete: true, scope: 'project' });

  const mdDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Project transcripts (.md)', exact: true }).click();
  const mdFile = await mdDownload;
  expect(await mdFile.failure()).toBeNull();
  const mdText = await readFile((await mdFile.path())!, 'utf8');
  expect(mdText).toContain(studyName);
  expect(mdText.trimEnd()).toMatch(/<!-- openinterviewer-project-export-v2 complete: [A-Za-z0-9-]+; 1 study; 2 interviews -->$/);
  expect(await options.providerCount()).toBe(afterParticipants);

  // Delete populated study from Files.
  await page.getByRole('button', { name: 'Delete study', exact: true }).click();
  await page.getByRole('button', { name: 'Delete study', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Study deleted', exact: true })).toBeVisible();
  expect((await rpcCall<{ status: string }>(page, 'readStudy', { studyId })).status).toBe('not-found');
}
