import { describe, expect, it } from 'vitest';
import {
  formatRecordingOffset,
  isValidRecordingOffsetMs,
  MAX_RECORDING_OFFSET_MS,
  millisToRecordingOffsetMs,
  parseRecordingTimestampMs,
  secondsToRecordingOffsetMs,
} from '@/lib/import/timestamps';

describe('recording offset timestamp helpers', () => {
  it('parses MM:SS, HH:MM:SS.mmm, HH:MM:SS,mmm, >59-minute MM:SS, bracketed timestamps, and 0:00', () => {
    expect(parseRecordingTimestampMs('0:00')).toBe(0);
    expect(parseRecordingTimestampMs('00:00')).toBe(0);
    expect(parseRecordingTimestampMs('00:00:00.000')).toBe(0);
    expect(parseRecordingTimestampMs('04:05')).toBe(245_000);
    expect(parseRecordingTimestampMs('[04:05]')).toBe(245_000);
    expect(parseRecordingTimestampMs('  [ 01:02:03.450 ]  ')).toBe(3_723_450);
    expect(parseRecordingTimestampMs('00:00:02.150')).toBe(2_150);
    expect(parseRecordingTimestampMs('00:00:01,000')).toBe(1_000);
    expect(parseRecordingTimestampMs('01:02:03,45')).toBe(3_723_450);
    expect(parseRecordingTimestampMs('00:12.5')).toBe(12_500);
    expect(parseRecordingTimestampMs('75:10')).toBe(4_510_000);
    expect(parseRecordingTimestampMs('168:00:00')).toBe(MAX_RECORDING_OFFSET_MS);
  });

  it('rejects ISO dates, invalid minutes/seconds, negative strings, empty inputs, and overflows', () => {
    expect(parseRecordingTimestampMs('2026-12-18T10:00:00Z')).toBeNull();
    expect(parseRecordingTimestampMs('2026-12-18')).toBeNull();
    expect(parseRecordingTimestampMs('10:30 AM')).toBeNull();
    expect(parseRecordingTimestampMs('-00:05')).toBeNull();
    expect(parseRecordingTimestampMs('01:60')).toBeNull();
    expect(parseRecordingTimestampMs('00:60:00')).toBeNull();
    expect(parseRecordingTimestampMs('00:00:60')).toBeNull();
    expect(parseRecordingTimestampMs('168:00:01')).toBeNull();
    expect(parseRecordingTimestampMs('999:00:00')).toBeNull();
    expect(parseRecordingTimestampMs('')).toBeNull();
    expect(parseRecordingTimestampMs('   ')).toBeNull();
    expect(parseRecordingTimestampMs('[]')).toBeNull();
    expect(parseRecordingTimestampMs(null)).toBeNull();
    expect(parseRecordingTimestampMs(undefined)).toBeNull();
  });

  it('converts numeric seconds and milliseconds safely, preserving start === 0 and rejecting negatives/overflow', () => {
    expect(Object.is(secondsToRecordingOffsetMs(0), 0)).toBe(true);
    expect(Object.is(secondsToRecordingOffsetMs(-0), 0)).toBe(true);
    expect(secondsToRecordingOffsetMs(1.2345)).toBe(1_235);
    expect(secondsToRecordingOffsetMs(MAX_RECORDING_OFFSET_MS / 1000)).toBe(MAX_RECORDING_OFFSET_MS);
    expect(secondsToRecordingOffsetMs(-0.001)).toBeNull();
    expect(secondsToRecordingOffsetMs(Number.NaN)).toBeNull();
    expect(secondsToRecordingOffsetMs(Number.POSITIVE_INFINITY)).toBeNull();
    expect(secondsToRecordingOffsetMs(MAX_RECORDING_OFFSET_MS / 1000 + 1)).toBeNull();

    expect(Object.is(millisToRecordingOffsetMs(0), 0)).toBe(true);
    expect(Object.is(millisToRecordingOffsetMs(-0), 0)).toBe(true);
    expect(millisToRecordingOffsetMs(4_250.6)).toBe(4_251);
    expect(millisToRecordingOffsetMs(MAX_RECORDING_OFFSET_MS)).toBe(MAX_RECORDING_OFFSET_MS);
    expect(millisToRecordingOffsetMs(-1)).toBeNull();
    expect(millisToRecordingOffsetMs(Number.NaN)).toBeNull();
    expect(millisToRecordingOffsetMs(MAX_RECORDING_OFFSET_MS + 1)).toBeNull();
  });

  it('validates recording offset integers and formats offsets for display', () => {
    expect(isValidRecordingOffsetMs(0)).toBe(true);
    expect(isValidRecordingOffsetMs(MAX_RECORDING_OFFSET_MS)).toBe(true);
    expect(isValidRecordingOffsetMs(-1)).toBe(false);
    expect(isValidRecordingOffsetMs(12.5)).toBe(false);
    expect(isValidRecordingOffsetMs(MAX_RECORDING_OFFSET_MS + 1)).toBe(false);
    expect(isValidRecordingOffsetMs('0')).toBe(false);

    expect(formatRecordingOffset(0)).toBe('0:00');
    expect(formatRecordingOffset(5_000)).toBe('0:05');
    expect(formatRecordingOffset(65_999)).toBe('1:05');
    expect(formatRecordingOffset(3_600_000)).toBe('1:00:00');
    expect(formatRecordingOffset(4_510_000)).toBe('1:15:10');
    expect(formatRecordingOffset(-500)).toBe('0:00');
    expect(formatRecordingOffset(Number.NaN)).toBe('0:00');
  });
});
