/**
 * Why the link exchange could not open a participant link, as the link page
 * tells the participant: the installation is briefly unavailable (`held`), the
 * study is not open (`closed`), or anything else (`invalid`). Which of revoked,
 * expired or unknown a link was is never said.
 */
export const LINK_REFUSAL_CODES = ['held', 'closed', 'invalid'] as const;
export type LinkRefusalCode = typeof LINK_REFUSAL_CODES[number];

export function linkRefusalCode(value: unknown): LinkRefusalCode {
  return LINK_REFUSAL_CODES.find(code => code === value) ?? 'invalid';
}
