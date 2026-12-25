import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getPublicLiveDetail,
  getPublicLiveScoreboard,
  normalizeEspnEvent,
  publicFeedStatus
} from '../src/providers/espn.js';

function makeEvent({
  id = '401999001',
  state = 'in',
  detail = '10:00 - 2nd',
  period = 2,
  displayClock = '10:00',
  clock = 600,
  homeScore = '60',
  awayScore = '48',
  homeLogo = 'https://a.espncdn.com/i/teamlogos/ncaa/500/30.png',
  awayLogo = 'http://insecure.example.com/logo.png',
  broadcast = 'ESPN'
} = {}) {
  return {
    id,
    date: '2026-11-15T20:00:00Z',
    status: {
      period,
      displayClock,
      clock,
      type: { state, shortDetail: detail, detail, completed: state === 'post', name: state === 'in' ? 'STATUS_IN_PROGRESS' : state === 'post' ? 'STATUS_FINAL' : 'STATUS_SCHEDULED' }
    },
    competitions: [{
      id,
      date: '2026-11-15T20:00:00Z',
      venue: { fullName: 'Galen Center' },
      broadcasts: broadcast ? [{ names: [broadcast] }] : [],
      competitors: [
        {
          homeAway: 'home',
          score: homeScore,
          curatedRank: { current: 12 },
          records: [{ type: 'total', summary: '8-1' }],
          linescores: [{ value: 36 }, { value: 24 }],
          team: { id: '30', displayName: 'USC Trojans', abbreviation: 'USC', logo: homeLogo }
        },
        {
          homeAway: 'away',
          score: awayScore,
          curatedRank: { current: 99 },
          records: [{ type: 'total', summary: '5-4' }],
          linescores: [{ value: 28 }, { value: 20 }],
          team: { id: '2711', displayName: 'Western Michigan Broncos', abbreviation: 'WMU', logo: awayLogo }
        }
      ]
    }]
  };
}

test('publicFeedStatus honestly describes the free public feed with no key required', () => {
  const status = publicFeedStatus();
  assert.equal(status.provider, 'ESPN Public Scoreboard');
  assert.equal(status.keyRequired, false);
  assert.equal(status.available, true);
  assert.equal(status.mode, 'public-live-feed');
  assert.ok(status.leagues.basketball);
  assert.ok(status.leagues.nba);
  assert.ok(status.leagues.nfl);
  assert.ok(status.leagues.football);
  assert.ok(status.leagues.nhl);
});

test('normalizeEspnEvent calculates exact live PPM and projected final for basketball', () => {
  const game = normalizeEspnEvent('basketball', makeEvent(), '2026-11-15T20:40:00.000Z');
  assert.equal(game.status, 'live');
  assert.equal(game.homeTeam.score, 60);
  assert.equal(game.awayTeam.score, 48);
  assert.equal(game.homeTeam.logo, 'https://a.espncdn.com/i/teamlogos/ncaa/500/30.png');
  assert.equal(game.awayTeam.logo, null); // insecure http logo stripped
  assert.equal(game.homeTeam.rank, 12);
  assert.equal(game.awayTeam.rank, null); // unranked > 25 suppressed
  assert.equal(game.liveMetrics.elapsedRegulationMinutes, 30);
  assert.equal(game.liveMetrics.remainingRegulationMinutes, 10);
  assert.equal(game.liveMetrics.actualScoringPace, 108 / 30);
  assert.equal(game.liveMetrics.homePace, 2);
  assert.equal(game.liveMetrics.awayPace, 1.6);
  assert.equal(game.liveMetrics.projectedFinal.total, 144);
  assert.equal(game.liveMetrics.projectedFinal.home, 80);
  assert.equal(game.liveMetrics.projectedFinal.away, 64);
});

test('normalizeEspnEvent suppresses regulation pace projection in overtime and at zero elapsed', () => {
  const otGame = normalizeEspnEvent('basketball', makeEvent({ period: 3, detail: '2:15 - OT', displayClock: '2:15', clock: 135, homeScore: '78', awayScore: '78' }));
  assert.equal(otGame.liveMetrics.projectionType, 'regulation_pace_projection_unavailable_during_overtime');
  assert.equal(otGame.liveMetrics.actualScoringPace, null);
  assert.equal(otGame.liveMetrics.projectedFinal.total, null);

  const startGame = normalizeEspnEvent('basketball', makeEvent({ period: 1, detail: '20:00 - 1st', displayClock: '20:00', clock: 1200, homeScore: '0', awayScore: '0' }));
  assert.equal(startGame.liveMetrics.elapsedRegulationMinutes, 0);
  assert.equal(startGame.liveMetrics.actualScoringPace, null);
  assert.equal(startGame.liveMetrics.projectedFinal.total, null);
});

