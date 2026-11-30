import { describe, expect, it } from 'vitest';
import {
  readStudyMutationBody,
  STUDY_MUTATION_MAX_BYTES,
  validateStudyConfig,
  validateStudyConfigForCreate,
  validateStudyConfigUpdate,
} from '@/lib/studyConfigValidation';
import { CONSENT_TEXT_PLACEHOLDER_ERROR } from '@/lib/consentText';
import { THANK_YOU_TEXT_PLACEHOLDER_ERROR } from '@/lib/thankYouText';
import { copyStudyConfiguration } from '@/lib/researcherStudyDraft';
import { studyConfigEqual } from '@/lib/studyConfigEquality';
import { makeStudyConfig } from '../fixtures/models';

describe('validateStudyConfig', () => {
  it('accepts a complete bounded configuration', () => {
    const config = makeStudyConfig({
      linksEnabled: true,
      linkExpiration: '30days',
      enableReasoning: false,
    });

    expect(validateStudyConfig(config)).toEqual({ ok: true, config });
  });

  it('rejects unknown top-level and nested profile fields', () => {
    expect(validateStudyConfig({
      ...makeStudyConfig(),
      injected: true,
    })).toMatchObject({ ok: false });

    const config = makeStudyConfig();
    expect(validateStudyConfig({
      ...config,
      profileSchema: [{ ...config.profileSchema[0], injected: true }],
    })).toMatchObject({ ok: false, error: 'Invalid profile schema' });
  });

  it('bounds required strings, arrays, and nested profile values', () => {
    expect(validateStudyConfig(makeStudyConfig({ name: ' ' }))).toMatchObject({ ok: false });
    expect(validateStudyConfig(makeStudyConfig({
      coreQuestions: Array.from({ length: 51 }, () => 'Question?'),
    }))).toMatchObject({ ok: false });
    expect(validateStudyConfig(makeStudyConfig({
      profileSchema: [{
        id: 'role',
        label: 'Role',
        extractionHint: 'Role hint',
        required: true,
        options: Array.from({ length: 21 }, (_, index) => `Option ${index}`),
      }],
    }))).toMatchObject({ ok: false, error: 'Invalid profile schema' });
    expect(validateStudyConfig(makeStudyConfig({
      profileSchema: [
        { id: 'role', label: 'Role', extractionHint: 'Role hint', required: true },
        { id: 'role', label: 'Duplicate', extractionHint: 'Duplicate ID', required: false },
      ],
    }))).toMatchObject({ ok: false, error: 'Invalid profile schema' });
  });

  it('enforces provider/model compatibility and enums', () => {
    const missingProvider = makeStudyConfig();
    delete missingProvider.aiProvider;
    expect(validateStudyConfig(missingProvider)).toMatchObject({
      ok: false,
      error: 'AI model is not compatible with the selected provider',
    });
    const missingModel = makeStudyConfig();
    delete missingModel.aiModel;
    expect(validateStudyConfig(missingModel)).toMatchObject({
      ok: false,
      error: 'AI model is not compatible with the selected provider',
    });
    // Shape, not membership: whether the provider serves a model is its own answer.
    expect(validateStudyConfig(makeStudyConfig({
      aiProvider: 'gemini',
      aiModel: 'unlisted-model',
    }))).toMatchObject({ ok: true });
    expect(validateStudyConfig(makeStudyConfig({
      aiProvider: 'gemini',
      aiModel: ' ',
    }))).toMatchObject({
      ok: false,
      error: 'AI model is not compatible with the selected provider',
    });
    expect(validateStudyConfig({
      ...makeStudyConfig(),
      linkExpiration: 'tomorrow',
    })).toMatchObject({ ok: false, error: 'Invalid link expiration' });
    expect(validateStudyConfig({
      ...makeStudyConfig(),
      aiBehavior: 'unbounded',
    })).toMatchObject({ ok: false, error: 'Invalid AI behavior' });
  });

  it('accepts the two provider commitments or none, and nothing else', () => {
    expect(validateStudyConfig(makeStudyConfig({ aiProviderCommitment: 'fixed' }))).toMatchObject({ ok: true });
    expect(validateStudyConfig(makeStudyConfig({ aiProviderCommitment: 'may-change' }))).toMatchObject({ ok: true });
    expect(validateStudyConfig(makeStudyConfig())).toMatchObject({ ok: true });
    expect(validateStudyConfig({ ...makeStudyConfig(), aiProviderCommitment: 'sometimes' }))
      .toMatchObject({ ok: false, error: 'Invalid AI provider commitment' });
  });

  it('accepts bounded custom OpenRouter slugs but never automatic routing', () => {
    const custom = makeStudyConfig({
      aiProvider: 'openrouter',
      aiModel: 'qwen/qwen3.6-plus',
      enableReasoning: true,
    });
    expect(validateStudyConfig(custom)).toEqual({ ok: true, config: custom });

    expect(validateStudyConfig(makeStudyConfig({
      aiProvider: 'openrouter',
      aiModel: 'openrouter/auto',
    }))).toMatchObject({
      ok: false,
      error: 'AI model is not compatible with the selected provider',
    });
    expect(validateStudyConfig(makeStudyConfig({
      aiProvider: 'openrouter',
      aiModel: '../not-a-provider/model',
    }))).toMatchObject({ ok: false });
  });

  it('requires bounded server IDs and timestamps', () => {
    expect(validateStudyConfig(makeStudyConfig({ id: '../study' }))).toMatchObject({
      ok: false,
      error: 'Invalid study ID',
    });
    expect(validateStudyConfig(makeStudyConfig({ createdAt: Number.MAX_SAFE_INTEGER + 1 }))).toMatchObject({
      ok: false,
      error: 'Invalid study creation timestamp',
    });
  });
});

