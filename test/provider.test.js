import test from 'node:test';
import assert from 'node:assert/strict';
import { providerStatus, providerFeeds } from '../src/providers/sportsdataio.js';

test('provider status is explicit when no key is configured and exposes no credential', () => {
  const status = providerStatus({});
  assert.equal(status.keyConfigured, false);
  assert.equal(status.mode, 'not-connected');
  assert.match(status.notice, /key connected/i);
  assert.equal(JSON.stringify(status).includes('SPORTSDATAIO_API_KEY'), false);
  assert.deepEqual(Object.keys(status.leagues).sort(), ['basketball','football','nba','nfl','nhl']);
});

test('SportsDataIO leagues remain distinct at adapter boundary', () => {
  assert.notEqual(providerFeeds.football.origin, providerFeeds.nfl.origin);
  assert.notEqual(providerFeeds.basketball.origin, providerFeeds.nba.origin);
});

test('team and game endpoints reject unsupported scopes before network access', async () => {
  const { getCollegeTeams, getCollegeTeamGames } = await import('../src/providers/sportsdataio.js');
  await assert.rejects(() => getCollegeTeams('soccer'), /Choose NCAA/);
  await assert.rejects(() => getCollegeTeamGames('football','bad-season','1'), /Season or team ID is invalid/);
});
