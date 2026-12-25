import test from 'node:test';
import assert from 'node:assert/strict';
import { providerStatus, providerFeeds, currentSeason, getCollegeTeams, getCollegeTeamGames } from '../src/providers/cfbd.js';

test('CFBD/CBBD status never exposes key values and reports missing credentials clearly', () => {
  const status = providerStatus({});
  assert.equal(status.keyConfigured, false);
  assert.equal(status.mode, 'not-connected');
  assert.match(status.notice, /No free provider key/);
  assert.equal(JSON.stringify(status).includes('CFBD_API_KEY'), false);
});

test('football and basketball use their separate official service origins and season conventions', () => {
  assert.equal(providerFeeds.football.origin, 'https://api.collegefootballdata.com');
  assert.equal(providerFeeds.basketball.origin, 'https://api.collegebasketballdata.com');
  assert.equal(providerFeeds.football.defaultSeason, 2026);
  assert.equal(providerFeeds.basketball.defaultSeason, 2027);
});

test('current season is four digits and follows sport season conventions', () => {
  assert.equal(currentSeason('football', new Date('2026-11-28T00:00:00Z')), 2026);
  assert.equal(currentSeason('basketball', new Date('2026-11-28T00:00:00Z')), 2027);
  assert.equal(currentSeason('basketball', new Date('2027-02-01T00:00:00Z')), 2027);
});

test('unsupported sport and malformed team game requests reject before network access', async () => {
  await assert.rejects(() => getCollegeTeams('soccer'), /Choose NCAA/);
  await assert.rejects(() => getCollegeTeamGames('football', 'not-a-season', '1', 'Alabama'), /Season or team ID is invalid/);
  await assert.rejects(() => getCollegeTeamGames('football', '2026', '1', ''), /Select a team from the provider directory/);
});

test('basketball opponent points normalize from nested provider stats and finals are included', async () => {
  const oldKey = process.env.CFBD_API_KEY;
  const oldFetch = globalThis.fetch;
  process.env.CFBD_API_KEY = 'test-only';
  globalThis.fetch = async url => ({ ok: true, status: 200, json: async () => String(url).includes('/ratings/srs') ? [{ team: 'Beta', rank: 1 }, { team: 'Alpha', rank: 2 }] : String(url).includes('status=final') ? [{id:9001,status:'final'}] : [{
    gameId: 9001,
    startDate: '2026-11-01T20:00:00Z',
    status: 'Final',
    opponent: 'Beta',
    teamStats: { points: { total: 82 }, rebounds: { total: 30 } },
    opponentStats: { points: { total: 71 }, rebounds: { total: 28 } }
  }] });
  try {
    const result = await getCollegeTeamGames('basketball', '2027', '1', 'Alpha');
    assert.equal(result.games[0].points, 82);
    assert.equal(result.games[0].opponentPoints, 71);
    assert.equal(result.games[0].status, 'completed');
  } finally {
    globalThis.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.CFBD_API_KEY;
    else process.env.CFBD_API_KEY = oldKey;
  }
});

test('tempo rank uses unique current D-I population and reports missing coverage', async () => {
  const {getBasketballTempo}=await import('../src/providers/cfbd.js');
  const oldKey=process.env.CFBD_API_KEY,oldFetch=globalThis.fetch;
  process.env.CFBD_API_KEY='test-only';
  const season=currentSeason('basketball');
  const directory=Array.from({length:12},(_,i)=>({id:i+1,school:`Team ${i+1}`}));
  globalThis.fetch=async url=>({ok:true,status:200,json:async()=>String(url).includes('/stats/team/season')?directory.slice(0,11).map((t,i)=>({teamId:t.id,games:4,pace:80-i})):directory});
  try{const r=await getBasketballTempo(season,['1','11']);assert.equal(r.A.rank,1);assert.equal(r.B.rank,11);assert.equal(r.coverage,11);assert.equal(r.directorySize,12);assert.equal(r.complete,false);assert.equal(r.status,'available');}
  finally{globalThis.fetch=oldFetch;if(oldKey===undefined)delete process.env.CFBD_API_KEY;else process.env.CFBD_API_KEY=oldKey;}
});