describe('server-owned StudyConfig fields', () => {
  it('replaces create placeholders before strict validation', () => {
    const input = makeStudyConfig({ id: '../client-value', createdAt: -1 });
    const result = validateStudyConfigForCreate(input, { id: 'server-id', createdAt: 123 });

    expect(result).toMatchObject({
      ok: true,
      config: { id: 'server-id', createdAt: 123 },
    });
  });

  it('rejects update attempts to change server-owned identity', () => {
    const current = makeStudyConfig({ id: 'server-id', createdAt: 123 });

    expect(validateStudyConfigUpdate(current, { id: 'other-id' }, undefined)).toMatchObject({
      ok: false,
      error: 'Study ID is server-owned and cannot be changed',
    });
    expect(validateStudyConfigUpdate(current, { createdAt: 456 }, undefined)).toMatchObject({
      ok: false,
      error: 'Study creation timestamp is server-owned and cannot be changed',
    });
  });

  it('merges partial edits, ignores embedded link status, and validates the result', () => {
    const current = makeStudyConfig({
      id: 'server-id',
      createdAt: 123,
      linksEnabled: false,
    });
    const result = validateStudyConfigUpdate(current, {
      name: 'Updated study',
      linksEnabled: true,
    }, undefined);

    expect(result).toMatchObject({
      ok: true,
      config: { name: 'Updated study', linksEnabled: false },
    });
    expect(validateStudyConfigUpdate(current, { injected: true }, undefined)).toMatchObject({
      ok: false,
      error: 'Invalid study configuration fields',
    });
  });
});

describe('consent text placeholder guard', () => {
  it('rejects a bracketed consent text on create, but the read path still accepts it', () => {
    const input = makeStudyConfig({ consentText: 'Understand [research topic] better.' });

    expect(validateStudyConfigForCreate(input, { id: 'server-id', createdAt: 123 })).toEqual({
      ok: false,
      error: CONSENT_TEXT_PLACEHOLDER_ERROR,
    });
    // The read path (canonicalStudy, researcherContext, generate-link) must keep
    // serving studies stored before this slice with the bracketed default.
    expect(validateStudyConfig({ ...input, id: 'server-id', createdAt: 123 })).toMatchObject({ ok: true });
  });

  it('rejects a bracketed consent text on update', () => {
    const current = makeStudyConfig({ id: 'server-id', createdAt: 123 });

    expect(
      validateStudyConfigUpdate(current, { consentText: 'Understand [research topic] better.' }, undefined)
    ).toEqual({ ok: false, error: CONSENT_TEXT_PLACEHOLDER_ERROR });
  });
});

describe('researcherContact', () => {
  it('accepts a bounded contact string', () => {
    const config = makeStudyConfig({ researcherContact: 'Dr. Amara Osei · research@university.edu' });
    expect(validateStudyConfig(config)).toEqual({ ok: true, config });
  });

  it('rejects a contact string over 200 characters', () => {
    const config = makeStudyConfig({ researcherContact: 'x'.repeat(201) });
    expect(validateStudyConfig(config)).toMatchObject({
      ok: false,
      error: 'Researcher contact must be 200 characters or fewer',
    });
  });

  it('rejects an empty-string contact (the field is either absent or has content)', () => {
    const config = makeStudyConfig({ researcherContact: '' });
    expect(validateStudyConfig(config)).toMatchObject({
      ok: false,
      error: 'Researcher contact must be 200 characters or fewer',
    });
  });

  it('validates on all three entry points when the key is absent — the bound is vacuous on the entire read path', () => {
    const config = makeStudyConfig();
    delete config.researcherContact;
    expect(validateStudyConfig(config)).toMatchObject({ ok: true });
    expect(validateStudyConfigForCreate(config, { id: 'server-id', createdAt: config.createdAt }))
      .toMatchObject({ ok: true });
    const current = makeStudyConfig({ id: 'server-id', createdAt: 123 });
    delete current.researcherContact;
    expect(validateStudyConfigUpdate(current, {}, undefined)).toMatchObject({ ok: true });
  });
});

