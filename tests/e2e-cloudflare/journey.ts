// Shared steps for the Cloudflare production-artifact 6.0 browser specs: the
// synthetic fixture controls in server.mjs and the researcher/participant
// journeys through the real 6.0 UI.
import { expect, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';
import { ANSWER, GREETING } from './fixtureData.mjs';

export const OWNER_EMAIL = 'ana.silva@uni.example';
export const EDITOR_EMAIL = 'ben.okafor@uni.example';

export type RpcExchange = {
  method: string;
  input: Record<string, unknown> | null;
  status: number;
  reply: Record<string, unknown> | null;
  replyLost: boolean;
};

export type FixtureState = {
  calls: Array<{
    operation: string;
    model: string;
    status: number;
    hasImage?: boolean;
    observations?: string;
    leakedSecretInput?: boolean;
  }>;
  refused: string[];
  pendingReadingFailures: number;
  heldReading: number;
  inbound: string[];
  rpc: RpcExchange[];
};

export async function fixtureState(request: APIRequestContext): Promise<FixtureState> {
  return (await request.get('/__fixture/state')).json();
}

export async function count(request: APIRequestContext, operation: string): Promise<number> {
  return (await fixtureState(request)).calls.filter((call) => call.operation === operation).length;
}

export async function control(request: APIRequestContext, action: string): Promise<void> {
  const response = await request.post(`/__fixture/${action}`);
  expect(response.ok()).toBe(true);
}

export async function rpcCall<T = Record<string, unknown>>(page: Page, method: string, input: Record<string, unknown> = {}): Promise<T> {
  return page.evaluate(async ({ m, i }) => {
    const response = await fetch('/api/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: m, input: i }),
    });
    return await response.json() as T;
  }, { m: method, i: input });
}

export async function ensureProject(page: Page, name = `Project ${Date.now()}`): Promise<{ projectId: string; projectName: string }> {
  await page.goto('/studies');
  await expect(page.getByRole('heading', { name: 'Studies', level: 1 })).toBeVisible();
  const openCreate = page.getByRole('button', { name: 'Create project', exact: true });
  // When no project exists yet, the form is already open with a submit button; when projects exist, the button opens the form first.
  const nameInput = page.getByLabel('Project name', { exact: true });
  await expect(nameInput.or(openCreate).first()).toBeVisible();
  if (!(await nameInput.isVisible())) {
    await openCreate.click();
  }
  await nameInput.fill(name);
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  const projectLink = page.getByRole('link', { name, exact: true });
  await expect(projectLink).toBeVisible();
  const href = await projectLink.getAttribute('href');
  expect(href).toMatch(/^\/projects\/[0-9a-f-]+$/);
  return { projectId: href!.split('/').pop()!, projectName: name };
}

export async function openStage(page: Page, id: string): Promise<Locator> {
  const stage = page.locator(`#${id}`);
  await expect(stage).toBeVisible();
  if ((await stage.getAttribute('data-stage')) === 'settled') {
    await stage.getByRole('button', { name: /^Change\b/ }).click();
  }
  await expect(stage).toHaveAttribute('data-stage', 'open');
  return stage;
}

