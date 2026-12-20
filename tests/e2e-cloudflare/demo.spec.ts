import { expect, test, type Page } from '@playwright/test';
import { control, fixtureState } from './journey';

test.use({ viewport: { width: 375, height: 812 } });

type DemoWindow = Window & { demoStorageCalls?: string[] };

type DemoTraffic = { api: string[]; external: string[]; route: string[] };

/** Records every request the demo page makes that would leave component memory, and every Storage call. */
async function recordDemoTraffic(page: Page, baseURL: string): Promise<DemoTraffic> {
  const appOrigin = new URL(baseURL).origin;
  const traffic: DemoTraffic = { api: [], external: [], route: [] };
  page.on('request', (sent) => {
    const url = new URL(sent.url());
    if (url.origin === appOrigin) {
      if (/^\/(p\/)?api\//.test(url.pathname)) traffic.api.push(`${sent.method()} ${url.pathname}`);
      if (sent.headers().rsc === '1' || url.searchParams.has('_rsc') || (sent.isNavigationRequest() && url.pathname !== '/demo')) {
        traffic.route.push(`${sent.method()} ${url.pathname}`);
      }
    } else if (url.protocol === 'http:' || url.protocol === 'https:') {
      traffic.external.push(`${sent.method()} ${url.origin}${url.pathname}`);
    }
  });
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as DemoWindow).demoStorageCalls = calls;
    for (const name of ['getItem', 'setItem', 'removeItem', 'clear'] as const) {
      const storageMethod = Storage.prototype[name];
      Object.defineProperty(Storage.prototype, name, {
        configurable: true,
        value(this: Storage, ...args: string[]) {
          calls.push(name);
          return Reflect.apply(storageMethod, this, args);
        },
      });
    }
  });
  return traffic;
}

async function fitsWidth(page: Page): Promise<boolean> {
  return page.locator('main').evaluate((main) => main.scrollWidth <= main.clientWidth);
}

