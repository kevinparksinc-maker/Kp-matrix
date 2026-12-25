import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTeamGames } from '../src/matchup.js';

const footballGames=(prefix,points,allowed)=>Array.from({length:6},(_,i)=>({gameId:`${prefix}${i}`,date:`2026-10-${String(10+i).padStart(2,'0')}T18:00:00Z`,status:'completed',opponentRank:100,qualifiesTop200:true,points:points+i,opponentPoints:allowed+i,stats:{netpassingyards:String(200+i*10),rushingyards:String(100+i*4),totalyards:String(300+i*14),thirddowneff:'6-12'},againstStats:{netpassingyards:String(allowed*3),rushingyards:'100',totalyards:'400',thirddowneff:'3-10'}}));

test('football comparison computes real-data scoring baselines for season, last five and last three',()=>{
  const result=compareTeamGames({sport:'football',teamA:{provider:'CFBD',league:'FBS',season:2026,teamId:'1',teamName:'Alpha',games:footballGames('a',28,20)},teamB:{provider:'CFBD',league:'FBS',season:2026,teamId:'2',teamName:'Beta',games:footballGames('b',24,18)},retrievedAt:'2026-11-24T00:00:00Z'});
  assert.equal(result.windows.season.gameCounts.A,6);
  assert.equal(result.windows.last5.gameCounts.B,5);
  assert.equal(result.windows.last3.midpointBaseline.A,27);
  assert.equal(result.windows.last3.midpointBaseline.B,26);
  assert.equal(result.windows.last3.midpointBaseline.margin,1);
  assert.equal(result.windows.last3.rows.find(x=>x.key==='passYards').offenseA,240);
});

test('missing points remain excluded from averages and are exposed in metric coverage',()=>{
  const a=footballGames('a',28,20);a[5].points=null;
  const result=compareTeamGames({sport:'football',teamA:{games:a,teamId:'1',teamName:'Alpha'},teamB:{games:footballGames('b',24,18),teamId:'2',teamName:'Beta'},retrievedAt:'2026-11-24T00:00:00Z'});
  assert.notEqual(result.windows.season.midpointBaseline.A,0);
  assert.equal(result.windows.season.rows.find(row=>row.key==='points').coverage.offA,5);
  assert.notEqual(result.windows.last5.midpointBaseline.A,null);
});

test('basketball uses provider points, opponent points and pace-normalized points when available',()=>{
  const games=(team,opp,pace)=>Array.from({length:3},(_,i)=>({gameId:`${team}${i}`,date:`2026-11-0${i+1}T20:00:00Z`,status:'completed',opponentRank:100,qualifiesTop200:true,points:team,opponentPoints:opp,stats:{possessions:pace,points:{total:team},twoPointFieldGoals:{made:20,attempted:40,pct:50},threePointFieldGoals:{made:8,attempted:24,pct:33.3},fieldGoals:{made:28,attempted:64},rebounds:{total:35,offensive:10,defensive:25},turnovers:{total:12},fourFactors:{effectiveFieldGoalPct:56,offensiveReboundPct:25,turnoverRatio:16,freeThrowRate:20}},againstStats:{possessions:pace,points:{total:opp},twoPointFieldGoals:{made:18,attempted:40,pct:45},threePointFieldGoals:{made:7,attempted:24,pct:29},fieldGoals:{made:25,attempted:64},rebounds:{total:33,offensive:9,defensive:24},turnovers:{total:13},fourFactors:{effectiveFieldGoalPct:50,offensiveReboundPct:22,turnoverRatio:17,freeThrowRate:18}}}));
  const result=compareTeamGames({sport:'basketball',teamA:{games:games(80,70,70),teamId:'1',teamName:'Alpha'},teamB:{games:games(75,68,72),teamId:'2',teamName:'Beta'},retrievedAt:'2026-11-24T00:00:00Z'});
  assert.equal(result.windows.season.midpointBaseline.A,74);
  assert.equal(result.windows.season.midpointBaseline.B,72.5);
  assert.equal(result.windows.season.rows.find(x=>x.key==='pointsPerPossession').offenseA,1.14);
});

