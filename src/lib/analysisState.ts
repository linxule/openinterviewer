import type { InterviewAnalysisStatus, StoredInterview } from '@/types';

/**
 * The one derivation of a preserved 5.x interview's analysis state. Legacy
 * records carry no `analysis` member; their status is read off the synthesis
 * the server itself wrote — a stored fact about the record, not an inference
 * from another one.
 */
export function analysisStatus(
  interview: Pick<StoredInterview, 'analysis' | 'synthesis'>,
): InterviewAnalysisStatus {
  return interview.analysis ? interview.analysis.status : interview.synthesis ? 'complete' : 'pending';
}
