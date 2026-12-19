// Plain human-language strings for the Installation owner page.
// Every DeploymentConfigError is mapped exhaustively so raw snake_case codes
// never reach the screen.

import type { DeploymentConfigError } from '@/lib/deploymentConfig';

export const READINESS_ERROR_WORDS: Record<DeploymentConfigError, string> = {
  missing_app_base_url: 'The public address of this installation is not set.',
  invalid_app_base_url: 'The public address of this installation is not a valid web address.',
  insecure_app_base_url: 'The public address must use HTTPS on a real domain, not localhost.',
  missing_cf_access_team_domain: 'The Cloudflare Access team domain is not set.',
  invalid_cf_access_team_domain: 'The Cloudflare Access team domain must be <team>.cloudflareaccess.com.',
  missing_cf_access_aud: 'The Cloudflare Access application audience tag for researcher sign-in is not set.',
  invalid_cf_access_aud: 'The Cloudflare Access application audience tag for researcher sign-in is malformed.',
  missing_cf_access_operator_aud: 'The Cloudflare Access audience tag for operator service tokens is not set.',
  invalid_cf_access_operator_aud: 'The Cloudflare Access audience tag for operator service tokens is malformed.',
  cf_access_audiences_identical: 'Researcher sign-in and operator service tokens must use distinct Cloudflare Access audience tags.',
  missing_participant_token_secret: 'The participant link signing secret is missing.',
  weak_participant_token_secret: 'The participant link signing secret is shorter than 32 characters.',
  missing_rate_limit_salt: 'The rate-limit salt secret is missing.',
  weak_rate_limit_salt: 'The rate-limit salt secret is shorter than 32 characters.',
  secrets_not_independent: 'Two or more installation secrets share the same value; each secret must be distinct.',
  missing_ai_provider_key: 'The API key for the default model provider is missing.',
  invalid_ai_provider: 'The configured default model provider name is not recognized.',
  missing_workspace_store_binding: 'The research database binding (Durable Object) is missing from the Worker.',
  missing_analysis_queue_binding: 'The background analysis queue binding is missing from the Worker.',
  invalid_workspace_id: 'The workspace identifier is missing or malformed.',
  invalid_workspace_jurisdiction: 'The workspace data-residency setting is not recognized.',
  invalid_analysis_recovery_epoch: 'The recovery epoch identifier is missing or malformed.',
  invalid_workspace_bootstrap: 'The initial bootstrap setting has an unrecognized value.',
  weak_operator_token: 'The operator token is shorter than 32 characters.',
  placeholder_secret: 'One or more secrets still hold an example placeholder value.',
  provider_sdk_env_override: 'An environment variable is overriding a model provider SDK endpoint or header; remove it so all calls use AI Gateway.',
  invalid_cf_ai_gateway_account_id: 'The Cloudflare AI Gateway account identifier is missing or malformed.',
  invalid_cf_ai_gateway_id: 'The Cloudflare AI Gateway name is missing or malformed.',
  missing_cf_ai_gateway_token: 'The Cloudflare AI Gateway token is missing.',
  weak_cf_ai_gateway_token: 'The Cloudflare AI Gateway token is shorter than 32 characters.',
  workspace_unavailable: 'The research database could not be reached.',
  workspace_uninitialized: 'The research database has not finished first-time setup.',
  workspace_unconfigured: 'The research database is waiting for its workspace identifier and recovery epoch.',
  workspace_schema_unsupported: 'The research database schema belongs to a different software release.',
  workspace_identity_mismatch: 'The Worker’s workspace identifier does not match the database.',
  workspace_recovery_epoch_mismatch: 'A point-in-time recovery is waiting for operator activation.',
  workspace_maintenance: 'This installation is paused for maintenance.',
};

export function describeReadinessError(code: DeploymentConfigError | string): string {
  if (Object.prototype.hasOwnProperty.call(READINESS_ERROR_WORDS, code)) {
    return READINESS_ERROR_WORDS[code as DeploymentConfigError];
  }
  return 'A deployment setting needs attention before interviewing can start.';
}