export async function createStudy(
  page: Page,
  name = `Cloudflare study ${Date.now()}`,
  options: {
    projectId?: string;
    voice?: 'off' | 'device';
    codeLabel?: string;
    startWith?: 'import' | 'interview-protocol' | 'analysis-protocol';
  } = {},
): Promise<{ studyUrl: string; studyId: string; projectId: string }> {
  const projectId = options.projectId ?? (await ensureProject(page)).projectId;
  await page.goto(`/studies/new?project=${encodeURIComponent(projectId)}`);
  await expect(page.getByRole('heading', { name: 'New study', level: 1 })).toBeVisible();
  await page.getByLabel('Study name', { exact: true }).fill(name);
  await page.getByLabel(/^Research question/).fill('How do people resume research after a break?');

  if (options.startWith === 'import') {
    await page
      .locator('label.segment', { has: page.getByRole('radio', { name: 'Import transcripts', exact: true }) })
      .click();
    await expect(page.getByRole('radio', { name: 'Import transcripts', exact: true })).toBeChecked();
  } else if (options.startWith === 'analysis-protocol') {
    await page
      .locator('label.segment', { has: page.getByRole('radio', { name: 'Design analysis protocol', exact: true }) })
      .click();
    await expect(page.getByRole('radio', { name: 'Design analysis protocol', exact: true })).toBeChecked();
  }

  const submitButton = page
    .locator('main button[type="submit"]')
    .or(page.getByRole('main').getByRole('button', { name: /^(Create|Start|Continue|Save)/ }))
    .first();
  await submitButton.click();

  if (options.startWith === 'import') {
    await expect(page).toHaveURL(/\/studies\/[0-9a-f-]+\/interviews\?import=1$/);
  } else if (options.startWith === 'analysis-protocol') {
    await expect(page).toHaveURL(/\/studies\/[0-9a-f-]+\/analysis-protocol$/);
  } else {
    await expect(page).toHaveURL(/\/studies\/[0-9a-f-]+\/interview-protocol$/);
  }
  const studyId = new URL(page.url()).pathname.split('/')[2];

  if (options.voice === 'device') {
    if (!new URL(page.url()).pathname.endsWith('/interview-protocol')) {
      await page.goto(`/studies/${studyId}/interview-protocol`);
    }
    const voiceStage = await openStage(page, 'voice');
    await voiceStage.getByRole('radio', { name: /Participant’s computer/ }).check();
    const offerButton = voiceStage.getByRole('button', { name: 'Add this sentence to the consent page', exact: true });
    if (await offerButton.isVisible()) await offerButton.click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(/Saved as version \d+\./)).toBeVisible();
  }

  if (options.codeLabel) {
    await page.goto(`/studies/${studyId}/analysis-protocol#codebook`);
    const codebookStage = await openStage(page, 'codebook');
    await codebookStage.getByRole('button', { name: /^(Add a code|Add code|\+ Add code)$/ }).first().click();
    await codebookStage.getByLabel(/^(Code|Code name|Label|New code)$/).first().fill(options.codeLabel);
    const doneBtn = codebookStage.getByRole('button', { name: 'Done', exact: true });
    if (await doneBtn.isVisible()) await doneBtn.click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(/Saved as version \d+\./)).toBeVisible();
  }

  return { studyUrl: `/studies/${studyId}`, studyId, projectId };
}

export async function generateLink(page: Page, studyId?: string): Promise<string> {
  if (studyId) {
    await page.goto(`/studies/${studyId}`);
  } else if (!/\/studies\/[0-9a-f-]+$/.test(new URL(page.url()).pathname)) {
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/studies\/[0-9a-f-]+$/);
  }
  const resolvedStudyId = studyId ?? new URL(page.url()).pathname.split('/')[2];
  await page.getByRole('button', { name: 'Make a link', exact: true }).click();
  await page.getByRole('button', { name: 'Make link', exact: true }).click();
  const linkInput = page.locator('input[readonly]');
  await expect(linkInput).toHaveValue(/\/p\/[A-Za-z0-9_-]{43}$/);
  const participantLink = await linkInput.inputValue();
  expect(new URL(participantLink).origin).toBe('https://workflow.example.test');

  const read = await rpcCall<{ status: string; study?: { collecting: string } }>(page, 'readStudy', {
    studyId: resolvedStudyId,
  });
  if (read.study?.collecting !== 'open') {
    const resumeButton = page
      .getByRole('button', {
        name: /^(Take participants again|Open for live interviews|Open collection|Start taking participants)$/i,
      })
      .first();
    if (await resumeButton.isVisible()) {
      await resumeButton.click();
      await expect
        .poll(async () => {
          const next = await rpcCall<{ study?: { collecting: string } }>(page, 'readStudy', {
            studyId: resolvedStudyId,
          });
          return next.study?.collecting;
        })
        .toBe('open');
    } else {
      await rpcCall(page, 'setCollecting', { studyId: resolvedStudyId, collecting: 'open' });
    }
  }

  return new URL(participantLink).pathname;
}

export async function participantCompletes(browser: Browser, linkPath: string): Promise<Page> {
  const context = await browser.newContext();
  const participant = await context.newPage();
  await participant.goto(linkPath);
  await participant.getByRole('button', { name: 'I consent — begin the interview', exact: true }).click();
  await expect(participant.getByText(GREETING, { exact: true })).toBeVisible();
  await participant.getByLabel('Your response', { exact: true }).fill(ANSWER);
  await participant.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(participant.getByRole('heading', { name: 'Thank you', exact: true })).toBeVisible();
  await expect(participant.getByText('Your interview is saved. You can close this page.', { exact: true })).toBeVisible();
  return participant;
}

export async function closeParticipant(participant: Page): Promise<void> {
  await participant.context().close();
}

export async function pressUntilFocused(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 60; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

export async function expectFocusRing(target: Locator): Promise<void> {
  expect(await target.evaluate((element) => (
    element.matches(':focus-visible') && getComputedStyle(element).outlineStyle !== 'none'
  ))).toBe(true);
}