test('Baylor vs Alabama reproduces the required 50/50 score, margin and total example',()=>{
  const games=(teamPoints,allowedPoints,prefix)=>Array.from({length:3},(_,i)=>({gameId:`${prefix}${i}`,date:`2026-11-0${i+1}T20:00:00Z`,status:'completed',opponentRank:100,qualifiesTop200:true,points:teamPoints,opponentPoints:allowedPoints,stats:{points:{total:teamPoints}},againstStats:{points:{total:allowedPoints}}}));
  const result=compareTeamGames({sport:'basketball',teamA:{games:games(92.4,61.8,'bay'),teamId:'1',teamName:'Baylor'},teamB:{games:games(99.4,79,'ala'),teamId:'2',teamName:'Alabama'},retrievedAt:'2026-11-25T00:00:00Z'});
  const season=result.windows.season;
  assert.equal(season.midpointBaseline.A,85.7);
  assert.equal(season.midpointBaseline.B,80.6);
  assert.equal(season.midpointBaseline.margin,5.1);
  assert.equal(season.midpointBaseline.total,166.3);
  const points=season.rows.find(row=>row.key==='points');
  assert.equal(points.rawDifferential,5.1);
  assert.equal(points.favoredTeam,'A');
});

test('lower-is-better turnover projections award the edge to the team with fewer projected turnovers',()=>{
  const games=(committed,forced,prefix)=>Array.from({length:3},(_,i)=>({gameId:`${prefix}${i}`,date:`2026-11-0${i+1}T20:00:00Z`,status:'completed',opponentRank:100,qualifiesTop200:true,points:80,opponentPoints:70,stats:{turnovers:{total:committed}},againstStats:{turnovers:{total:forced}}}));
  const result=compareTeamGames({sport:'basketball',teamA:{games:games(14.1,14.1,'a'),teamId:'1',teamName:'A'},teamB:{games:games(16.2,12,'b'),teamId:'2',teamName:'B'},retrievedAt:'2026-11-25T00:00:00Z'});
  const turnover=result.windows.season.rows.find(row=>row.key==='turnovers');
  assert.equal(turnover.projectionA,13.05);
  assert.equal(turnover.projectionB,15.15);
  assert.equal(turnover.rawDifferential,-2.1);
  assert.equal(turnover.favorableDifferential,2.1);
  assert.equal(turnover.favoredTeam,'A');
});

test('points baseline abstains with fewer than three observations for a required side',()=>{
  const games=(points,allowed,prefix)=>Array.from({length:2},(_,i)=>({gameId:`${prefix}${i}`,date:`2026-11-0${i+1}T20:00:00Z`,status:'completed',opponentRank:100,qualifiesTop200:true,points,opponentPoints:allowed,stats:{points:{total:points}},againstStats:{points:{total:allowed}}}));
  const result=compareTeamGames({sport:'basketball',teamA:{games:games(80,70,'a'),teamId:'1',teamName:'A'},teamB:{games:games(75,68,'b'),teamId:'2',teamName:'B'},retrievedAt:'2026-11-25T00:00:00Z'});
  assert.equal(result.windows.season.midpointBaseline.A,null);
  assert.equal(result.windows.season.midpointBaseline.B,null);
  assert.equal(result.windows.season.assessment,'insufficient_data');
});

test('all completed opponents are included and national rank remains descriptive context',()=>{
  const game=(opponentRank, prefix)=>({gameId:prefix,date:'2026-11-01T20:00:00Z',status:'completed',...(opponentRank === null ? {} : { opponentRank }),points:80,opponentPoints:70,stats:{points:{total:80},possessions:70},againstStats:{points:{total:70},possessions:70}});
  const result=compareTeamGames({sport:'basketball',teamA:{provider:'CBBD',league:'D-I',season:2027,rankingSource:'CBBD',games:[game(100,'a1'),game(201,'a2'),game(null,'a3')],teamId:'1',teamName:'Alpha'},teamB:{provider:'CBBD',league:'D-I',season:2027,rankingSource:'CBBD',games:[game(100,'b1'),game(201,'b2'),game(null,'b3')],teamId:'2',teamName:'Beta'},retrievedAt:'2026-11-28T00:00:00Z'});
  assert.equal(result.windows.season.gameCounts.A,3);
  assert.equal(result.windows.season.gameCounts.B,3);
  assert.deepEqual(Object.keys(result.windows.season.categories),['Producer','Controller','Enforcer']);
  assert.equal(result.windows.season.rankingSource,'CBBD');
});