describe('thankYouText', () => {
  it('accepts a bounded thank-you text', () => {
    const config = makeStudyConfig({ thankYouText: 'Thank you for taking part.' });
    expect(validateStudyConfig(config)).toEqual({ ok: true, config });
  });

  it('rejects thank-you text over 4000 characters and accepts exactly 4000', () => {
    const tooLong = makeStudyConfig({ thankYouText: 'x'.repeat(4_001) });
    expect(validateStudyConfig(tooLong)).toMatchObject({
      ok: false,
      error: 'Thank-you screen must be 4000 characters or fewer',
    });
    const exact = makeStudyConfig({ thankYouText: 'x'.repeat(4_000) });
    expect(validateStudyConfig(exact)).toMatchObject({ ok: true });
  });

  it('create and update both refuse a bracketed placeholder', () => {
    const withPlaceholder = makeStudyConfig({ thankYouText: 'Thanks for joining [study name].' });
    expect(validateStudyConfigForCreate(withPlaceholder, { id: 'server-id', createdAt: withPlaceholder.createdAt }))
      .toMatchObject({ ok: false, error: THANK_YOU_TEXT_PLACEHOLDER_ERROR });

    const current = makeStudyConfig({ id: 'server-id', createdAt: 123 });
    expect(validateStudyConfigUpdate(current, { thankYouText: 'Thanks for joining [study name].' }, undefined))
      .toMatchObject({ ok: false, error: THANK_YOU_TEXT_PLACEHOLDER_ERROR });
  });

  it('create and update both accept an absent thankYouText', () => {
    const config = makeStudyConfig();
    delete config.thankYouText;
    expect(validateStudyConfigForCreate(config, { id: 'server-id', createdAt: config.createdAt }))
      .toMatchObject({ ok: true });
    const current = makeStudyConfig({ id: 'server-id', createdAt: 123 });
    expect(validateStudyConfigUpdate(current, {}, undefined)).toMatchObject({ ok: true });
  });

  it('plain validateStudyConfig is placeholder-tolerant — a study saved before this slice must still serve participants', () => {
    const config = makeStudyConfig();
    delete config.thankYouText;
    expect(validateStudyConfig(config)).toMatchObject({ ok: true });

    const withPlaceholder = makeStudyConfig({ thankYouText: 'Thanks for joining [study name].' });
    expect(validateStudyConfig(withPlaceholder)).toMatchObject({ ok: true });
  });
});

describe('readStudyMutationBody', () => {
  it('accepts only the operation-specific top-level fields', async () => {
    const createRequest = new Request('http://localhost/api/studies', {
      method: 'POST',
      body: JSON.stringify({ config: makeStudyConfig() }),
    });
    await expect(readStudyMutationBody(createRequest, 'create')).resolves.toMatchObject({
      ok: true,
      body: { config: expect.any(Object) },
    });

    const unknownFieldRequest = new Request('http://localhost/api/studies', {
      method: 'POST',
      body: JSON.stringify({ config: makeStudyConfig(), confirmed: true }),
    });
    await expect(readStudyMutationBody(unknownFieldRequest, 'create')).resolves.toEqual({
      ok: false,
      status: 400,
      error: 'Invalid request body fields',
    });
  });

  it('rejects invalid control types and oversized JSON before parsing', async () => {
    const invalidControlRequest = new Request('http://localhost/api/studies/id', {
      method: 'PUT',
      body: JSON.stringify({ linksEnabled: 'yes' }),
    });
    await expect(readStudyMutationBody(invalidControlRequest, 'update')).resolves.toMatchObject({
      ok: false,
      status: 400,
    });

    const oversizedRequest = new Request('http://localhost/api/studies', {
      method: 'POST',
      headers: { 'Content-Length': String(STUDY_MUTATION_MAX_BYTES + 1) },
      body: '{}',
    });
    await expect(readStudyMutationBody(oversizedRequest, 'create')).resolves.toEqual({
      ok: false,
      status: 413,
      error: 'Request body is too large',
    });
  });
});


