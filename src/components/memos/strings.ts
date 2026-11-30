// Every word the Memos component shows. English only in 6.0.

import { MAX_MEMO_CHARS } from '@/lib/reading/types';

export const S = {
  add: 'Add a memo',
  none: 'No memos yet.',
  field: 'Memo',
  save: 'Save memo',
  saving: 'Saving…',
  cancel: 'Cancel',
  edit: 'Edit',
  delete: 'Delete',
  unknownPerson: 'Name unknown',
  count: (length: number) => `${length.toLocaleString('en')} of ${MAX_MEMO_CHARS.toLocaleString('en')} characters`,
  saved: 'Memo saved.',
  deleted: 'Memo deleted.',
  confirmDelete: {
    question: 'Delete this memo?',
    consequence: 'It is deleted for everyone in the project and cannot be brought back.',
    confirm: 'Delete memo',
    cancel: 'Keep it',
  },
  load: {
    forbidden: 'Your role in this project does not let you see its memos.',
    'not-found': 'The memos could not be found. What they are on may have been deleted.',
    held: 'The installation is not showing memos at the moment. Try again in a few minutes.',
    unavailable: 'The memos could not be loaded.',
    invalid: 'The memos could not be loaded.',
  },
  tryAgain: 'Try again',
  reply: {
    forbidden: 'Your role in this project does not let you write memos. Nothing was saved.',
    'not-found': 'This is no longer here. It may have been deleted.',
    held: 'The installation is not taking changes at the moment. Nothing was saved. Try again in a few minutes.',
    unavailable: 'That didn’t go through. Nothing was saved.',
    invalid: 'A memo needs some words. Nothing was saved.',
    ambiguous: 'We couldn’t confirm whether that was saved.',
    'too-long': `A memo can be at most ${MAX_MEMO_CHARS.toLocaleString('en')} characters. Nothing was saved.`,
    'not-yours': 'Only the person who wrote a memo can change or delete it.',
    conflict: 'This memo was changed somewhere else while you were editing. It is shown as it stands now; your words are still in the box.',
  },
  check: 'Check',
  notSaved: 'It was not saved. Your words are still in the box.',
  notDeleted: 'It was not deleted.',
};
