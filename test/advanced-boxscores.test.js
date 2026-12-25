import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeQuarterScoring, summarizePositionalScoring } from '../src/boxscores/advanced.js';

test('quarter averages use completed games strictly before the as-of date', () => {
 const rows = [
  { gameDate: '2026-12-01', completed: true, periods: [{period:1,pointsFor:25,pointsAgainst:20},{period:2,pointsFor:30,pointsAgainst:22},{period:3,pointsFor:20,pointsAgainst:25},{period:4,pointsFor:28,pointsAgainst:24}] },
  { gameDate: '2026-12-02', completed: true, periods: [{period:1,pointsFor:27,pointsAgainst:21},{period:2,pointsFor:26,pointsAgainst:24},{period:3,pointsFor:24,pointsAgainst:22},{period:4,pointsFor:29,pointsAgainst:25}] },
  { gameDate: '2026-12-03', completed: true, periods: [] }
 ];
 const result = summarizeQuarterScoring(rows, { asOfDate: '2026-12-03' });
 assert.equal(result.windows.season.eligibleGames, 2);
 assert.equal(result.windows.season.gamesWithPeriodData, 2);
 assert.equal(result.windows.season.quarters[0].pointsFor, 26);
 assert.equal(result.windows.season.quarters[0].pointsAgainst, 20.5);
 assert.equal(result.windows.season.quarters[2].scoringDifferential, -1.5);
});

test('quarter data with a missing period is excluded, not zero-filled', () => {
 const rows = [{ gameDate: '2026-12-01', completed: true, periods: [{period:1,pointsFor:20,pointsAgainst:18},{period:2,pointsFor:22,pointsAgainst:20},{period:4,pointsFor:25,pointsAgainst:23}] }];
 const result = summarizeQuarterScoring(rows, { asOfDate: '2026-12-02' });
 assert.equal(result.windows.season.gamesWithPeriodData, 0);
 assert.equal(result.windows.season.quarters[0].pointsFor, null);
});

test('quarter summaries reject invalid period counts and dates', () => {
 assert.throws(() => summarizeQuarterScoring([], { asOfDate: '2026-12-02', periodCount: 5 }));
 assert.throws(() => summarizeQuarterScoring([], { asOfDate: 'not-a-date' }));
});

test('positional summaries group only declared primary positions', () => {
 const rows = [
  {gameDate:'2026-12-01',completed:true,playerId:'1',position:'C',points:24,rebounds:12,assists:5,threePointersMade:1,minutes:35},
  {gameDate:'2026-12-01',completed:true,playerId:'2',position:'PG',points:18,rebounds:3,assists:8,threePointersMade:3,minutes:34},
  {gameDate:'2026-12-01',completed:true,playerId:'3',position:'SG-SF',points:10,rebounds:4,assists:2,threePointersMade:2,minutes:20},
  {gameDate:'2026-12-02',completed:true,playerId:'4',position:'PF',points:16,rebounds:9,assists:2,threePointersMade:1,minutes:30}
 ];
 const result = summarizePositionalScoring(rows, { asOfDate: '2026-12-03' });
 assert.equal(result.windows.season.positions.center.points.average, 24);
 assert.equal(result.windows.season.positions.guard.assists.average, 8);
 assert.equal(result.windows.season.positions.frontcourt.rebounds.average, 9);
 assert.equal(result.windows.season.positions.wing, undefined);
});

test('positional summaries exclude same-day and future player records', () => {
 const rows = [{gameDate:'2026-12-02',completed:true,playerId:'1',position:'C',points:20},{gameDate:'2026-12-03',completed:true,playerId:'2',position:'C',points:40}];
 const result = summarizePositionalScoring(rows, { asOfDate: '2026-12-03' });
 assert.equal(result.windows.season.eligiblePlayerGames, 1);
 assert.equal(result.windows.season.positions.center.points.average, 20);
});
