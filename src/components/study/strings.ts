// Every word the Overview place shows a researcher. The researcher interface is
// English in 6.0; gathering its words here keeps a later translation contained.
// A sentence says only what the store replied: counts are the counts read, and
// an outcome is the outcome reported, never the one that was expected.

import type { Protocol } from '@/lib/protocol/types';
import { STUDY_STATE_WORDS } from '@/components/ui/words';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "5", "4 and 5", "3, 4 and 5". */
function listed(numbers: number[]): string {
  if (numbers.length <= 1) return numbers.join('');
  return `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
}

/** What ending an interview in progress does with what was said, by its version's setting. */
const RETENTION_WORDS: Record<Protocol['unfinished'], string> = {
  discard: 'what was said is deleted',
  keep: 'what was said is kept as an unfinished interview',
};

/** "all kept as unfinished", "all deleted", or "1 kept as unfinished, 2 deleted". */
function keptAndDeleted(kept: number, deleted: number): string {
  if (deleted === 0) return kept === 1 ? 'kept as unfinished' : 'all kept as unfinished';
  if (kept === 0) return deleted === 1 ? 'deleted' : 'all deleted';
  return `${kept} kept as unfinished, ${deleted} deleted`;
}

/** A write the store refused or could not confirm, the same for every action on this page. */
const REFUSED = {
  forbidden: 'Your role in this project no longer lets you change this study. Nothing was changed.',
  'not-found': 'There is no study at this address. It may have been deleted.',
  held: 'The installation is not taking changes at the moment. Nothing was changed. Try again in a few minutes.',
  unavailable: 'That didn’t go through. Nothing was changed.',
  invalid: 'The installation did not accept that as it was entered. Nothing was changed.',
  ambiguous: 'We couldn’t confirm whether that went through, so this page read the study again. It shows the study as it is now.',
  'key-reused': 'That save request expired. Press Save to try again.',
  'signed-out': 'You’ve been signed out.',
} as const;

export const S = {
  state: STUDY_STATE_WORDS,

  collecting: {
    pause: 'Pause new interviews',
    resume: 'Take participants again',
    openLive: 'Open for live interviews',
    paused: (inProgress: number) =>
      inProgress === 0
        ? 'New interviews are paused.'
        : `New interviews are paused; the ${inProgress} already in progress can finish.`,
    resumed: 'Taking participants again.',
    openedLive: 'Taking participants.',
  },

  framing: {
    title: 'Study framing',
    intro: 'Shared with the interviewer and with readings across the study.',
    edit: 'Edit',
    noResearchQuestion: 'No research question yet.',
    name: 'Study name',
    nameRequired: 'Enter a name for this study.',
    color: 'Color',
    researchQuestion: 'Research question',
    description: 'Description',
    topics: 'Topics',
    topicLabel: (index: number) => `Topic ${index + 1}`,
    addTopic: 'Add a topic',
    removeTopic: 'Remove',
    removeTopicLabel: (index: number, value: string) =>
      value.trim() ? `Remove topic ${value.trim()}` : `Remove topic ${index + 1}`,
    save: 'Save',
    saving: 'Saving…',
    cancel: 'Cancel',
    saved: 'Study framing saved.',
    usingSaved: 'Showing the saved study framing.',
    stale: {
      lead: (by: string | null, version: number) =>
        `${by ?? 'Someone'} saved version ${version} while you were editing; your changes are still here.`,
      same: 'Your framing changes match what was just saved.',
      savedVersion: (version: number) => `Saved version (${version})`,
      yourEdit: 'Your edit',
      useSaved: 'Use saved version',
      saveMine: 'Keep mine and save',
    },
  },

  modules: {
    label: 'Study progress',
    thinking: (level: string) => `${level} thinking`,
    interviewProtocol: {
      title: 'Interview protocol',
      guide: (n: number) => (n === 0 ? 'No guide items yet' : count(n, 'guide item', 'guide items')),
      live: 'Live interviewer configured',
      documented: 'Documented guide',
      write: 'Write interview guide',
      edit: 'Edit interview protocol',
      read: 'Read interview protocol',
    },
    interviews: {
      title: 'Interviews',
      none: 'None recorded or imported yet',
      sources: (conducted: number, imported: number) => {
        if (conducted > 0 && imported > 0) return `${conducted} conducted, ${imported} imported`;
        if (imported > 0) return `${imported} imported`;
        return `${conducted} conducted`;
      },
      readingsReady: (ready: number) => (ready === 0 ? 'No readings yet' : `${count(ready, 'reading', 'readings')} ready`),
      readingsRunning: (running: number) => `${count(running, 'reading', 'readings')} running`,
      readingsUnread: (unread: number) => `${unread} unread`,
      readingsFailed: (failed: number) => `${failed} failed`,
      import: 'Import transcripts',
      open: 'Open interviews',
    },
    analysis: {
      title: 'Analysis',
      codes: (n: number) => (n === 0 ? 'No codes yet' : count(n, 'code', 'codes')),
      comparisons: (n: number) => (n === 0 ? 'No comparisons yet' : count(n, 'comparison', 'comparisons')),
      running: (n: number) => `${count(n, 'comparison', 'comparisons')} running`,
      readingJob: 'Reading',
      comparisonJob: 'Comparison',
      exploreJob: 'Explore',
      setupProtocol: 'Set up analysis protocol',
      editProtocol: 'Edit analysis protocol',
      readProtocol: 'Read analysis protocol',
      open: 'Open analysis',
    },
  },

  /** "41 interviews: 37 complete, 4 kept unfinished." A 5.x interview's ending was never stored. */
  interviews: ({ complete, unfinished, imported, unknown }: { complete: number; unfinished: number; imported: number; unknown: number }) => {
    const total = complete + unfinished + imported + unknown;
    if (total === 0) return 'No interviews yet.';
    const parts = [
      complete > 0 ? `${complete} complete` : null,
      unfinished > 0 ? `${unfinished} kept unfinished` : null,
      imported > 0 ? `${imported} imported` : null,
      unknown > 0 ? `${unknown} ending unknown` : null,
    ].filter((part) => part !== null);
    if (parts.length === 1) {
      const kind = complete ? 'complete' : unfinished ? 'kept unfinished' : imported ? 'imported' : 'ending unknown';
      if (total === 1) return `1 interview, ${kind}.`;
      return `${total} interviews, all ${kind}.`;
    }
    return `${total} interviews: ${parts.join(', ')}.`;
  },

  /** "3 in progress (2 on version 5, 1 on version 4)." In the order the store gives: newest version first. */
  inProgress: (open: number, byVersion: { revision: number; open: number }[]) => {
    if (byVersion.length === 1) return `${open} in progress on version ${byVersion[0].revision}.`;
    return `${open} in progress (${byVersion.map((version) => `${version.open} on version ${version.revision}`).join(', ')}).`;
  },

  end: {
    trigger: 'End all interviews now',
    question: 'End all interviews in progress now?',
    confirm: 'End them now',
    cancel: 'Keep them going',
    lead: 'Every interview open when you confirm ends mid-conversation.',
    /** One sentence per setting, naming the versions it applies to: "On version 5, what was said is deleted." */
    outcome: (setting: Protocol['unfinished'], versions: number[]) =>
      `On ${versions.length === 1 ? 'version' : 'versions'} ${listed(versions)}, ${RETENTION_WORDS[setting]}.`,
    /** "Ended 3: 1 kept as unfinished, 2 deleted." */
    report: ({ ended, kept, deleted }: { ended: number; kept: number; deleted: number }) =>
      ended === 0 ? 'No interview was in progress, so none was ended.' : `Ended ${ended}: ${keptAndDeleted(kept, deleted)}.`,
  },

  latest: {
    title: 'Latest interviews',
    all: 'All interviews',
    interview: (number: number) => `Interview ${number}`,
    imported: 'Imported',
    /** A 5.x interview: how it ended was never stored. */
    endingUnknown: 'Ending unknown',
  },

  links: {
    title: 'Participant links',
    none: 'No participant link yet.',
    make: 'Make a link',
    name: 'Name',
    nameHint: (fallback: string) => `Left empty, it is named “${fallback}”.`,
    expires: 'Expires',
    expiry: { never: 'Never', '7days': 'After 7 days', '30days': 'After 30 days', '90days': 'After 90 days' },
    submit: 'Make link',
    submitting: 'Making the link…',
    cancel: 'Cancel',
    /** Names the new link's notice, which holds its address this once. */
    made: (label: string) => `Link “${label}” made`,
    quota: 'This installation has as many open participant links as it allows. Revoke one that is no longer needed, then make this one.',
    lostReply: (label: string) =>
      `We couldn’t confirm whether the link was made, so this page read the study again. If “${label}” is listed, it exists but its address cannot be shown: revoke it and make another.`,
    /** Kept interviews that came through the link. */
    interviews: (n: number) => (n === 0 ? 'no interviews' : count(n, 'interview', 'interviews')),
    madeOn: 'Made',
    noExpiry: 'no expiry',
    expiresOn: 'expires',
    expiredOn: 'expired',
    revokedOn: 'revoked',
    revoke: 'Revoke',
    revokeQuestion: (label: string) => `Revoke ${label}?`,
    revokeConsequence: 'Anyone opening it from now on is turned away. Interviews in progress through it end now, kept or deleted as their version says.',
    revokeConfirm: (label: string) => `Revoke ${label}`,
    revokeCancel: 'Keep it',
    /** "Revoked Panel A. Ended 2 interviews in progress: 1 kept as unfinished, 1 deleted." */
    revoked: (label: string, { ended, kept }: { ended: number; kept: number }) =>
      ended === 0
        ? `Revoked ${label}. No interview was in progress through it.`
        : `Revoked ${label}. Ended ${count(ended, 'interview', 'interviews')} in progress: ${keptAndDeleted(kept, ended - kept)}.`,
  },

  refused: REFUSED,

  load: {
    forbidden: 'You no longer have access to this study.',
    'not-found': REFUSED['not-found'],
    held: 'The installation is not answering at the moment. Try again in a few minutes.',
    unavailable: 'The study could not be read just now.',
    invalid: 'The study could not be read at this address.',
    stale: 'What is below is from the last time it could be read.',
    retry: 'Try again',
  },
} as const;