test('normalizeEspnEvent hides pregame scores and preserves final actual scores', () => {
  const upcoming = normalizeEspnEvent('nba', makeEvent({ state: 'pre', detail: '7:00 PM EST', period: 0, displayClock: '0:00', clock: 0, homeScore: '0', awayScore: '0' }));
  assert.equal(upcoming.status, 'upcoming');
  assert.equal(upcoming.homeTeam.score, null);
  assert.equal(upcoming.awayTeam.score, null);

  const final = normalizeEspnEvent('basketball', makeEvent({ state: 'post', detail: 'Final', period: 2, displayClock: '0:00', clock: 0, homeScore: '82', awayScore: '70' }));
  assert.equal(final.status, 'final');
  assert.equal(final.liveMetrics.projectionType, 'completed_actual_score');
  assert.equal(final.liveMetrics.actualScoringPace, 152 / 40);
  assert.equal(final.liveMetrics.projectedFinal.total, 152);
});

test('getPublicLiveScoreboard validates sport and date and groups events', async t => {
  await assert.rejects(() => getPublicLiveScoreboard('cricket', '2026-11-15'), { status: 400 });
  await assert.rejects(() => getPublicLiveScoreboard('basketball', '2026-02-30'), { status: 400 });

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  const requestedUrls = [];
  globalThis.fetch = async url => {
    const u = String(url);
    requestedUrls.push(u);
    if (u.includes('/powerindex')) {
      return new Response(JSON.stringify({ categories: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      events: [
        makeEvent({ id: '101', state: 'in' }),
        makeEvent({ id: '102', state: 'pre', detail: '9:00 PM' }),
        makeEvent({ id: '103', state: 'post', detail: 'Final', displayClock: '0:00', clock: 0 })
      ]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const board = await getPublicLiveScoreboard('basketball', '2026-11-15');
  assert.ok(requestedUrls.some(u => u.startsWith('https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?dates=20261115')));
  assert.equal(board.publicLive, true);
  assert.equal(board.source, 'ESPN Public Scoreboard');
  assert.equal(board.groups.live.length, 1);
  assert.equal(board.groups.upcoming.length, 1);
  assert.equal(board.groups.final.length, 1);
});

test('getPublicLiveDetail validates numeric gameId and normalizes box score and play-by-play', async t => {
  await assert.rejects(() => getPublicLiveDetail('cricket', '12345'), { status: 400 });
  await assert.rejects(() => getPublicLiveDetail('basketball', '../evil'), { status: 400 });
  await assert.rejects(() => getPublicLiveDetail('basketball', 'abc'), { status: 400 });

  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  globalThis.fetch = async url => {
    assert.equal(String(url), 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary?event=401999001');
    return new Response(JSON.stringify({
      header: { competitions: [makeEvent({ id: '401999001' }).competitions[0]] },
      boxscore: {
        teams: [{
          homeAway: 'home',
          team: { displayName: 'USC Trojans', abbreviation: 'USC' },
          statistics: [{ label: 'FG%', displayValue: '51.2' }, { label: '3PT%', displayValue: '40.0' }]
        }]
      },
      plays: [
        { id: '1', period: { displayValue: '2nd' }, clock: { displayValue: '10:20' }, text: 'Jump shot missed', awayScore: 48, homeScore: 57, scoringPlay: false },
        { id: '2', period: { displayValue: '2nd' }, clock: { displayValue: '10:00' }, text: 'Three point jumper made', awayScore: 48, homeScore: 60, scoringPlay: true }
      ]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const detail = await getPublicLiveDetail('basketball', '401999001');
  assert.equal(detail.available, true);
  assert.equal(detail.provider, 'ESPN Public Scoreboard');
  assert.equal(detail.boxScore[0].team, 'USC Trojans');
  assert.equal(detail.boxScore[0].stats[0].label, 'FG%');
  assert.equal(detail.boxScore[0].stats[0].value, '51.2');
  assert.equal(detail.playByPlay.length, 2);
  // Latest play first
  assert.equal(detail.playByPlay[0].scoringPlay, true);
  assert.equal(detail.playByPlay[0].homeScore, 60);
});
