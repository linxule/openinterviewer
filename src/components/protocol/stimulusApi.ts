// Researcher client for bounded HTML prototype storage (/api/studies/[id]/stimuli).

export type UploadStudyStimulusReply =
  | { status: 'stored'; stimulusId: string; sha256: string; byteLength: number }
  | { status: 'too-large' }
  | { status: 'forbidden' }
  | { status: 'not-found' }
  | { status: 'held' }
  | { status: 'invalid' }
  | { status: 'signed-out' }
  | { status: 'unavailable' };

export type ReadStudyStimulusClientReply =
  | { status: 'found'; stimulusId: string; html: string; sha256: string; byteLength: number }
  | { status: 'not-found' }
  | { status: 'forbidden' }
  | { status: 'unavailable' };

export type UploadStudyStimulus = (studyId: string, html: string) => Promise<UploadStudyStimulusReply>;
export type ReadStudyStimulus = (studyId: string, stimulusId: string) => Promise<ReadStudyStimulusClientReply>;

const UPLOAD_KNOWN: Record<UploadStudyStimulusReply['status'], true> = {
  stored: true,
  'too-large': true,
  forbidden: true,
  'not-found': true,
  held: true,
  invalid: true,
  'signed-out': true,
  unavailable: true,
};

const READ_KNOWN: Record<ReadStudyStimulusClientReply['status'], true> = {
  found: true,
  'not-found': true,
  forbidden: true,
  unavailable: true,
};

export const uploadStudyStimulus: UploadStudyStimulus = async (studyId, html) => {
  try {
    const response = await fetch(`/api/studies/${encodeURIComponent(studyId)}/stimuli`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ html }),
    });
    const body: unknown = await response.json().catch(() => null);
    const status = (body as { status?: unknown } | null)?.status;
    if (response.status === 413) return { status: 'too-large' };
    if (typeof status === 'string' && Object.hasOwn(UPLOAD_KNOWN, status)) {
      return body as UploadStudyStimulusReply;
    }
    return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
};

export const fetchStudyStimulus: ReadStudyStimulus = async (studyId, stimulusId) => {
  try {
    const response = await fetch(
      `/api/studies/${encodeURIComponent(studyId)}/stimuli?id=${encodeURIComponent(stimulusId)}`,
      { method: 'GET' },
    );
    const body: unknown = await response.json().catch(() => null);
    const status = (body as { status?: unknown } | null)?.status;
    if (typeof status === 'string' && Object.hasOwn(READ_KNOWN, status)) {
      return body as ReadStudyStimulusClientReply;
    }
    return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
};
