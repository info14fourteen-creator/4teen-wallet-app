const { fetch } = require('undici');
const env = require('../../config/env');

function normalizeValue(value) {
  return String(value || '').trim();
}

const REMOTE_ACTIONS = new Set(['publish', 'deploy', 'restart']);

function hasRemoteDispatchConfig(config = env) {
  return Boolean(
    normalizeValue(config.GITHUB_REMOTE_TOKEN) &&
      normalizeValue(config.GITHUB_REMOTE_OWNER) &&
      normalizeValue(config.GITHUB_WALLET_REPO)
  );
}

function resolveRepoName(repoKey, config = env) {
  const safe = normalizeValue(repoKey).toLowerCase();
  if (safe === 'website') {
    return normalizeValue(config.GITHUB_WEBSITE_REPO);
  }

  if (safe === 'wallet-app') {
    return normalizeValue(config.GITHUB_WALLET_REPO);
  }

  return '';
}

function isRemoteExecutionAction(repoKey, actionType) {
  // Website automation has no verified runner in this repository. Apply executes
  // unreviewed task code and must not run in a privileged Actions job.
  return repoKey === 'wallet-app' && REMOTE_ACTIONS.has(actionType);
}

async function dispatchExecutionRequest(request, { config = env, fetchImpl = fetch } = {}) {
  if (!isRemoteExecutionAction(request?.repo_key, request?.action_type)) {
    return { ok: false, skipped: true, reason: 'remote_automation_not_allowed' };
  }
  if (request.action_type !== 'publish') {
    return { ok: false, skipped: true, reason: 'manual_production_dispatch_required' };
  }
  if (!hasRemoteDispatchConfig(config)) {
    return {
      ok: false,
      skipped: true,
      reason: 'github_remote_dispatch_not_configured'
    };
  }

  const repoName = resolveRepoName(request?.repo_key, config);
  if (!repoName) {
    return {
      ok: false,
      skipped: true,
      reason: 'unknown_repo_key'
    };
  }

  const response = await fetchImpl(
    `https://api.github.com/repos/${encodeURIComponent(normalizeValue(config.GITHUB_REMOTE_OWNER))}/${encodeURIComponent(repoName)}/dispatches`,
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${normalizeValue(config.GITHUB_REMOTE_TOKEN)}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': '4teen-ops-bot'
      },
      body: JSON.stringify({
        event_type: 'ops-execution-request',
        client_payload: {
          requestId: Number(request?.id || 0) || null,
          repoKey: request.repo_key
        }
      })
    }
  );

  if (!response.ok) {
    const error = new Error(`GitHub dispatch failed with status ${response.status}`);
    error.status = response.status || 500;
    throw error;
  }

  return {
    ok: true,
    repoName,
    requestId: Number(request?.id || 0) || null
  };
}

module.exports = {
  dispatchExecutionRequest,
  hasRemoteDispatchConfig,
  isRemoteExecutionAction,
  resolveRepoName
};
