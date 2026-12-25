import { createHash } from 'node:crypto';
import { pairedProfiles, FT_FACTOR } from './reconstruction.js';
import { round } from './calculator.js';

export const MONTE_CARLO_VERSION = 'possession-bootstrap-v1';
export const TRIALS = 10000;
export const SEGMENTS = 10;
const keys = ['pace','turnoverRate','threeShare','twoPct','threePct','ftPct','ftRate','orbRate'];
const mid = (a,b) => Object.fromEntries(keys.map(k => [k,(a[k]+b[k])/2]));
function rng(seed) { let a=seed>>>0; return ()=>{a=(a+0x6D2B79F5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296;}; }
const valid = r => keys.every(k=>Number.isFinite(r[k])) && r.pace>0 && r.pace<=200 && r.ftRate>=0 && r.ftRate<=10 && ['turnoverRate','threeShare','twoPct','threePct','ftPct','orbRate'].every(k=>r[k]>=0&&r[k]<=1) && r.turnoverRate<1;

// One possession: turnover, then shot/FT trip; missed field goals can extend the possession.
// A free-throw trip averages 1/0.475 attempts, matching the reconstruction identity in expectation.
// This is an approximation: no and-ones, free-throw rebounds, intentional fouling or overtime.
export function simulatePossession(r, random, tally = null) {
  if(random()<r.turnoverRate){if(tally)tally.turnovers++;return 0;}
  const ftTrip=FT_FACTOR*r.ftRate/(1+FT_FACTOR*r.ftRate);
  for(let action=0;action<256;action++){
    if(random()<ftTrip){const attempts=2+(random()<1/FT_FACTOR-2?1:0);let points=0;for(let i=0;i<attempts;i++)if(random()<r.ftPct)points++;if(tally){tally.freeThrowAttempts+=attempts;tally.freeThrowMakes+=points;}return points;}
    const three=random()<r.threeShare;
    if(tally)tally[three?'threeAttempts':'twoAttempts']++;
    if(random()<(three?r.threePct:r.twoPct)){if(tally)tally[three?'threeMakes':'twoMakes']++;return three?3:2;}
    if(random()>=r.orbRate)return 0;
    if(tally)tally.offensiveRebounds++;
  }
  throw new Error('Possession did not terminate; invalid or extreme historical rates.');
}

function simulateDetailedPossession(r, random) {
  const result = { possessions: 1, turnovers: 0, twoAttempts: 0, twoMakes: 0, threeAttempts: 0, threeMakes: 0, freeThrowAttempts: 0, freeThrowMakes: 0, offensiveRebounds: 0, points: 0 };
  if (random() < r.turnoverRate) { result.turnovers = 1; return result; }
  const ftTrip = FT_FACTOR * r.ftRate / (1 + FT_FACTOR * r.ftRate);
  for (let action = 0; action < 256; action++) {
    if (random() < ftTrip) {
      const attempts = 2 + (random() < 1 / FT_FACTOR - 2 ? 1 : 0);
      result.freeThrowAttempts += attempts;
      for (let i = 0; i < attempts; i++) {
        if (random() < r.ftPct) { result.freeThrowMakes++; result.points++; }
      }
      return result;
    }
    const three = random() < r.threeShare;
    if (three) result.threeAttempts++; else result.twoAttempts++;
    if (random() < (three ? r.threePct : r.twoPct)) {
      if (three) result.threeMakes++; else result.twoMakes++;
      result.points += three ? 3 : 2;
      return result;
    }
    if (random() >= r.orbRate) return result;
    result.offensiveRebounds++;
  }
  throw new Error('Possession did not terminate; invalid or extreme historical rates.');
}

function stats(values){const s=[...values].sort((a,b)=>a-b);const mean=s.reduce((a,b)=>a+b,0)/s.length;const q=p=>{const i=(s.length-1)*p;return round(s[Math.floor(i)]+(s[Math.ceil(i)]-s[Math.floor(i)])*(i%1));};return {mean:round(mean),standardDeviation:round(Math.sqrt(s.reduce((acc,x)=>acc+(x-mean)**2,0)/s.length)),median:q(.5),p10:q(.1),p90:q(.9),min:s[0],max:s.at(-1)};}
function histogram(values,step=5){const counts=new Map();for(const x of values){const lo=Math.floor(x/step)*step;counts.set(lo,(counts.get(lo)||0)+1);}return [...counts].sort((a,b)=>a[0]-b[0]).map(([lower,count])=>({lower,upper:lower+step-1,count}));}
function emptySegment(){return {possessions:0,turnovers:0,twoAttempts:0,twoMakes:0,threeAttempts:0,threeMakes:0,freeThrowAttempts:0,freeThrowMakes:0,offensiveRebounds:0,points:0};}
function emptySegmentDistributions(){return Object.fromEntries(Object.keys(emptySegment()).map(key=>[key,[]]));}
function addSegment(target, source){for(const key of Object.keys(target))target[key]+=source[key]||0;}
function simulateDetailedGame(ra, rb, pace, random, label, trial) {
  const possessions = Math.floor(pace) + (random() < pace % 1 ? 1 : 0);
  const segments = Array.from({length: SEGMENTS}, () => ({A: emptySegment(), B: emptySegment()}));
  for (let p = 0; p < possessions; p++) {
    const segment = Math.min(SEGMENTS - 1, Math.floor(p * SEGMENTS / possessions));
    addSegment(segments[segment].A, simulateDetailedPossession(ra, random));
    addSegment(segments[segment].B, simulateDetailedPossession(rb, random));
  }
  let cumulativeA = 0, cumulativeB = 0, previousPace = null;
  const timeline = segments.map((segment, index) => {
    cumulativeA += segment.A.points; cumulativeB += segment.B.points;
    const pacePer40 = round(((segment.A.possessions + segment.B.possessions) / 2) * 10);
    const scoringDifference = segment.A.points - segment.B.points;
    const row = { segment: index + 1, minutes: `${index * 4}-${(index + 1) * 4}`, A: segment.A, B: segment.B, cumulativeScore: { A: cumulativeA, B: cumulativeB }, margin: cumulativeA - cumulativeB, scoringRun: { leader: scoringDifference > 0 ? 'A' : scoringDifference < 0 ? 'B' : 'tie', points: Math.abs(scoringDifference) }, pacePer40, paceChange: previousPace == null ? null : round(pacePer40 - previousPace) };
    previousPace = pacePer40;
    return row;
  });
  return { label, trial, possessions, final: { A: cumulativeA, B: cumulativeB, margin: cumulativeA - cumulativeB, total: cumulativeA + cumulativeB }, timeline };
}
export function monteCarloMatchup(gamesA,gamesB){
  const A=pairedProfiles(gamesA),B=pairedProfiles(gamesB),coverage={A:A.length,B:B.length};
  const unavailable=reason=>({status:'insufficient_data',version:MONTE_CARLO_VERSION,coverage,reason});
  if(A.length<3||B.length<3)return unavailable('At least three complete paired historical box scores per team required.');
  const pairs=[];
  for(const a of A)for(const b of B){if(String(a.gameId)===String(b.gameId))continue;const ra=mid(a.offense,b.allowance),rb=mid(b.offense,a.allowance);if(!valid(ra)||!valid(rb))return unavailable('Invalid historical matchup rates.');pairs.push({ra,rb,pace:(ra.pace+rb.pace)/2});}
  if(!pairs.length)return unavailable('No distinct historical profile pairs.');
  const seed=createHash('sha256').update(JSON.stringify([MONTE_CARLO_VERSION,A,B])).digest().readUInt32LE(0),random=rng(seed);
  const scoresA=[],scoresB=[],margins=[],totals=[],paces=[];let leadsA=0,leadsB=0,ties=0;
  const tallyA=emptySegment(),tallyB=emptySegment(),joint=new Map();
  const segmentScores=Array.from({length:SEGMENTS},()=>({A:0,B:0}));
  const segmentRows=Array.from({length:SEGMENTS},()=>({A:emptySegmentDistributions(),B:emptySegmentDistributions()}));
  const candidates={};
  const choose=(key,game,better)=>{if(!candidates[key]||better(game,candidates[key]))candidates[key]=game;};
  try{
    for(let trial=0;trial<TRIALS;trial++){
      const {ra,rb,pace}=pairs[Math.floor(random()*pairs.length)];
      const game=simulateDetailedGame(ra,rb,pace,random,null,trial+1);
      const a=game.final.A,b=game.final.B;
      for(const row of game.timeline){
        const idx=row.segment-1;
        segmentScores[idx].A+=row.A.points;
        segmentScores[idx].B+=row.B.points;
        for(const side of ['A','B']){
          const targetTally=side==='A'?tallyA:tallyB;
          for(const key of Object.keys(segmentRows[idx][side])){
            const val=row[side][key];
            segmentRows[idx][side][key].push(val);
            targetTally[key]+=val;
          }
        }
      }
      choose('close_game',game,(x,y)=>Math.abs(x.final.margin)<Math.abs(y.final.margin));
      choose('high_scoring',game,(x,y)=>x.final.total>y.final.total);
      choose('low_scoring',game,(x,y)=>x.final.total<y.final.total);
      if(game.final.margin>0)choose('A_win',game,(x,y)=>x.final.margin>y.final.margin);
      if(game.final.margin<0)choose('B_win',game,(x,y)=>x.final.margin<y.final.margin);
      const jointKey=`${a+b},${a-b}`;joint.set(jointKey,(joint.get(jointKey)||0)+1);
      scoresA.push(a);scoresB.push(b);margins.push(a-b);totals.push(a+b);paces.push(game.possessions);
      if(a>b)leadsA++;else if(b>a)leadsB++;else ties++;
    }
  }catch{return unavailable('A sampled possession failed to terminate; no partial simulation reported.');}
  const channelKeys=['twoAttempts','twoMakes','threeAttempts','threeMakes','freeThrowAttempts','freeThrowMakes','turnovers','offensiveRebounds'];
  const transparency={
    segments:segmentRows.map((row,index)=>({
      segment:index+1,
      minutes:`${index*4}-${(index+1)*4}`,
      A:Object.fromEntries(Object.entries(row.A).map(([key,values])=>[key,stats(values)])),
      B:Object.fromEntries(Object.entries(row.B).map(([key,values])=>[key,stats(values)]))
    })),
    representativeGames:Object.fromEntries(Object.entries(candidates).map(([label,game])=>[label,{...game,label}])),
    audit:{
      regulationSegments:SEGMENTS,
      segmentMinutes:4,
      seed,
      singleRunUnified:true,
      process:['Historical paired profiles','Opposing-rate midpoints','Shared regulation possessions','Turnover and scoring-opportunity outcomes','Single-run chronological ten-segment aggregation','Final distributions'],
      limitations:['Representative games are deterministic examples selected from the exact same seeded 10,000-trial simulation run.','Segment scoring runs are model segment differentials, not actual historical run sequences.','No overtime, substitutions, late-game strategy, intentional fouling or free-throw rebounds are modeled.','Segment distributions describe this model output and are not calibrated probabilities.']
    }
  };
  return {status:'available',version:MONTE_CARLO_VERSION,trials:TRIALS,seed,coverage,historicalPairs:pairs.length,
    method:'Uniform bootstrap of distinct paired game profiles; opposing-rate midpoints; randomized possession outcomes at shared regulation pace',
    scoreA:stats(scoresA),scoreB:stats(scoresB),margin:stats(margins),total:stats(totals),pace:stats(paces),counts:{A:leadsA,B:leadsB,tie:ties},frequencies:{A:round(100*leadsA/TRIALS),B:round(100*leadsB/TRIALS),tie:round(100*ties/TRIALS)},histograms:{scoreA:histogram(scoresA),scoreB:histogram(scoresB),margin:histogram(margins),total:histogram(totals)},
    jointOutcomes:[...joint].map(([key,count])=>{const [total,margin]=key.split(',').map(Number);return {total,margin,count};}),
    channelMeans:{A:Object.fromEntries(channelKeys.map(key=>[key,round(tallyA[key]/TRIALS)])),B:Object.fromEntries(channelKeys.map(key=>[key,round(tallyB[key]/TRIALS)]))},
    segments:segmentScores.map((segment,index)=>({fromMinute:index*4,toMinute:(index+1)*4,A:round(segment.A/TRIALS),B:round(segment.B/TRIALS)})),
    transparency,
    warnings:['Simulated regulation scores; ties retained. No overtime, late-game strategy, substitutions, explicit fouling or free-throw rebounds. Possessions conditionally independent within a sampled game profile.','10,000 trials reduce simulation noise, not historical sample uncertainty. Frequencies are model outputs, not calibrated real-game probabilities.',...(Math.min(A.length,B.length)<10?['Sparse historical sample: fewer than ten complete games per team.']:[])]};
}
