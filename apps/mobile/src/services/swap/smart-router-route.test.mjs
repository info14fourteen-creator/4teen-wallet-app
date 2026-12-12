import test from 'node:test';
import assert from 'node:assert/strict';
import { isSmartRouterRouteExecutable } from './smart-router-route.ts';

test('Smart Router rejects V4 paths that require Universal Router execute', () => {
  assert.equal(isSmartRouterRouteExecutable(['v3', 'v4'], 3), false);
  assert.equal(isSmartRouterRouteExecutable(['v1'], 2), true);
  assert.equal(isSmartRouterRouteExecutable(['usdt20psm'], 2), true);
});
