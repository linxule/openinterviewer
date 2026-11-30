// Replaced at build time with `release()` from scripts/release.cjs.
declare const OPENINTERVIEWER_RELEASE: string;

/**
 * The package version and commit this Worker was built from. Every
 * interviewer turn records it, so the export can name the code-owned prompt
 * text the turn was made with.
 */
export const RELEASE: string = OPENINTERVIEWER_RELEASE;
