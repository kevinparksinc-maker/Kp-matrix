import { round } from './calculator.js';
export const FT_FACTOR = 0.475;
const n = x => (typeof x === 'number' || (typeof x === 'string' && x.trim())) && Number.isFinite(Number(x)) ? Number(x) : null;
const avg = xs => xs.reduce((s,x)=>s+x,0)/xs.length;
const mid = (a,b)=>(a+b)/2;
const keys=['pace','turnoverRate','threeShare','twoPct','threePct','ftPct','ftRate','orbRate'];
// Keep each game's offensive and defensive rates together. No invented missing values.
export function gameProfile(game, side) {
 const s=side==='for'?game.stats:game.againstStats, d=side==='for'?game.againstStats:game.stats;
 if(!s||!d)return null;
 const p=n(s.possessions), p2=n(d.possessions), t=n(s.turnovers?.total), a2=n(s.twoPointFieldGoals?.attempted), m2=n(s.twoPointFieldGoals?.made), a3=n(s.threePointFieldGoals?.attempted), m3=n(s.threePointFieldGoals?.made), fa=n(s.freeThrows?.attempted), fm=n(s.freeThrows?.made), or=n(s.rebounds?.offensive), dr=n(d.rebounds?.defensive);
 if([p,p2,t,a2,m2,a3,m3,fa,fm,or,dr].some(x=>x===null||x<0)||p<=0||p2<=0||a2<=0||a3<=0||fa<=0||or+dr<=0||t>=p||m2>a2||m3>a3||fm>fa)return null;
 return {pace:mid(p,p2)*(n(game.gameMinutes)>40?40/n(game.gameMinutes):1),turnoverRate:t/p,threeShare:a3/(a2+a3),twoPct:m2/a2,threePct:m3/a3,ftPct:fm/fa,ftRate:fa/(a2+a3),orbRate:or/(or+dr)};
}
export function pairedProfiles(games){return games.flatMap(g=>{const offense=gameProfile(g,'for'), allowance=gameProfile(g,'against');return offense&&allowance?[{gameId:g.gameId,offense,allowance}]:[];});}
function averageProfile(records,side){return Object.fromEntries(keys.map(k=>[k,avg(records.map(x=>x[side][k]))]));}
function matchupRates(a,b){return Object.fromEntries(keys.map(k=>[k,mid(a[k],b[k])]));}
// Possessions ≈ FGA - ORB + TOV + 0.475 FTA; ORB estimated from missed FGA.
export function reconstructSide(pace,r){
 const fgPct=(1-r.threeShare)*r.twoPct+r.threeShare*r.threePct;
 const turnover=pace*r.turnoverRate;
 const denom=1+FT_FACTOR*r.ftRate-r.orbRate*(1-fgPct);
 if(!Number.isFinite(denom)||denom<=0||pace<=0||turnover>=pace)return null;
 const fga=(pace-turnover)/denom, twoAttempts=fga*(1-r.threeShare),threeAttempts=fga*r.threeShare,freeAttempts=fga*r.ftRate;
 const twoMade=twoAttempts*r.twoPct,threeMade=threeAttempts*r.threePct,freeMade=freeAttempts*r.ftPct;
 const offensiveRebounds=fga*(1-fgPct)*r.orbRate;
 return {possessions:pace,turnovers:turnover,fieldGoalAttempts:fga,offensiveRebounds,twoAttempts,threeAttempts,freeAttempts,twoMade,threeMade,freeMade,points:2*twoMade+3*threeMade+freeMade,pointsPerPossession:(2*twoMade+3*threeMade+freeMade)/pace,rates:r,estimatedPossessions:fga-offensiveRebounds+turnover+FT_FACTOR*freeAttempts};
}
function reconstruct(a,b){const ra=matchupRates(a.offense,b.allowance),rb=matchupRates(b.offense,a.allowance),pace=mid(ra.pace,rb.pace);const A=reconstructSide(pace,ra),B=reconstructSide(pace,rb);return A&&B?{A,B,pace}:null;}
function q(xs,p){const sorted=[...xs].sort((a,b)=>a-b),i=(sorted.length-1)*p;return sorted[Math.floor(i)]+(sorted[Math.ceil(i)]-sorted[Math.floor(i)])*(i-Math.floor(i));}
function distribution(xs){return {mean:round(avg(xs)),median:round(q(xs,.5)),p10:round(q(xs,.1)),p90:round(q(xs,.9)),min:round(Math.min(...xs)),max:round(Math.max(...xs))};}
export function reconstructMatchup(gamesA,gamesB){
 const A=pairedProfiles(gamesA),B=pairedProfiles(gamesB),coverage={A:A.length,B:B.length};
 const method='Opposing-rate midpoint; shared pace; FGA − ORB + TOV + 0.475 × FTA; points = 2×2PM + 3×3PM + FTM';
 if(A.length<3||B.length<3)return {status:'insufficient_data',coverage,method,simulation:{status:'insufficient_data'},warnings:['At least three complete paired box scores per team required; no missing statistics imputed.']};
 const baseline=reconstruct({offense:averageProfile(A,'offense'),allowance:averageProfile(A,'allowance')},{offense:averageProfile(B,'offense'),allowance:averageProfile(B,'allowance')});
 if(!baseline)return {status:'insufficient_data',coverage,method,simulation:{status:'insufficient_data'}};
 // Enumerate empirical joint game profiles instead of random independent metric perturbation.
 // Shared historical game IDs are excluded to avoid pairing the same observation twice.
 const pairs=[];for(const a of A)for(const b of B){if(a.gameId&&a.gameId===b.gameId)continue;const x=reconstruct(a,b);if(x)pairs.push({A:x.A.points,B:x.B.points});}
 const simulation=pairs.length?{status:'available',method:'Exact cross-product of paired historical game profiles; equal weights; no user variance controls',scenarios:pairs.length,coverage,scoreA:distribution(pairs.map(x=>x.A)),scoreB:distribution(pairs.map(x=>x.B)),margin:distribution(pairs.map(x=>x.A-x.B)),total:distribution(pairs.map(x=>x.A+x.B)),frequencies:{A:round(100*pairs.filter(x=>x.A>x.B).length/pairs.length),B:round(100*pairs.filter(x=>x.B>x.A).length/pairs.length),tie:round(100*pairs.filter(x=>x.A===x.B).length/pairs.length)},warning:'Scenario frequencies and descriptive ranges are not calibrated probabilities or prediction intervals.'}:{status:'insufficient_data'};
 return {status:'available',coverage,method,baseline,projection:{A:round(baseline.A.points),B:round(baseline.B.points),margin:round(baseline.A.points-baseline.B.points),total:round(baseline.A.points+baseline.B.points),method},simulation,warnings:['Box-score possession identity is approximate; rebounds from free-throw misses and non-possession free throws are not modeled separately. Free-throw opportunities reflect observed FTA/FGA; fouls are descriptive, not double counted.',...(Math.min(A.length,B.length)<10?['Sparse sample: fewer than ten complete games per team.']:[])]};
}
