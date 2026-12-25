// Rank distance is optional context, not an eligibility gate or style-similarity claim.
export function selectComparable(games,targetRank,limit=3){
 const completed=[...games].filter(g=>g.status==='completed'&&Number.isFinite(Date.parse(g.date || '')));
 if(!Number.isInteger(targetRank)||targetRank<1)return completed.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,limit);
 return completed.sort((a,b)=>{
  const ad=Number.isInteger(a.opponentRank)&&a.opponentRank>=1?Math.abs(a.opponentRank-targetRank):Number.POSITIVE_INFINITY;
  const bd=Number.isInteger(b.opponentRank)&&b.opponentRank>=1?Math.abs(b.opponentRank-targetRank):Number.POSITIVE_INFINITY;
  return ad-bd||(Number.isInteger(a.opponentRank)?a.opponentRank:Number.POSITIVE_INFINITY)-(Number.isInteger(b.opponentRank)?b.opponentRank:Number.POSITIVE_INFINITY)||Date.parse(b.date)-Date.parse(a.date);
 }).slice(0,limit);
}
const valid=x=>typeof x==='number'&&Number.isFinite(x);
export function analyzePlays(plays,game,teamId){
 if(!Array.isArray(plays)||!plays.length||!['home','away'].includes(String(game.homeOrAway).toLowerCase()))return {status:'unavailable'};
 const home=game.homeOrAway.toLowerCase()==='home';
 const seen=new Set();const events=plays.filter(p=>String(p.gameId)===String(game.gameId)&&valid(p.period)&&valid(p.secondsRemaining)&&valid(p.homeScore)&&valid(p.awayScore)&&p.id!=null&&!seen.has(p.id)&&seen.add(p.id)).sort((a,b)=>a.period-b.period||b.secondsRemaining-a.secondsRemaining||Number(a.id)-Number(b.id));
 const final=events.at(-1);if(!final||final.period<2||final.secondsRemaining!==0||(home?final.homeScore:final.awayScore)!==game.points||(home?final.awayScore:final.homeScore)!==game.opponentPoints)return {status:'incomplete',events:events.length};
 const halves={};let own=0,opp=0,run=0,againstRun=0,bestRun=0,worstRun=0,lastScore=0,drought=0,invalid=false;
 const timeline=[];
 for(const p of events){const h=halves[p.period]??={points:0,allowed:0,turnovers:0,fouls:0,offensiveRebounds:0,fieldGoalAttempts:0,freeThrowAttempts:0};const a=home?p.homeScore:p.awayScore,b=home?p.awayScore:p.homeScore,da=a-own,db=b-opp;const elapsed=(Math.min(p.period-1,2)*1200+Math.max(0,p.period-3)*300)+(p.period<=2?1200:300)-p.secondsRemaining;if(da<0||db<0||da+db>4)invalid=true;h.points+=da;h.allowed+=db;if(da>0){run+=da;againstRun=0;bestRun=Math.max(bestRun,run);drought=Math.max(drought,elapsed-lastScore);lastScore=elapsed;}if(db>0){againstRun+=db;run=0;worstRun=Math.max(worstRun,againstRun);}own=a;opp=b;
  if(String(p.teamId)===String(teamId)){const type=String(p.playType||'').toLowerCase(),txt=String(p.playText||'').toLowerCase();if(/turnover/.test(type))h.turnovers++;if(/foul/.test(type)&&!/drawn/.test(type))h.fouls++;if(/offensive rebound/.test(type+' '+txt))h.offensiveRebounds++;if(p.shootingPlay===true){if(/free throw/.test(type+' '+txt))h.freeThrowAttempts++;else h.fieldGoalAttempts++;}}
  timeline.push({period:p.period,secondsRemaining:p.secondsRemaining,own,opp,teamId:p.teamId,playType:p.playType});
 }
 if(invalid)return {status:'incomplete',events:events.length,reason:'Score discontinuity'};
 drought=Math.max(drought,2400+Math.max(0,final.period-2)*300-lastScore);
 for(const h of Object.values(halves))h.estimatedPossessions=h.fieldGoalAttempts-h.offensiveRebounds+h.turnovers+.475*h.freeThrowAttempts;
 return {status:'available',events:events.length,bestScoringRun:bestRun,worstAllowedRun:worstRun,longestScoringDroughtSeconds:drought,periods:halves,method:'Score-validated event timeline; possession counts are box-score approximations, not an exact possession parser',timeline};
}
