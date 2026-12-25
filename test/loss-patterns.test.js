import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLossPatternIntelligence } from '../src/intelligence/loss-patterns.js';

test('loss pattern analysis identifies recurring basketball loss signals without filling missing stats', () => {
  const gamesA=[
    {gameId:'1',date:'2026-01-01',status:'completed',opponentId:'x',opponentName:'X',points:70,opponentPoints:80,stats:{turnovers:{total:18},rebounds:{total:30,offensive:5}}},
    {gameId:'2',date:'2026-01-02',status:'completed',opponentId:'y',opponentName:'Y',points:72,opponentPoints:82,stats:{turnovers:{total:17},rebounds:{total:31,offensive:6}}},
    {gameId:'3',date:'2026-01-03',status:'completed',opponentId:'z',opponentName:'Z',points:90,opponentPoints:80,stats:{turnovers:{total:8},rebounds:{total:42,offensive:13}}}
  ];
  const result=buildLossPatternIntelligence({sport:'basketball',gamesA,gamesB:[],names:{A:'A',B:'B'}});
  assert.equal(result.teams.A.losses,2);
  assert.equal(result.teams.A.wins,1);
  assert.ok(result.teams.A.recurringVulnerabilities.includes('more turnovers in losses'));
  assert.equal(result.teams.A.signals.find(s=>s.key==='threePointPct').lossAverage,null);
});

test('shared opponents compare margins and preserve unavailable scores', () => {
  const a=[{opponentId:'same',points:80,opponentPoints:75,status:'completed'}];
  const b=[{opponentId:'same',points:70,opponentPoints:78,status:'completed'}];
  const result=buildLossPatternIntelligence({sport:'basketball',gamesA:a,gamesB:b});
  assert.equal(result.sharedOpponentCount,1);
  assert.equal(result.sharedOpponents[0].marginDifferential,13);
});
