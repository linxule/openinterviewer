export const MAX_WALL_MS = 25_000;
export const WALL_EXCEEDED_MESSAGE = 'maxWallMs exceeded; an operation already sent may have committed';
/** Margin before an outer wall deadline so provider abort settles `{ status: 'timeout' }` first. */
export const PROVIDER_DEADLINE_HEADROOM_MS = 250;
export const MAX_RESULT_BYTES = 262_144;
export const MAX_INTERVIEW_EXPORT_BYTES = 16 * 1024 * 1024;

export const LIMITS = {
  maxSourceBytes: 32_768, maxAstNodes: 2_500, maxSteps: 25_000,
  maxCallDepth: 32, maxWallMs: MAX_WALL_MS, maxOiCalls: 40, maxPaidCalls: 2,
  maxResultBytes: MAX_RESULT_BYTES, maxLogBytes: 32_768,
} as const;

// These errors terminate the program, not just its current try block.
export class SandboxStop extends Error {}
export class SandboxSecurityError extends SandboxStop {}
export class SandboxLimitError extends SandboxStop {}

export async function withWallDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  start = Date.now(),
  maxWallMs = MAX_WALL_MS,
  controller = new AbortController(),
): Promise<T> {
  const remaining = Math.max(0, start + maxWallMs - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new SandboxLimitError(WALL_EXCEEDED_MESSAGE));
      }, remaining);
    });
    return await Promise.race([run(controller.signal), deadline]);
  } finally { clearTimeout(timer); }
}

const forbidden = new Set([
  '__proto__', 'prototype', 'constructor', 'mainModule', 'process', 'globalThis',
  'Function', 'AsyncFunction', 'GeneratorFunction', 'eval',
]);
export function safeKey(key: string) {
  if (forbidden.has(key)) throw new SandboxSecurityError(`Sandbox security: forbidden name ${key}`);
  return key;
}
