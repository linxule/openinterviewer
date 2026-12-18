// @vitest-environment node

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BACKUP_FAMILIES,
  BACKUP_FAMILY_NAMES,
  BACKUP_FORMAT_VERSION,
  BACKUP_MAX_CHUNK_ROWS,
  BackupFormatError,
  BackupWriter,
  backupFamiliesForVersion,
  backupFamily,
  backupManifestDigest,
  canonicalJson,
  chunkChecksum,
  encodeBackupRecord,
  importManifestOf,
  isValidBackupManifest,
  isValidBackupRow,
  manifestFromImport,
  sha256Hex,
  validateBackupLines,
  type BackupRecord,
  type BackupWatermark,
} from '@/lib/backup/format';

const WORKSPACE = `ws_${'a'.repeat(32)}`;
const EPOCH = `ep_${'b'.repeat(32)}`;
const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const WATERMARK: BackupWatermark = { maintenanceVersion: 3, mutationSeq: 41 };

const metaRow = {
  singleton: 1,
  workspace_id: WORKSPACE,
  activated_epoch: EPOCH,
  maintenance_state: 'frozen',
  maintenance_version: 3,
  mutation_seq: 41,
  created_at: 1_700_000_000_000,
  updated_at: 1_700_000_000_500,
};

function v4StudyRow(id: string) {
  return {
    id,
    config_json: JSON.stringify({ id, name: `Étude ${id} — 研究`, coreQuestions: [], profileSchema: [] }),
    revision: 2,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    interview_count: 0,
    is_locked: 0,
    sample_fixture: 0,
  };
}

function v5StudyRow(id: string) {
  return { ...v4StudyRow(id), project_id: null, collecting: 'open', next_interview_number: 1 };
}

function v6StudyRow(id: string) {
  return {
    id,
    revision: 2,
    created_at: 1_700_000_000_000,
    updated_at: 1_700_000_000_000,
    sample_fixture: 0,
    project_id: PROJECT_ID,
    collecting: 'open',
    next_interview_number: 1,
  };
}

function linkRow(index: number) {
  return {
    id: `${index}`.padStart(64, 'a'),
    study_id: 'study-1',
    study_revision: null,
    created_at: 1_700_000_000_000,
    // Already expired: backups copy absolute expiries, never renew them.
    expires_at: 1_600_000_000_000 + index,
    revoked_at: null,
    label: `Printemps ${index} — 研究`,
  };
}

function consentRow(index: number) {
  return {
    session_digest: `digest-${index}`,
    study_id: 'study-1',
    record_json: '{"acceptedAt":1700000000000}',
    expires_at: 1_600_000_000_000 + index,
  };
}

async function buildBackup(formatVersion = BACKUP_FORMAT_VERSION): Promise<{ records: BackupRecord[]; lines: string[] }> {
  const writer = new BackupWriter({ schemaVersion: formatVersion, formatVersion, sourceWorkspaceId: WORKSPACE, exportedAt: 1_700_000_001_000, watermark: WATERMARK });
  const records: BackupRecord[] = [];
  records.push(await writer.chunk('workspace_meta', [metaRow], WATERMARK));
  if (formatVersion < 6) {
    const study = formatVersion < 5 ? v4StudyRow : v5StudyRow;
    records.push(await writer.chunk('studies', [study('study-1'), study('study-2')], WATERMARK));
    records.push(await writer.chunk('consents', [consentRow(1), consentRow(2)], WATERMARK));
    records.push(await writer.chunk('consents', [consentRow(3)], WATERMARK));
  } else {
    records.push(await writer.chunk('studies', [v6StudyRow('study-1'), v6StudyRow('study-2')], WATERMARK));
    records.push(await writer.chunk('participant_links', [linkRow(1), linkRow(2)], WATERMARK));
    records.push(await writer.chunk('participant_links', [linkRow(3)], WATERMARK));
  }
  const { manifest, trailer } = await writer.finish();
  records.push(manifest, trailer);
  return { records, lines: records.map(encodeBackupRecord) };
}