export const S = {
  heading: 'Installation',
  notLoaded: 'This installation page could not be loaded.',
  notOwner: (email: string) =>
    `You’re signed in as ${email}, and only an installation owner can open Installation.`,
  tryAgain: 'Try again',
  check: 'Check',
  releaseFact: (release: string) => `Release ${release}`,

  readiness: {
    heading: 'Readiness',
    ready: 'Ready to run interviews and readings.',
    notReady: 'Not ready yet. Fix the items below with the installer on the computer that manages this deployment:',
    providersConfigured: (names: string[]) =>
      names.length > 0
        ? `Model providers with keys configured: ${names.join(', ')}.`
        : 'No model provider keys are configured yet.',
    providersMissing: (names: string[]) =>
      names.length > 0 ? `No key configured for: ${names.join(', ')}.` : null,
    voiceReady: 'Speech-to-text through this installation (Workers AI) is available.',
    voiceUnavailable: 'Speech-to-text through this installation (Workers AI) is not bound.',
  },

  sample: {
    heading: 'Sample study',
    intro: 'Load a synthetic study with example transcripts in its own project to try reading, coding and exporting.',
    absent: 'The sample study is not loaded.',
    loadButton: 'Load sample study',
    loading: 'Loading…',
    loadedSentence: (name: string) => `Sample study loaded: ${name}.`,
    openStudy: 'Open sample study',
    openProject: 'Open sample project',
    seededOutcome: 'Loaded the sample study into Sample project.',
    alreadySeededOutcome: 'The sample study is already loaded.',

    removeTrigger: 'Remove sample study',
    removeQuestion: 'Remove the sample study?',
    removeConsequence: 'Removes the sample study, its synthetic interviews, and its project if no other study is in it.',
    removeConfirm: 'Remove sample study',
    removeCancel: 'Keep it',
    clearedOutcome: 'Removed the sample study.',
    hasParticipantData:
      'The sample study now holds real participant interviews, so it was not removed. Delete it from its Files page if you want to remove everything.',
  },

  copy: {
    heading: 'Copy a study',
    summary: 'Start a new study from an existing study’s latest protocol.',
    intro: 'Start a new study in any project you can edit from the latest version’s consent page, guide, instructions, models and codebook. Interviews, links, readings and memos are not copied.',
    noStudies: 'No existing study is open to your account to copy yet.',
    noWritableProject: 'Create or join a project with edit access before copying a study.',
    sourceLabel: 'Study to copy',
    destinationLabel: 'Destination project',
    nameLabel: 'New study name',
    defaultCopyName: (sourceName: string) => `${sourceName} (copy)`,
    submit: 'Copy study',
    copying: 'Copying…',
    copiedOutcome: (name: string, projectName: string) => `Copied study as ${name} in ${projectName}.`,
    openCopiedProtocol: 'Open new study protocol',
  },

  owners: {
    heading: 'Installation owners',
    intro: 'Installation owners can create projects, manage this page, and assign a new project owner when someone leaves.',
    listLabel: 'Installation owners',
    removeTrigger: 'Remove',
    removeQuestion: (person: string) => `Remove ${person} as an installation owner?`,
    removeConsequence: 'They keep their membership in any project they already belong to, and lose access to Installation and creating new projects.',
    removeConfirm: 'Remove installation owner',
    removeCancel: 'Keep',
    removedOutcome: (person: string) => `Removed ${person} as an installation owner.`,
    lastOwnerError: 'The last installation owner cannot be removed.',

    addHeading: 'Add an installation owner',
    emailLabel: 'Email address',
    addSubmit: 'Add installation owner',
    addCancel: 'Cancel',
    adding: 'Adding…',
    addedOutcome: (email: string) => `Added ${email} as an installation owner.`,
  },

  errors: {
    invalidEmail: 'Enter a valid email address, such as colleague@university.edu.',
    invalidCopy: 'Enter a study name between 1 and 200 characters.',
    forbidden: 'Only an installation owner can make that change.',
    notFound: 'That study or project is no longer open to your account.',
    held: 'This installation is not accepting changes at the moment. Try again shortly.',
    unavailable: 'That didn’t go through. Nothing was changed.',
    ambiguous: 'We couldn’t confirm whether that change was saved. Check the page before trying again.',
  },
} as const;
