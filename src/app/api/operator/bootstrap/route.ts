// POST /api/operator/bootstrap — names the installation's first owner, and
// makes them the owner of every unowned project (such as projects converted
// from 5.x). Runs only while zero installation owners exist; allowed in every
// maintenance state so an operator can bootstrap while frozen before opening.
// Exempt from the deployment-readiness gate (see ../_lib/http.ts).

export const dynamic = 'force-dynamic';

import { operatorAuthorityRefusal, type OperatorRequestLabel } from '@/lib/operatorAuth';
import {
  accepted,
  badRequest,
  conflict,
  heldResponse,
  internalFailure,
  outcomeUnknownResponse,
  readOperatorBody,
  rpcFailureResponse,
} from '../_lib/http';
import { callOperatorRpc } from '../_lib/workspaceRpc';

const LABEL: OperatorRequestLabel = {
  route: '/api/operator/bootstrap',
  method: 'POST',
  operation: 'bootstrap',
};
const MAX_BODY_BYTES = 1024;
const READ_STATUS_FIRST = 'Read status before retrying.';

export async function POST(request: Request) {
  try {
    const refused = await operatorAuthorityRefusal(request, LABEL);
    if (refused) return refused;

    const body = await readOperatorBody(request, LABEL, MAX_BODY_BYTES, ['email']);
    if (!body.ok) return body.response;
    const { email } = body.value;
    if (typeof email !== 'string' || email.trim() === '') {
      return badRequest(LABEL, 'email must be a non-empty email address.');
    }

    const result = await callOperatorRpc('bootstrapOwner', { email, now: Date.now() });
    if (result.kind !== 'reply') {
      return rpcFailureResponse(LABEL, result, () => outcomeUnknownResponse(LABEL, READ_STATUS_FIRST));
    }
    const { reply } = result;
    switch (reply.status) {
      case 'created':
        if (!reply.person || typeof reply.person !== 'object') break;
        return accepted(LABEL, { status: 'created', person: reply.person });
      case 'already-bootstrapped':
        return conflict(LABEL, {
          error: 'An installation owner already exists.',
          code: 'ALREADY_BOOTSTRAPPED',
        });
      case 'invalid':
        return badRequest(LABEL, 'email is not a valid email address.');
      case 'held':
        return heldResponse(LABEL, reply.reason);
      default:
        break;
    }
    return outcomeUnknownResponse(LABEL, READ_STATUS_FIRST);
  } catch (error) {
    return internalFailure(LABEL, error);
  }
}
