// What the Files place needs from the installation. `FilesPort` uses the exact
// method names and input/reply shapes of `WorkspaceMethods` (minus server-owned
// `actor` and `now`), so `@integrator` can add `files: FilesPort` directly to
// `ResearcherPorts` in `src/components/shell/ports.ts`.

import {
  hasProjectTranscriptsV2CompleteMarker,
  hasTranscriptsV2CompleteMarker,
} from '@/lib/export/v6/formats';
import type { ProtocolStudyFormat, SingleStudyFormat } from '@/lib/export/v6/streams';
import type { InterviewLanguage } from '@/lib/i18n/languages';
import type { MethodInput, MethodReply } from '@/lib/storage/methods';

type FilesMethod = 'listRevisions' | 'readRevision' | 'deleteStudy';
type Ask<M extends FilesMethod> = Omit<MethodInput<M>, 'actor' | 'now'>;

export type FilesPort = {
  readonly [M in FilesMethod]: (input: Ask<M>) => Promise<MethodReply<M>>;
};

const unavailable = async () => ({ status: 'unavailable' as const });

export const UNSERVED_FILES_PORT: FilesPort = {
  listRevisions: unavailable,
  readRevision: unavailable,
  deleteStudy: unavailable,
};

export type StudyFound = Extract<MethodReply<'readStudy'>, { status: 'found' }>;

export type StudyDownloadFormat = 'zip' | SingleStudyFormat | ProtocolStudyFormat;

export type DownloadTarget =
  | { scope: 'study'; studyId: string; format: StudyDownloadFormat }
  | { scope: 'consent'; studyId: string; version: number; language: InterviewLanguage }
  | { scope: 'project'; projectId: string; format: 'zip' | 'transcripts' };

export type DownloadOutcome =
  | { status: 'downloaded'; filename: string }
  | { status: 'changed' | 'unauthorized' | 'forbidden' | 'not-found' | 'unavailable' };

export type DownloadHandler = (target: DownloadTarget) => Promise<DownloadOutcome>;

export function exportUrlFor(target: DownloadTarget): string {
  if (target.scope === 'project') {
    const base = `/api/export/projects/${encodeURIComponent(target.projectId)}`;
    return target.format === 'zip' ? base : `${base}?format=transcripts`;
  }
  const base = `/api/export/studies/${encodeURIComponent(target.studyId)}`;
  if (target.scope === 'consent') {
    const params = new URLSearchParams({
      format: 'consent',
      version: String(target.version),
      language: target.language,
    });
    return `${base}?${params.toString()}`;
  }
  return target.format === 'zip' ? base : `${base}?format=${encodeURIComponent(target.format)}`;
}

function parseDispositionFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(header);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // Fall back to quoted filename.
    }
  }
  const asciiMatch = /filename="?([^";]+)"?/i.exec(header);
  return asciiMatch ? asciiMatch[1].trim() : fallback;
}

function fallbackFilename(target: DownloadTarget): string {
  if (target.scope === 'project') {
    return target.format === 'zip' ? `${target.projectId}-export.zip` : `${target.projectId}-transcripts.md`;
  }
  if (target.scope === 'consent') {
    return `${target.studyId}-consent-v${target.version}-${target.language}.md`;
  }
  if (target.format === 'zip') return `${target.studyId}-export.zip`;
  const suffixes: Record<SingleStudyFormat | ProtocolStudyFormat, string> = {
    transcripts: 'transcripts.md',
    'interview-protocol': 'interview-protocol.md',
    'analysis-protocol': 'analysis-protocol.md',
    json: 'export.json',
    jsonl: 'interviews.jsonl',
    'interviews-csv': 'interviews.csv',
    'turns-csv': 'turns.csv',
    'readings-csv': 'readings.csv',
    'passages-csv': 'passages.csv',
    'codes-csv': 'codes.csv',
    'memos-csv': 'memos.csv',
  };
  return `${target.studyId}-${suffixes[target.format]}`;
}

function hasZipEndOfCentralDirectory(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 22) return false;
  const maxComment = Math.min(bytes.byteLength - 22, 0xffff);
  for (let back = 0; back <= maxComment; back += 1) {
    const pos = bytes.byteLength - 22 - back;
    if (
      bytes[pos] === 0x50
      && bytes[pos + 1] === 0x4b
      && bytes[pos + 2] === 0x05
      && bytes[pos + 3] === 0x06
    ) {
      return true;
    }
  }
  return false;
}

function triggerBrowserSave(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

/**
 * Fetches an export over HTTP, verifies that the response completed with its
 * expected format sentinel (ZIP EOCD, Markdown completion marker, or JSON
 * `complete` envelope), and saves the file only when intact.
 */
export const downloadExportFromApi: DownloadHandler = async (target) => {
  let response: Response;
  try {
    response = await fetch(exportUrlFor(target), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: '*/*' },
    });
  } catch {
    return { status: 'unavailable' };
  }

  if (!response.ok) {
    if (response.status === 401) return { status: 'unauthorized' };
    if (response.status === 403) return { status: 'forbidden' };
    if (response.status === 404) return { status: 'not-found' };
    if (response.status === 409) return { status: 'changed' };
    return { status: 'unavailable' };
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    // A mid-stream snapshot change or storage error aborts the body stream.
    return { status: 'changed' };
  }

  const filename = parseDispositionFilename(
    response.headers.get('Content-Disposition'),
    fallbackFilename(target),
  );

  if (
    (target.scope === 'study' && target.format === 'zip')
    || (target.scope === 'project' && target.format === 'zip')
  ) {
    if (!hasZipEndOfCentralDirectory(bytes)) return { status: 'changed' };
    triggerBrowserSave(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), filename);
    return { status: 'downloaded', filename };
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  if (target.scope === 'study' && target.format === 'transcripts') {
    if (!hasTranscriptsV2CompleteMarker(text)) return { status: 'changed' };
  } else if (
    target.scope === 'study'
    && (target.format === 'interview-protocol' || target.format === 'analysis-protocol')
  ) {
    if (text.trim().length === 0) return { status: 'changed' };
  } else if (target.scope === 'project' && target.format === 'transcripts') {
    if (!hasProjectTranscriptsV2CompleteMarker(text)) return { status: 'changed' };
  } else if (target.scope === 'study' && target.format === 'json') {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || !('complete' in parsed)) {
        return { status: 'changed' };
      }
    } catch {
      return { status: 'changed' };
    }
  }

  const contentType = response.headers.get('Content-Type') ?? 'application/octet-stream';
  triggerBrowserSave(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }), filename);
  return { status: 'downloaded', filename };
};
