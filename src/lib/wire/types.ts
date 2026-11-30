// Identifier and value shapes shared by the routes and the workspace store.

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const HEX64 = /^[a-f0-9]{64}$/;
export const MAX_STUDY_REVISION = 99_999_999_999_999;

export function isUuid(value: string): boolean {
  return UUID_V4.test(value);
}