test('both sides of the public demo stay keyless and reset on reload', async ({ page, request, baseURL }) => {
  await control(request, 'reset');
  const traffic = await recordDemoTraffic(page, baseURL!);

  await page.goto('/demo');
  const studyNav = page.getByRole('navigation', { name: 'Study' });
  const place = (name: string) => studyNav.getByRole('button', { name, exact: true }).click();
  await expect(page.getByText('Scripted demo · nothing leaves this tab')).toBeVisible();
  await expect(page.getByText(/No model runs here/)).toBeVisible();
  await page.getByRole('button', { name: /Reading lists people actually return to/ }).click();
  await expect(page.getByRole('heading', { name: 'Reading lists people actually return to' })).toBeFocused();
  const keeps = page.getByRole('region', { name: 'What the researcher keeps' });
  await expect(keeps).toContainText('Nothing is kept yet.');
  await page.getByText('Español', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Acepto — iniciar la entrevista' })).toBeVisible();
  await page.getByText('English', { exact: true }).click();
  await page.getByRole('button', { name: 'I agree — start interview' }).click();
  await expect(page.getByRole('group', { name: 'Choose Maya’s answer' })).toBeFocused();

  await expect(page.getByTestId('demo-progress')).toContainText('Question 1 of 3');
  await page.getByTestId('demo-choice-project').click();
  await expect(page.getByRole('log')).toContainText('You saved it for a specific future use');
  await expect(keeps.getByTestId('demo-kept-turn-2')).toContainText('It looked useful for a work project');
  await expect(keeps.getByTestId('demo-kept-turn-3')).toContainText('Guide question 2: When you came back, what got in the way?');
  await page.getByTestId('demo-side-researcher').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeFocused();
  await expect(page.getByText(/3 complete/)).toBeVisible();
  await page.getByTestId('demo-side-participant').click();
  await expect(page.getByTestId('demo-progress')).toContainText('Question 2 of 3');

  await page.getByTestId('demo-choice-project-context-lost').click();
  await expect(page.getByRole('log')).toContainText('The reason for saving had faded');
  const ownWords = 'I would keep it if the list showed my own note about why.';
  await page.getByRole('textbox', { name: /Or answer in your own words/ }).fill(ownWords);
  await page.getByRole('button', { name: 'Send this answer' }).click();
  await expect(page.getByTestId('demo-message-ai')).toHaveCount(4);
  await expect(page.getByTestId('demo-progress')).toContainText('Interview complete');

  await expect(keeps.getByRole('heading', { name: 'Reading' })).toBeFocused();
  await expect(keeps.getByRole('heading', { name: 'Reading' })).toBeInViewport();
  await expect(keeps.getByTestId('demo-kept-turn-6')).toContainText(ownWords);
  await expect(keeps.getByTestId('demo-own-words-note')).toContainText('in this demo no model reads what you type');
  await expect(keeps).toContainText('Pre-written for this demo. No model wrote this reading.');
  await expect(keeps.getByRole('heading', { name: 'Lost context creates re-entry work' })).toBeVisible();
  const citation = keeps.getByRole('button', { name: 't.4', exact: true });
  await expect(citation).toHaveAttribute('aria-expanded', 'true');
  await citation.press('Escape');
  await expect(citation).toHaveAttribute('aria-expanded', 'false');
  await expect(keeps.getByRole('link', { name: 'Self-host OpenInterviewer' })).toHaveAttribute('href', '/self-host');

  await page.getByTestId('demo-finish-complete').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Thank you' })).toBeFocused();
  await page.getByRole('button', { name: 'Find Maya’s words in transcripts.md' }).click();
  await expect(page.getByText('## Interview 4', { exact: true })).toBeFocused();
  await expect(page.getByLabel('transcripts.md preview')).toContainText(`> ${ownWords}`);

  await page.getByTestId('demo-side-participant').click();
  await page.getByRole('button', { name: 'Trace the quotation to turn 4' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Interview 4' })).toBeVisible();
  const traced = page.getByTestId('demo-evidence-turn');
  await expect(traced.locator('.trace-draw')).toBeInViewport();
  await expect(traced).toBeFocused();
  await expect(page.getByRole('button', { name: 'Keep', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Replay another path' }).click();
  await page.getByTestId('demo-choice-project').click();
  await page.getByTestId('demo-choice-project-context-lost').click();
  await page.getByTestId('demo-choice-project-own-note').click();
  await page.getByRole('button', { name: 'Trace the quotation to turn 4' }).click();
  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo keep' })).toBeFocused();

  await place('Overview');
  await expect(page.getByText(/4 complete/)).toBeVisible();
  await page.getByRole('button', { name: 'Make a link' }).click();
  await expect(page.getByLabel('Address of Reader panel 2')).toHaveValue(/^https:\/\/demo\.example\/p\//);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Make a link' })).toBeFocused();

  await place('Interview protocol');
  const researcher = page.locator('[data-researcher-scope]');
  // One mark per meaning: the current place and the chosen colour are each a bar, never also underlined.
  for (const chosen of [studyNav.getByRole('button', { name: 'Interview protocol', exact: true }), page.locator('label', { has: page.getByRole('radio', { name: 'Teal' }) })]) {
    await expect(chosen).toHaveCSS('text-decoration-line', 'none');
    await expect(chosen).toHaveCSS('border-bottom-width', '3px');
  }
  await page.getByRole('button', { name: 'Change Participant consent and ending', exact: true }).click();
  const preview = page.getByRole('region', { name: 'What a participant reads' });
  await page.getByText('Night', { exact: true }).click();
  await expect(researcher).toHaveAttribute('data-theme', 'night');
  await expect(researcher.locator('[data-surface="sheet"]').first()).toHaveCSS('background-color', 'rgb(14, 14, 14)');
  await expect(preview).toHaveAttribute('data-theme', 'paper');
  await expect(preview).toHaveCSS('color-scheme', 'light');
  const clause = 'We are studying how people find a saved article again.';
  const clauseInput = page.getByRole('textbox', { name: 'Consent clause 1' });
  await clauseInput.fill(clause);
  await expect(preview).toContainText(clause);
  await clauseInput.press('Escape');
  await expect(page.locator('#demo-consent-editor')).toHaveAttribute('data-stage', 'settled');
  await expect(page.locator('#demo-consent-editor').getByText('Changed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved as version 2. Anyone opening the participant link now will see this version.')).toBeFocused();
  await expect(page.locator('#demo-consent-editor').getByText('Changed', { exact: true })).toHaveCount(0);

  await place('Analysis protocol');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Codebook/ })).toBeFocused();
  await page.getByRole('button', { name: '+ Add code', exact: true }).click();
  await page.getByRole('textbox', { name: 'Code 7', exact: true }).fill('Reading cue');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Analysis models/ })).toBeFocused();
  await page.locator('#demo-analysis-shared-effort').selectOption('high');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#demo-analysis-models')).toHaveAttribute('data-stage', 'settled');

  await place('Interviews');
  await page.getByRole('searchbox', { name: 'Search interviews' }).fill('4f8a2c91');
  const kept = page.getByRole('list', { name: 'Interviews', exact: true });
  await expect(kept.getByRole('button')).toHaveCount(1);

  await place('Analysis');
  await expect(page.getByText('Supporting passages from 3 of 4 interviews')).toBeVisible();
  const matrix = page.getByRole('table', { name: 'Codes across interviews' });
  await expect(matrix.getByRole('row', { name: /Intent at save time/ }).getByRole('cell').last()).toHaveText('1');
  expect(await fitsWidth(page)).toBe(true);

  await place('Files');
  await expect(page.getByLabel('transcripts.md preview')).toContainText('4f8a2c91');
  await page.getByText('interview-protocol.md', { exact: true }).click();
  await expect(page.getByLabel('interview-protocol.md preview')).toContainText(
    '# Reading lists people actually return to — interview protocol',
  );
  await page.getByText('analysis-protocol.md', { exact: true }).click();
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText(
    '# Reading lists people actually return to — analysis protocol',
  );
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText('**Reading cue**');
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText('(high reasoning)');
  await page.getByText('readings.csv', { exact: true }).click();
  await expect(page.getByLabel('readings.csv preview')).toContainText(
    '"interview","reference","source","requested_provider","requested_model","requested_effort","theme","evidence_turn"',
  );
  await expect(page.getByLabel('readings.csv preview')).toContainText(
    '"4","4f8a2c91","live","gemini","gemini-4-hydrogen","medium","Lost context creates re-entry work","4"',
  );
  await page.getByText('passages.csv', { exact: true }).click();
  await expect(page.getByLabel('passages.csv preview')).toContainText('Intent at save time');
  await page.getByText('consent-en.md', { exact: true }).click();
  await expect(page.getByLabel('consent-en.md preview')).toContainText(clause);
  await expect(page.locator('svg')).toHaveCount(0);
  expect(await page.evaluate(() => (window as DemoWindow).demoStorageCalls)).toEqual([]);

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'See an interview from both sides' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toHaveCount(0);
  await page.getByRole('button', { name: /Teachers bringing generative AI/ }).click();
  await page.getByTestId('demo-side-researcher').click();
  await expect(page.getByText('Version 1')).toBeVisible();
  await expect(page.getByText(/3 complete/)).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Paper' })).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem('oi-theme'))).toBeNull();

  expect(traffic).toEqual({ api: [], external: [], route: [] });
  const state = await fixtureState(request);
  expect(state.inbound).toEqual([]);
  expect(state.calls).toEqual([]);
  expect(state.refused).toEqual([]);

  // Positive control: the fixture sees an API call when the browser lane makes one.
  expect((await request.get('/api/health/ready')).status()).toBe(200);
  expect((await fixtureState(request)).inbound).toEqual(['GET /api/health/ready']);
});

test('researcher-first demo walkthrough covers docx import, model comparison, codebook promotion, and transcript Q&A without network or storage', async ({ page, request, baseURL }) => {
  await control(request, 'reset');
  const traffic = await recordDemoTraffic(page, baseURL!);
  await page.goto('/demo');
  const studyNav = page.getByRole('navigation', { name: 'Study' });
  const place = (name: string) => studyNav.getByRole('button', { name, exact: true }).click();

  await page.getByRole('button', { name: 'Or open a study as its researcher', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Demo perspective' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset demo', exact: true })).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  await expect(page.locator('svg')).toHaveCount(0);

  await place('Interviews');
  await page.getByRole('button', { name: 'Import sample transcript (.docx)', exact: true }).click();
  await expect(
    page.getByText('Imported Interview 5 · English department chair (dept-chair-interview.docx). No reading yet.'),
  ).toBeFocused();
  expect(await fitsWidth(page)).toBe(true);
  await page.getByRole('button', { name: 'Get reading for 1 unread interview', exact: true }).click();
  await expect(page.getByText('Interview 5 now has a reading, pre-written for this demo.')).toBeFocused();
  expect(await fitsWidth(page)).toBe(true);
  await page.getByRole('button', { name: /Interview 5 · English department chair/ }).click();

  await page.getByRole('button', { name: 'Compare with claude-sonnet-5-5', exact: true }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Compared with claude-sonnet-5-5' })).toBeFocused();
  await expect(page.getByText('Pre-written for this demo. No model wrote this reading.')).toHaveCount(2);
  expect(await fitsWidth(page)).toBe(true);

  await page.getByRole('button', { name: 't.4, trace in transcript', exact: true }).click();
  const tracedContrast = page.getByTestId('demo-evidence-turn');
  await expect(tracedContrast).toBeFocused();
  await expect(tracedContrast.locator('.trace-draw')).toBeInViewport();

  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo keep', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Add to codebook', exact: true }).click();
  await expect(page.getByText('Added “Department norm” to the codebook. Saved as version 2.')).toBeFocused();
  await expect(page.getByRole('button', { name: 'Add to codebook', exact: true })).toHaveCount(0);

  await place('Analysis protocol');
  await page.getByRole('button', { name: 'Change Analysis models', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use the same model and thinking level for all analysis tasks' }).uncheck();
  await page.locator('#demo-analysis-reading-effort').selectOption('high');
  await page.locator('#demo-analysis-crosscase-effort').selectOption('xhigh');
  await page.locator('#demo-analysis-explore-effort').selectOption('low');
  expect(await fitsWidth(page)).toBe(true);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved as version 3.')).toBeFocused();

  await place('Analysis');
  const matrix = page.getByRole('table', { name: 'Codes across interviews' });
  await expect(matrix.getByRole('rowheader', { name: /· proposed/ })).toHaveCount(0);
  await expect(matrix.getByRole('row', { name: /^Department norm/ }).getByRole('cell').last()).toHaveText('1');
  await page.getByText('Ask about whole transcripts', { exact: true }).click();
  const question = 'How do teachers decide where generative AI stops in their classes?';
  await page.getByRole('button', { name: question, exact: true }).click();
  await expect(page.getByRole('heading', { level: 3, name: question })).toBeFocused();
  await expect(page.getByText(/Pre-written for this demo\. No model answered this question\./)).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);

  await page.getByRole('button', { name: 'Interview 5 · t.6', exact: true }).click();
  const askCitation = page.getByRole('region', { name: 'Interview 5 · t.6' });
  await askCitation.getByRole('button', { name: 'Trace in interview', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Interview 5' })).toBeVisible();
  const tracedAsk = page.getByTestId('demo-evidence-turn');
  await expect(tracedAsk).toBeFocused();
  await expect(tracedAsk.locator('.trace-draw')).toBeInViewport();

  await place('Files');
  await page.getByText('analysis-protocol.md', { exact: true }).click();
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText('**Department norm**');
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText(
    '- Reading model: gemini:gemini-4-hydrogen (high reasoning)',
  );
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText(
    '- Comparison model: gemini:gemini-4-hydrogen (xhigh reasoning)',
  );
  await expect(page.getByLabel('analysis-protocol.md preview')).toContainText(
    '- Explore model: gemini:gemini-4-hydrogen (low reasoning)',
  );
  await page.getByText('readings.csv', { exact: true }).click();
  await expect(page.getByLabel('readings.csv preview')).toContainText(
    '"interview","reference","source","requested_provider","requested_model","requested_effort","theme","evidence_turn"',
  );
  await expect(page.getByLabel('readings.csv preview')).toContainText(
    '"5","b47c1e93","imported","gemini","gemini-4-hydrogen","medium","One hallway needed shared habits, not one rule","4"',
  );
  await expect(page.getByLabel('readings.csv preview')).toContainText(
    '"5","b47c1e93","imported","claude","claude-sonnet-5-5","high","Assignment-level expectations replace blanket policy","6"',
  );
  expect(await fitsWidth(page)).toBe(true);

  await expect(page.locator('svg')).toHaveCount(0);
  expect(await page.evaluate(() => (window as DemoWindow).demoStorageCalls)).toEqual([]);
  expect(traffic).toEqual({ api: [], external: [], route: [] });
  const state = await fixtureState(request);
  expect(state.inbound).toEqual([]);
  expect(state.calls).toEqual([]);
  expect(state.refused).toEqual([]);
});
