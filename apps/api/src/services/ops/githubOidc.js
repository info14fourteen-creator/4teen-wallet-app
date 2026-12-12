const { createRemoteJWKSet, jwtVerify } = require('jose');
const env = require('../../config/env');

const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const GITHUB_OIDC_AUDIENCE = env.OPS_GITHUB_OIDC_AUDIENCE || '4teen-ops-runner';
const GITHUB_OIDC_JWKS = createRemoteJWKSet(new URL(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`));
const TRUSTED_REF = 'refs/heads/main';
const TRUSTED_EVENTS = new Set(['push', 'schedule', 'workflow_dispatch', 'repository_dispatch']);
const PRODUCTION_ENVIRONMENT = 'wallet-recovery-production';
const FULL_SHA = /^[0-9a-f]{40}$/;

function normalizeValue(value) {
  return String(value || '').trim();
}

function resolveRepositoryForRepoKey(repoKey) {
  const owner = normalizeValue(env.GITHUB_REMOTE_OWNER) || 'info14fourteen-creator';
  const safeRepoKey = normalizeValue(repoKey).toLowerCase();
  const repoName =
    safeRepoKey === 'website'
      ? normalizeValue(env.GITHUB_WEBSITE_REPO) || '4teen-website'
      : normalizeValue(env.GITHUB_WALLET_REPO) || '4teen-wallet-app';

  return `${owner}/${repoName}`;
}

function inferRepoKeyFromRepository(repository) {
  const safe = normalizeValue(repository).toLowerCase();
  const website = resolveRepositoryForRepoKey('website').toLowerCase();
  const walletApp = resolveRepositoryForRepoKey('wallet-app').toLowerCase();

  if (safe === website) {
    return 'website';
  }

  if (safe === walletApp) {
    return 'wallet-app';
  }

  return '';
}

function validateGithubRunnerClaims(payload, {
  trustedWorkflowSha = process.env.OPS_GITHUB_TRUSTED_WORKFLOW_SHA,
  productionEnabled = process.env.OPS_GITHUB_PRODUCTION_ENABLED === 'true'
} = {}) {
  const repository = resolveRepositoryForRepoKey('wallet-app');
  const workflowRef = `${repository}/.github/workflows/ops-remote-runner.yml@${TRUSTED_REF}`;
  const sha = normalizeValue(trustedWorkflowSha);
  if (
    !FULL_SHA.test(sha) ||
    payload?.repository !== repository ||
    payload?.ref !== TRUSTED_REF ||
    payload?.workflow_ref !== workflowRef ||
    payload?.workflow_sha !== sha ||
    payload?.sha !== sha ||
    (payload?.job_workflow_ref !== undefined && payload.job_workflow_ref !== workflowRef) ||
    (payload?.job_workflow_sha !== undefined && payload.job_workflow_sha !== sha) ||
    !TRUSTED_EVENTS.has(payload?.event_name) ||
    !/^[1-9]\d{0,19}$/.test(payload?.run_id || '') ||
    !/^[1-9]\d{0,9}$/.test(payload?.run_attempt || '')
  ) {
    throw Object.assign(new Error('GitHub Actions token is not from the trusted ops runner revision'), { status: 403 });
  }

  let role = 'publish';
  if (payload.environment !== undefined) {
    if (productionEnabled !== true || payload.environment !== PRODUCTION_ENVIRONMENT ||
        payload.event_name !== 'workflow_dispatch') {
      throw Object.assign(new Error('GitHub Actions token is not authorized for wallet recovery production'), { status: 403 });
    }
    role = 'production';
  }

  return {
    kind: 'github-runner',
    repoKey: 'wallet-app',
    role,
    claimOwner: `${repository}:${sha}:${payload.run_id}:${payload.run_attempt}:${role}`
  };
}

async function verifyGithubActionsOidcToken(token, {
  verificationKey = GITHUB_OIDC_JWKS,
  trustedWorkflowSha,
  productionEnabled
} = {}) {
  const safeToken = normalizeValue(token);
  if (!safeToken) {
    const error = new Error('Missing GitHub Actions OIDC token');
    error.status = 401;
    throw error;
  }

  let payload;
  try {
    ({ payload } = await jwtVerify(safeToken, verificationKey, {
      issuer: GITHUB_OIDC_ISSUER,
      audience: GITHUB_OIDC_AUDIENCE,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat']
    }));
  } catch {
    throw Object.assign(new Error('Invalid GitHub Actions OIDC token'), { status: 401 });
  }

  return validateGithubRunnerClaims(payload, { trustedWorkflowSha, productionEnabled });
}

module.exports = {
  GITHUB_OIDC_AUDIENCE,
  inferRepoKeyFromRepository,
  resolveRepositoryForRepoKey,
  validateGithubRunnerClaims,
  verifyGithubActionsOidcToken
};