async function rechecksum(line: string, mutate: (record: Record<string, unknown>) => void): Promise<string> {
  const record = JSON.parse(line) as Record<string, unknown>;
  mutate(record);
  record.sha256 = await chunkChecksum(record.rows as unknown[]);
  return JSON.stringify(record);
}

describe('operational backup format v6 and legacy v1 to v5', () => {
  it.each([1, 2, 3, 4] as const)('accepts authentic format%s bytes without adding synthetic families before checksum validation', async version => {
    const { records } = await buildBackup(4);
    const manifest = records.find(record => record.kind === 'manifest');
    if (!manifest || manifest.kind !== 'manifest') throw new Error('missing fixture manifest');
    const legacy = { ...manifest.manifest, formatVersion: version, schemaVersion: version,
      families: manifest.manifest.families.filter(family => backupFamiliesForVersion(version)!.includes(family.name)) };
    const chunks = records.filter(record => record.kind === 'chunk');
    const lines = [...chunks, { kind: 'manifest' as const, manifest: legacy },
      { kind: 'trailer' as const, complete: true as const, manifestSha256: await backupManifestDigest(legacy) }].map(encodeBackupRecord);
    expect(await validateBackupLines(lines)).toMatchObject({ status: 'valid', manifest: { formatVersion: version, schemaVersion: version } });
    const unsafe = { ...legacy, schemaVersion: version + 1 };
    const invalid = [...chunks, { kind: 'manifest' as const, manifest: unsafe },
      { kind: 'trailer' as const, complete: true as const, manifestSha256: await backupManifestDigest(unsafe) }].map(encodeBackupRecord);
    expect(await validateBackupLines(invalid)).toMatchObject({ status: 'rejected', errorClass: 'manifest-invalid' });
  });

  it('a chunk\'s rows must have exactly the columns of the format its manifest names', async () => {
    const swapManifest = (lines: string[], other: string[]) => [...lines.slice(0, -2), ...other.slice(-2)];
    const four = (await buildBackup(4)).lines;
    const five = (await buildBackup(5)).lines;
    expect(await validateBackupLines(four)).toMatchObject({ status: 'valid', manifest: { formatVersion: 4 } });
    expect(await validateBackupLines(five)).toMatchObject({ status: 'valid', manifest: { formatVersion: 5 } });
    for (const [rows, manifest] of [[four, five], [five, four]]) {
      const reread = JSON.parse(manifest[manifest.length - 2]) as { manifest: { families: Array<{ name: string; chunks: Array<{ sha256: string }> }> } };
      const source = rows.slice(0, -2).map((line) => JSON.parse(line) as { family: string; index: number; sha256: string });
      for (const family of reread.manifest.families) {
        for (const [index, chunk] of family.chunks.entries()) {
          chunk.sha256 = source.find((record) => record.family === family.name && record.index === index)!.sha256;
        }
      }
      const digest = await backupManifestDigest(reread.manifest as never);
      const mixed = swapManifest(rows, [JSON.stringify(reread), JSON.stringify({ kind: 'trailer', complete: true, manifestSha256: digest })]);
      expect(await validateBackupLines(mixed)).toMatchObject({ status: 'rejected', errorClass: 'row-invalid' });
    }
  });

  it('enforces version-specific column nullability and dropped columns across formats 4, 5, and 6', () => {
    const studies = backupFamily('studies')!;
    const links = backupFamily('participant_links')!;
    const link = { id: 'l'.repeat(64), study_id: 'study-1', study_revision: null, created_at: 1, expires_at: null, revoked_at: null };
    expect(isValidBackupRow(studies, { ...v4StudyRow('s'), config_json: null }, 4)).toBe(false);
    expect(isValidBackupRow(studies, { ...v5StudyRow('s'), config_json: null }, 5)).toBe(true);
    expect(isValidBackupRow(studies, { ...v6StudyRow('s'), project_id: null }, 6)).toBe(false);
    expect(isValidBackupRow(studies, v6StudyRow('s'), 6)).toBe(true);
    expect(isValidBackupRow(links, link, 4)).toBe(false);
    expect(isValidBackupRow(links, { ...link, label: 'Printemps' }, 6)).toBe(true);
  });

  it('carries imported_turns.offset_ms only from Format 8 while Formats 7 and 8 share the same families', async () => {
    expect(BACKUP_FORMAT_VERSION).toBe(8);
    expect(backupFamiliesForVersion(8)).toEqual(backupFamiliesForVersion(7));
    const turns = backupFamily('imported_turns')!;
    const v7Row = { interview_id: 'iv-imp', seq: 1, role: 'participant', speaker: 'Nurse', text: 'Timed words.' };
    const v8Row = { ...v7Row, offset_ms: 872_000 };
    expect(isValidBackupRow(turns, v7Row, 7)).toBe(true);
    expect(isValidBackupRow(turns, v7Row, 8)).toBe(false);
    expect(isValidBackupRow(turns, v8Row, 8)).toBe(true);
    expect(isValidBackupRow(turns, { ...v7Row, offset_ms: null }, 8)).toBe(true);
    expect(isValidBackupRow(turns, { ...v7Row, offset_ms: null }, 7)).toBe(false);
    expect(isValidBackupRow(turns, { ...v8Row, offset_ms: 1.5 }, 8)).toBe(false);
    expect(isValidBackupRow(turns, { ...v8Row, offset_ms: '872000' }, 8)).toBe(false);

    const buildWithTurns = async (version: 7 | 8) => {
      const watermark = WATERMARK;
      const writer = new BackupWriter({
        schemaVersion: version,
        formatVersion: version,
        sourceWorkspaceId: WORKSPACE,
        exportedAt: 1_700_000_001_000,
        watermark,
      });
      const rows = version === 7 ? [v7Row] : [v8Row];
      const records: BackupRecord[] = [
        await writer.chunk('workspace_meta', [metaRow], watermark),
        await writer.chunk('imported_turns', rows, watermark),
      ];
      const { manifest, trailer } = await writer.finish();
      records.push(manifest, trailer);
      return records.map(encodeBackupRecord);
    };
    expect(await validateBackupLines(await buildWithTurns(7))).toMatchObject({
      status: 'valid', manifest: { formatVersion: 7, schemaVersion: 7 }, counts: { imported_turns: 1 },
    });
    expect(await validateBackupLines(await buildWithTurns(8))).toMatchObject({
      status: 'valid', manifest: { formatVersion: 8, schemaVersion: 8 }, counts: { imported_turns: 1 },
    });
  });

  it('accepts only truthful released format/schema pairs, and only the current pair for writers', async () => {
    const { records } = await buildBackup();
    const current = records.find(r => r.kind === 'manifest');
    if (!current || current.kind !== 'manifest') throw new Error('missing manifest');
    for (const formatVersion of [1, 2, 3, 4, 5, 6, 7, 8]) for (const schemaVersion of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const allowedNames = backupFamiliesForVersion(formatVersion) ?? [];
      const families = allowedNames.map((name) => current.manifest.families.find((f) => f.name === name) ?? { name, count: 0, chunks: [] });
      const manifest = { ...current.manifest, formatVersion, schemaVersion, families };
      expect(isValidBackupManifest(manifest)).toBe(formatVersion === schemaVersion && formatVersion <= 8);
    }
    for (const schemaVersion of [1, 2, 3, 4, 5, 6, 7]) expect(() => new BackupWriter({ schemaVersion, sourceWorkspaceId: WORKSPACE, exportedAt: 1, watermark: WATERMARK })).toThrow();
    expect(() => new BackupWriter({ schemaVersion: 4, formatVersion: 3, sourceWorkspaceId: WORKSPACE, exportedAt: 1, watermark: WATERMARK })).toThrow();
  });

  it('canonical JSON sorts keys at every depth and drops no values', () => {
    expect(canonicalJson({ b: 1, a: [{ d: null, c: 'x' }], e: {} })).toBe('{"a":[{"c":"x","d":null}],"b":1,"e":{}}');
    expect(canonicalJson([])).toBe('[]');
  });

  it('a written format 6 backup validates, with counts per family and chunk checksums', async () => {
    const { lines, records } = await buildBackup();
    const result = await validateBackupLines(lines);
    expect(result.status).toBe('valid');
    if (result.status !== 'valid') return;
    expect(result.counts).toMatchObject({ workspace_meta: 1, studies: 2, participant_links: 3, interviews: 0 });
    expect(result.manifest.families.map((family) => family.name)).toEqual(BACKUP_FAMILY_NAMES);
    const links = result.manifest.families.find((family) => family.name === 'participant_links')!;
    expect(links.chunks.map((chunk) => chunk.index)).toEqual([0, 1]);
    const linkChunk = records[2];
    expect(linkChunk.kind === 'chunk' && linkChunk.sha256).toBe(await sha256Hex(canonicalJson([linkRow(1), linkRow(2)])));
    expect(importManifestOf(result.manifest)).toEqual({ ...result.manifest, counts: result.counts });
  });

  it('the import manifest carries the complete manifest; its identity is the trailer digest', async () => {
    const { records } = await buildBackup();
    const manifest = records.find((record) => record.kind === 'manifest')!;
    const trailer = records.find((record) => record.kind === 'trailer')!;
    if (manifest.kind !== 'manifest' || trailer.kind !== 'trailer') throw new Error('records');
    const presented = JSON.parse(JSON.stringify(importManifestOf(manifest.manifest))) as unknown;
    const bound = manifestFromImport(presented);
    expect(bound).toEqual(manifest.manifest);
    expect(await backupManifestDigest(bound!)).toBe(trailer.manifestSha256);

    const imported = importManifestOf(manifest.manifest);
    expect(manifestFromImport({ ...imported, counts: { ...imported.counts, participant_links: 4 } })).toBeNull();
    expect(manifestFromImport({ ...imported, extra: true })).toBeNull();
    const { families: _families, ...withoutFamilies } = imported;
    expect(manifestFromImport(withoutFamilies)).toBeNull();
    const { watermark: _watermark, ...withoutWatermark } = imported;
    expect(manifestFromImport(withoutWatermark)).toBeNull();
  });

  it('the workspace_meta chunk must be the source row read under the backup watermark', async () => {
    const { lines } = await buildBackup();
    const drifted = await rechecksum(lines[0], (record) => {
      (record.rows as Array<Record<string, unknown>>)[0].mutation_seq = 40;
    });
    expect(await validateBackupLines([drifted, ...lines.slice(1)])).toMatchObject({ status: 'rejected', errorClass: 'watermark-changed' });
    const otherSource = await rechecksum(lines[0], (record) => {
      (record.rows as Array<Record<string, unknown>>)[0].workspace_id = `ws_${'c'.repeat(32)}`;
    });
    expect(await validateBackupLines([otherSource, ...lines.slice(1)])).toMatchObject({ status: 'rejected', errorClass: 'identity-mismatch' });

    const writer = new BackupWriter({ schemaVersion: BACKUP_FORMAT_VERSION, sourceWorkspaceId: WORKSPACE, exportedAt: 1, watermark: WATERMARK });
    await expect(writer.chunk('workspace_meta', [{ ...metaRow, maintenance_version: 2 }], WATERMARK)).rejects.toMatchObject({ errorClass: 'watermark-changed' });
    await expect(writer.chunk('workspace_meta', [metaRow, metaRow], WATERMARK)).rejects.toMatchObject({ errorClass: 'chunk-invalid' });
    await expect(writer.chunk('workspace_meta', [{ ...metaRow, workspace_id: `ws_${'c'.repeat(32)}` }], WATERMARK))
      .rejects.toMatchObject({ errorClass: 'identity-mismatch' });
  });

  it('JSON types, Unicode and absolute (expired) lifetimes survive a file round trip', async () => {
    const { lines } = await buildBackup();
    const reread = lines.map((line) => JSON.parse(line) as BackupRecord);
    const linkChunk = reread[2];
    expect(linkChunk.kind === 'chunk' && linkChunk.rows).toEqual([linkRow(1), linkRow(2)]);
    expect(linkChunk.kind === 'chunk' && linkChunk.rows[0].label).toContain('Printemps 1 — 研究');
  });

  it('rejects a missing trailer, missing manifest and a missing chunk', async () => {
    const { lines } = await buildBackup();
    expect(await validateBackupLines(lines.slice(0, -1))).toMatchObject({ status: 'rejected', errorClass: 'trailer-missing' });
    expect(await validateBackupLines(lines.slice(0, -2))).toMatchObject({ status: 'rejected', errorClass: 'manifest-missing' });
    const withoutFirstLinkChunk = [...lines.slice(0, 2), ...lines.slice(3)];
    expect(await validateBackupLines(withoutFirstLinkChunk)).toMatchObject({ status: 'rejected', errorClass: 'chunk-missing' });
    const withoutLastLinkChunk = [...lines.slice(0, 3), ...lines.slice(4)];
    expect(await validateBackupLines(withoutLastLinkChunk)).toMatchObject({ status: 'rejected', errorClass: 'chunk-missing' });
  });

  it('rejects a count mismatch, a changed watermark and checksum failures', async () => {
    const { lines } = await buildBackup();

    const shortChunk = await rechecksum(lines[3], (record) => {
      record.rows = [linkRow(3), linkRow(4)];
    });
    expect(await validateBackupLines([...lines.slice(0, 3), shortChunk, ...lines.slice(4)]))
      .toMatchObject({ status: 'rejected', errorClass: 'count-mismatch' });

    const moved = JSON.parse(lines[2]) as Record<string, unknown>;
    moved.watermark = { maintenanceVersion: 3, mutationSeq: 42 };
    expect(await validateBackupLines([lines[0], lines[1], JSON.stringify(moved), ...lines.slice(3)]))
      .toMatchObject({ status: 'rejected', errorClass: 'watermark-changed' });

    const tampered = JSON.parse(lines[1]) as { rows: Array<Record<string, unknown>> };
    tampered.rows[0].revision = 3;
    const result = await validateBackupLines([lines[0], JSON.stringify(tampered), ...lines.slice(2)]);
    expect(result).toMatchObject({ status: 'rejected', errorClass: 'checksum-mismatch' });
    expect(JSON.stringify(result)).not.toContain('study-1');

    const manifest = JSON.parse(lines[lines.length - 2]) as { manifest: { exportedAt: number } };
    manifest.manifest.exportedAt += 1;
    expect(await validateBackupLines([...lines.slice(0, -2), JSON.stringify(manifest), lines[lines.length - 1]]))
      .toMatchObject({ status: 'rejected', errorClass: 'checksum-mismatch' });
  });

  it('rejects unknown families, dropped 5.x families in format 6, extra columns, unsafe integers and records after the trailer', async () => {
    const { lines } = await buildBackup();
    const secretFamily = await rechecksum(lines[1], (record) => {
      record.family = 'api_keys';
    });
    expect(await validateBackupLines([lines[0], secretFamily, ...lines.slice(2)]))
      .toMatchObject({ status: 'rejected', errorClass: 'family-unknown' });

    const droppedConsent = await rechecksum(lines[2], (record) => {
      record.family = 'consents';
      record.rows = [consentRow(1), consentRow(2)];
    });
    expect(await validateBackupLines([lines[0], lines[1], droppedConsent, ...lines.slice(4)]))
      .toMatchObject({ status: 'rejected', errorClass: 'chunk-unexpected' });

    const extraColumn = await rechecksum(lines[1], (record) => {
      (record.rows as Array<Record<string, unknown>>)[0].session_cookie = 'x';
    });
    expect(await validateBackupLines([lines[0], extraColumn, ...lines.slice(2)]))
      .toMatchObject({ status: 'rejected', errorClass: 'row-invalid' });

    const unsafe = await rechecksum(lines[1], (record) => {
      (record.rows as Array<Record<string, unknown>>)[0].revision = 2 ** 53;
    });
    expect(await validateBackupLines([lines[0], unsafe, ...lines.slice(2)]))
      .toMatchObject({ status: 'rejected', errorClass: 'row-invalid' });

    expect(await validateBackupLines([...lines, lines[1]]))
      .toMatchObject({ status: 'rejected', errorClass: 'record-after-trailer' });
    expect(await validateBackupLines(['{not json', ...lines]))
      .toMatchObject({ status: 'rejected', errorClass: 'format-invalid' });
  });

  it('the writer refuses unknown families, dropped 5.x families in format 6, invalid rows, oversized chunks, reordering and watermark drift', async () => {
    const writer = new BackupWriter({ schemaVersion: BACKUP_FORMAT_VERSION, sourceWorkspaceId: WORKSPACE, exportedAt: 1, watermark: WATERMARK });
    await expect(writer.chunk('credentials', [{}], WATERMARK)).rejects.toMatchObject({ errorClass: 'family-unknown' });
    await expect(writer.chunk('consents', [consentRow(1)], WATERMARK)).rejects.toMatchObject({ errorClass: 'family-unknown' });
    await expect(writer.chunk('studies', [{ ...v6StudyRow('s'), revision: '2' }], WATERMARK)).rejects.toMatchObject({ errorClass: 'row-invalid' });
    await expect(writer.chunk('studies', [v6StudyRow('s')], { maintenanceVersion: 4, mutationSeq: 41 }))
      .rejects.toMatchObject({ errorClass: 'watermark-changed' });
    const tooMany = Array.from({ length: BACKUP_MAX_CHUNK_ROWS + 1 }, (_, index) => linkRow(index));
    await expect(writer.chunk('participant_links', tooMany, WATERMARK)).rejects.toMatchObject({ errorClass: 'chunk-invalid' });
    await writer.chunk('participant_links', [linkRow(1)], WATERMARK);
    await expect(writer.chunk('studies', [v6StudyRow('s')], WATERMARK)).rejects.toBeInstanceOf(BackupFormatError);
  });

  it('the family list is closed and carries no secret, session or credential columns', () => {
    expect(BACKUP_FAMILY_NAMES).toEqual([
      'workspace_meta', 'studies', 'interviews', 'analysis', 'analysis_jobs', 'aggregates',
      'participant_links', 'idempotency_receipts', 'budget_windows', 'budget_members', 'deletion_fences', 'exploration_answers', 'projects',
      'people', 'project_members', 'study_revisions', 'sessions', 'turns', 'turn_attempts', 'analysis_runs', 'run_sources',
      'readings', 'cross_case_readings', 'passages', 'researcher_decisions', 'memos',
      'imported_interviews', 'imported_turns', 'study_stimuli', 'session_stimulus_events',
    ]);
    const columns = BACKUP_FAMILIES.flatMap((family) => family.columns.map((column) => column.name));
    for (const column of columns) {
      expect(column).not.toMatch(/secret|password|cookie|token|credential|api_?key|envelope/i);
    }
    expect(isValidBackupRow(BACKUP_FAMILIES[0], { ...metaRow, api_key: 'x' })).toBe(false);
  });

  it('the format module loads in plain Node for the operator CLI (type stripping, no imports)', () => {
    const modulePath = fileURLToPath(new URL('../../src/lib/backup/format.ts', import.meta.url));
    const output = execFileSync(process.execPath, [
      '--no-warnings',
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(modulePath)}); console.log(m.BACKUP_FAMILY_NAMES.length, typeof m.BackupWriter, typeof m.validateBackupLines);`,
    ], { encoding: 'utf8' });
    expect(output.trim()).toBe(`${BACKUP_FAMILY_NAMES.length} function function`);
  });
});
