export const LIMITS = {
  maxSourceBytes: 32_768, maxAstNodes: 2_500, maxSteps: 25_000,
  maxCallDepth: 32, maxWallMs: 25_000, maxOiCalls: 40, maxPaidCalls: 2,
  maxResultBytes: 262_144, maxLogBytes: 32_768,
} as const;

// These errors terminate the program, not just its current try block.
export class SandboxStop extends Error {}
export class SandboxSecurityError extends SandboxStop {}
export class SandboxLimitError extends SandboxStop {}

const forbidden = new Set([
  '__proto__', 'prototype', 'constructor', 'mainModule', 'process', 'globalThis',
  'Function', 'AsyncFunction', 'GeneratorFunction', 'eval',
]);
export function safeKey(key: string) {
  if (forbidden.has(key)) throw new SandboxSecurityError(`Sandbox security: forbidden name ${key}`);
  return key;
}