describe('interviewerInstructions', () => {
  it.each(['Use everyday words.', 'x'.repeat(4000), 'Use [their words].'])('accepts bounded instructions, including brackets', (interviewerInstructions) => {
    const config = makeStudyConfig({ interviewerInstructions });
    expect(validateStudyConfig(config)).toEqual({ ok: true, config });
    expect(validateStudyConfigForCreate(config, { id: config.id, createdAt: config.createdAt })).toMatchObject({ ok: true });
    expect(validateStudyConfigUpdate(makeStudyConfig(), { interviewerInstructions }, undefined)).toMatchObject({ ok: true });
  });

  it.each(['x'.repeat(4001), '', '  \n ', 42, null, {}, []])('rejects invalid instructions (%j)', (interviewerInstructions) => {
    const config = { ...makeStudyConfig(), interviewerInstructions };
    const error = { ok: false, error: 'Interviewer instructions must be 4000 characters or fewer' };
    expect(validateStudyConfig(config)).toEqual(error);
    expect(validateStudyConfigForCreate(config, { id: config.id, createdAt: config.createdAt })).toEqual(error);
    if (interviewerInstructions !== '') {
      expect(validateStudyConfigUpdate(makeStudyConfig(), { interviewerInstructions }, undefined)).toEqual(error);
    }
  });

  it('accepts omission on all entry points', () => {
    const config = makeStudyConfig();
    expect(validateStudyConfig(config)).toMatchObject({ ok: true });
    expect(validateStudyConfigForCreate(config, { id: config.id, createdAt: config.createdAt })).toMatchObject({ ok: true });
    expect(validateStudyConfigUpdate(config, {}, undefined)).toMatchObject({ ok: true });
  });

  it.each(['thankYouText', 'interviewerInstructions'] as const)('%s preserves omission and deletes the field on an empty-string wire update', (field) => {
    const config = makeStudyConfig({ [field]: 'Existing text.' });
    expect(validateStudyConfigUpdate(config, {}, undefined)).toMatchObject({ ok: true, config: { [field]: 'Existing text.' } });
    expect(validateStudyConfigUpdate(config, { [field]: undefined }, undefined)).toMatchObject({ ok: true, config: { [field]: undefined } });
    const cleared = validateStudyConfigUpdate(config, JSON.parse(JSON.stringify({ [field]: '' })), undefined);
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.config).not.toHaveProperty(field);
    expect(validateStudyConfigForCreate({ ...config, [field]: '' }, { id: config.id, createdAt: config.createdAt }).ok).toBe(false);
    // JSON omits undefined: the existing wire contract cannot clear by omission.
    expect(validateStudyConfigUpdate(config, JSON.parse(JSON.stringify({ [field]: undefined })), undefined))
      .toMatchObject({ ok: true, config: { [field]: 'Existing text.' } });
  });
});


describe('voice input configuration', () => {
  it.each(['off', 'installation', 'browser', 'device'] as const)('accepts %s on canonical, create and update paths', voiceInput => {
    const config = makeStudyConfig({ voiceInput });
    expect(validateStudyConfig(config)).toMatchObject({ ok: true, config: { voiceInput } });
    expect(validateStudyConfigForCreate(config, { id: config.id, createdAt: config.createdAt })).toMatchObject({ ok: true, config: { voiceInput } });
    expect(validateStudyConfigUpdate(makeStudyConfig(), { voiceInput }, undefined)).toMatchObject({ ok: true, config: { voiceInput } });
  });
  it.each(['cloud', '', null, true, {}, []])('fails closed for an unknown voice input %j', voiceInput => {
    expect(validateStudyConfig({ ...makeStudyConfig(), voiceInput })).toEqual({ ok: false, error: 'Invalid voice input setting' });
    expect(validateStudyConfigUpdate(makeStudyConfig(), { voiceInput }, undefined)).toMatchObject({ ok: false });
  });
  it('preserves device mode across researcher draft copies and treats changing it as a protocol change', () => {
    const config = makeStudyConfig({ voiceInput: 'device' });
    expect(copyStudyConfiguration(config).voiceInput).toBe('device');
    expect(studyConfigEqual(config, { ...config })).toBe(true);
    expect(studyConfigEqual(config, { ...config, voiceInput: 'browser' })).toBe(false);
    expect(studyConfigEqual(config, { ...config, voiceInput: 'off' })).toBe(false);
  });
});
