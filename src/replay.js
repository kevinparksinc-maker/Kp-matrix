import { compareTeamGames } from './matchup.js';
// Caller supplies immutable archived snapshots; current-season feeds are not valid replay inputs.
export function replayMatchups(cases){
 const seen=new Set(),results=[];
 for(const c of cases){
  const {gameId,asOf,startsAt,actual,teamA,teamB}=c;
  const cutoff=Date.parse(asOf),start=Date.parse(startsAt);
  if(!gameId||seen.has(gameId)||!Number.isFinite(cutoff)||!Number.isFinite(start)||cutoff>=start||teamA.teamId===teamB.teamId||actual?.gameId!==gameId||actual?.teamAId!==teamA.teamId||actual?.teamBId!==teamB.teamId||actual?.status!=='final'||!(Date.parse(actual.endedAt)>start)||!(Date.parse(actual.availableAt)>=Date.parse(actual.endedAt))||![actual.A,actual.B].every(x=>Number.isInteger(x)&&x>=0))throw new Error('Invalid archived replay case');
  seen.add(gameId);
  const exclude=t=>({...t,games:(t.games||[]).filter(g=>String(g.gameId)!==String(gameId))});
  const result=compareTeamGames({sport:'basketball',teamA:exclude(teamA),teamB:exclude(teamB),asOf,retrievedAt:asOf});
  const w=result.windows.season;
  const error=p=>p&&Number.isFinite(p.A)&&Number.isFinite(p.B)?{scoreMAE:(Math.abs(p.A-actual.A)+Math.abs(p.B-actual.B))/2,marginAE:Math.abs(p.A-p.B-actual.A+actual.B),totalAE:Math.abs(p.A+p.B-actual.A-actual.B)}:null;
  results.push({gameId,asOf,coverage:w.sample,actual,midpoint:error(w.midpointBaseline),reconstruction:error(w.activeProjection),monteCarlo:error(w.monteCarlo?.status==='available'?{A:w.monteCarlo.scoreA.mean,B:w.monteCarlo.scoreB.mean}:null)});
 }
 const comparable=results.filter(r=>r.midpoint&&r.reconstruction);
 const aggregate=(key,subset=comparable)=>subset.length?Object.fromEntries(['scoreMAE','marginAE','totalAE'].map(metric=>[metric,subset.reduce((s,r)=>s+r[key][metric],0)/subset.length])):null;
 const allThree=comparable.filter(r=>r.monteCarlo);
 return {cases:results.length,comparableCases:comparable.length,midpoint:aggregate('midpoint'),reconstruction:aggregate('reconstruction'),allThree:{cases:allThree.length,midpoint:aggregate('midpoint',allThree),reconstruction:aggregate('reconstruction',allThree),monteCarlo:aggregate('monteCarlo',allThree)},results,warning:'Archived source timestamps must be independently authenticated; no model calibration or claimed out-of-sample accuracy.'};
}
