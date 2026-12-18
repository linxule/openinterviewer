/** Maximum allowed recording offset: 7 days in milliseconds (604,800,000 ms). */
export const MAX_RECORDING_OFFSET_MS = 7 * 24 * 60 * 60 * 1000;

const HMS_TIMESTAMP_RE = /^(\d{1,3}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/;
const MS_TIMESTAMP_RE = /^(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?$/;

/** True iff `value` is a safe integer millisecond offset in `[0, MAX_RECORDING_OFFSET_MS]`. */
export function isValidRecordingOffsetMs(value: unknown): value is number {
  return (
    typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    && value <= MAX_RECORDING_OFFSET_MS
  );
}

/** Converts non-negative finite seconds to a validated recording offset in milliseconds, or `null`. */
export function secondsToRecordingOffsetMs(seconds: number): number | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const ms = Math.round(seconds * 1000) + 0;
  return isValidRecordingOffsetMs(ms) ? ms : null;
}

/** Converts non-negative finite milliseconds to a validated integer recording offset, or `null`. */
export function millisToRecordingOffsetMs(ms: number): number | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const rounded = Math.round(ms) + 0;
  return isValidRecordingOffsetMs(rounded) ? rounded : null;
}

/**
 * Parses a recording offset timestamp (`MM:SS`, `MM:SS.mmm`, `MM:SS,mmm`,
 * `H:MM:SS`, `HH:MM:SS`, `HH:MM:SS.mmm`, `HH:MM:SS,mmm`, optionally wrapped in
 * `[` and `]`) into validated integer milliseconds, or `null`.
 */
export function parseRecordingTimestampMs(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null;
  let trimmed = raw.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (!trimmed) return null;

  const hms = HMS_TIMESTAMP_RE.exec(trimmed);
  if (hms) {
    const hours = Number(hms[1]);
    const minutes = Number(hms[2]);
    const seconds = Number(hms[3]);
    if (minutes > 59 || seconds > 59) return null;
    const millis = hms[4] ? Number(hms[4].padEnd(3, '0')) : 0;
    const totalMs = ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
    return isValidRecordingOffsetMs(totalMs) ? totalMs : null;
  }

  const ms = MS_TIMESTAMP_RE.exec(trimmed);
  if (ms) {
    const minutes = Number(ms[1]);
    const seconds = Number(ms[2]);
    if (seconds > 59) return null;
    const millis = ms[3] ? Number(ms[3].padEnd(3, '0')) : 0;
    const totalMs = (minutes * 60 + seconds) * 1000 + millis;
    return isValidRecordingOffsetMs(totalMs) ? totalMs : null;
  }

  return null;
}

/** Formats a recording offset in milliseconds as `M:SS` (under 1 hour) or `H:MM:SS` (1 hour or more). */
export function formatRecordingOffset(offsetMs: number): string {
  const safeMs = Number.isFinite(offsetMs) ? offsetMs : 0;
  const totalSeconds = Math.max(0, Math.floor(safeMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours === 0) {
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
  }
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
