// Loss-pattern and shared-opponent evidence. Descriptive only; never alters baseline weights.
const num = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const round = value => value === null || !Number.isFinite(value) ? null : Math.round(value * 100) / 100;
const stat = (game, path) => path.split('.').reduce((value, key) => value?.[key], game);

const SIGNALS = {
  basketball: [
    { key: 'points', label: 'Scoring output', get: g => num(g.points), direction: 'higher', interpretation: 'lower scoring output in losses' },
    { key: 'opponentPoints', label: 'Points allowed', get: g => num(g.opponentPoints), direction: 'lower', interpretation: 'higher opponent scoring in losses' },
    { key: 'turnovers', label: 'Turnovers', get: g => num(stat(g, 'stats.turnovers.total')), direction: 'lower', interpretation: 'more turnovers in losses' },
    { key: 'rebounds', label: 'Total rebounds', get: g => num(stat(g, 'stats.rebounds.total')), direction: 'higher', interpretation: 'fewer rebounds in losses' },
    { key: 'offensiveRebounds', label: 'Offensive rebounds', get: g => num(stat(g, 'stats.rebounds.offensive')), direction: 'higher', interpretation: 'fewer second-chance rebounds in losses' },
    { key: 'threePointPct', label: 'Three-point percentage', get: g => num(stat(g, 'stats.threePointFieldGoals.pct')), direction: 'higher', interpretation: 'lower three-point accuracy in losses' },
    { key: 'freeThrowsAttempted', label: 'Free-throw attempts', get: g => num(stat(g, 'stats.freeThrows.attempted')), direction: 'higher', interpretation: 'fewer trips to the line in losses' }
  ],
  football: [
    { key: 'points', label: 'Scoring output', get: g => num(g.points), direction: 'higher', interpretation: 'lower scoring output in losses' },
    { key: 'opponentPoints', label: 'Points allowed', get: g => num(g.opponentPoints), direction: 'lower', interpretation: 'higher opponent scoring in losses' },
    { key: 'turnovers', label: 'Turnovers', get: g => num(stat(g, 'stats.turnovers')), direction: 'lower', interpretation: 'more turnovers in losses' },
    { key: 'passingYards', label: 'Passing yards', get: g => num(stat(g, 'stats.netpassingyards') ?? stat(g, 'stats.passingyards')), direction: 'higher', interpretation: 'lower passing production in losses' },
    { key: 'rushingYards', label: 'Rushing yards', get: g => num(stat(g, 'stats.rushingyards') ?? stat(g, 'stats.rushyards')), direction: 'higher', interpretation: 'lower rushing production in losses' },
    { key: 'sacksAllowed', label: 'Sacks allowed', get: g => num(stat(g, 'againstStats.sacks')), direction: 'lower', interpretation: 'more sacks allowed in losses' },
    { key: 'thirdDown', label: 'Third-down conversion', get: g => { const v=stat(g,'stats.thirddowneff'); const m=String(v??'').match(/(\d+(?:\.\d+)?)[-/](\d+(?:\.\d+)?)/); return m&&Number(m[2])>0?Number(m[1])/Number(m[2])*100:null; }, direction: 'higher', interpretation: 'lower third-down conversion in losses' }
  ]
};

function classify(game) {
  const a=num(game.points), b=num(game.opponentPoints);
  if (a===null||b===null||a===b) return null;
  return a>b?'win':'loss';
}
function avg(games, get) { return mean(games.map(get).filter(v=>v!==null)); }
function summarizeTeam(games, sport, name) {
  const losses=games.filter(g=>classify(g)==='loss'), wins=games.filter(g=>classify(g)==='win');
  const signals=(SIGNALS[sport]||[]).map(signal=>{
    const lossValue=avg(losses,signal.get), winValue=avg(wins,signal.get);
    const delta=lossValue===null||winValue===null?null:round(lossValue-winValue);
    const material=delta!==null && Math.abs(delta)>=Math.max(1,Math.abs(winValue)*0.08);
    const adverse=material && (signal.direction==='higher'?delta<0:delta>0);
    return {key:signal.key,label:signal.label,lossAverage:round(lossValue),winAverage:round(winValue),delta,lossGames:losses.length,winGames:wins.length,flagged:Boolean(adverse),interpretation:adverse?signal.interpretation:null};
  });
  const flags=signals.filter(s=>s.flagged);
  return {team:name,games:games.length,wins:wins.length,losses:losses.length,lossRate:games.length?round(losses.length/games.length*100):null,signals,recurringVulnerabilities:flags.map(f=>f.interpretation),lossResults:losses.map(g=>({date:g.date??null,opponent:g.opponentName??g.opponent??null,points:num(g.points),opponentPoints:num(g.opponentPoints),margin:round(num(g.points)-num(g.opponentPoints))})),status:losses.length&&wins.length?'comparative':'limited',note:losses.length&&wins.length?'Loss-game averages are compared with this team’s wins; flags are descriptive and require adequate samples.':'At least one win and one loss are needed for win-vs-loss comparisons.'};
}
function opponentKey(game) {
  const id=game.opponentId??game.opponent?.id;
  const name=game.opponentName??(typeof game.opponent==='string'?game.opponent:game.opponent?.name);
  return id!==null&&id!==undefined?String(id):name?String(name).trim().toLowerCase():null;
}
export function buildLossPatternIntelligence({sport,gamesA=[],gamesB=[],names={A:'Team A',B:'Team B'}}={}) {
  const a=summarizeTeam(gamesA,sport,names.A), b=summarizeTeam(gamesB,sport,names.B);
  const mapA=new Map(gamesA.map(g=>[opponentKey(g),g]).filter(([k])=>k));
  const mapB=new Map(gamesB.map(g=>[opponentKey(g),g]).filter(([k])=>k));
  const shared=[...mapA.keys()].filter(k=>mapB.has(k)).map(key=>{
    const ga=mapA.get(key),gb=mapB.get(key);
    const marginA=round(num(ga.points)-num(ga.opponentPoints)),marginB=round(num(gb.points)-num(gb.opponentPoints));
    return {opponent:ga.opponentName??ga.opponent??gb.opponentName??gb.opponent??key,teamA:{date:ga.date??null,margin:marginA,result:classify(ga)},teamB:{date:gb.date??null,margin:marginB,result:classify(gb)},marginDifferential:marginA===null||marginB===null?null:round(marginA-marginB),coverage:{A:marginA!==null,B:marginB!==null}};
  });
  return {version:'loss-patterns-v1',sport,teams:{A:a,B:b},sharedOpponents:shared,sharedOpponentCount:shared.length,limitations:['Only completed game records with scores can be classified.','A shared opponent is matched by provider ID when available, otherwise normalized opponent name.','Schedule date, venue, injuries, rest, and opponent strength are not adjusted in raw margin comparisons.','Missing box-score fields remain unavailable; flags are descriptive, not causal.']};
}
