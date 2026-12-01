import type { Project } from './types';

export function closed(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function isProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function isStudyId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,128}$/.test(value);
}

/**
 * A name a person typed, trimmed; null when it cannot be stored and shown as
 * typed. Controls are refused before trimming so leading newlines are not
 * silently accepted; lone UTF-16 surrogates cannot be stored as UTF-8 unchanged.
 */
export function typedName(value: unknown): string | null {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)
    || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) return null;
  return value.trim();
}

export function normalizeProjectName(value: unknown): string | null {
  const name = typedName(value);
  return name !== null && name.length > 0 && name.length <= 200 ? name : null;
}

export function isProject(value: unknown): value is Project {
  return closed(value, ['id', 'name', 'createdAt', 'updatedAt']) && isProjectId(value.id)
    && typeof value.name === 'string' && normalizeProjectName(value.name) === value.name
    && typeof value.createdAt === 'number' && Number.isSafeInteger(value.createdAt) && value.createdAt >= 0
    && typeof value.updatedAt === 'number' && Number.isSafeInteger(value.updatedAt) && value.updatedAt >= value.createdAt;
}
