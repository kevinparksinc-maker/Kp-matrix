// Canonical paired fields. `against[key]` MUST be actual opponent production allowed,
// not e.g. defensive rebounds or a defensive success percentage with a different denominator.
const m=(key,unit,kind='mean',direction=1)=>({key,unit,kind,direction});
export const PAIRED={
 football:[m('points','points/game'),m('passYards','yards/game'),m('rushYards','yards/game'),m('totalYards','yards/game'),m('passYpa','yards/attempt','rate'),m('rushYpa','yards/carry','rate'),m('yardsPerPlay','yards/play','rate'),m('pointsPerDrive','points/drive','rate'),m('thirdDownPct','%','pct'),m('fourthDownPct','%','pct'),m('redZonePct','%','pct'),m('redZoneTdPct','%','pct'),m('sacksAllowed','sacks/game','mean',-1),m('turnovers','turnovers/game','mean',-1),m('secondHalfPoints','points/game'),m('completionPct','%','pct'),m('interceptionPct','%','pct',-1),m('explosivePlayPct','%','pct')],
 basketball:[m('points','points/game'),m('pointsPer100','points/100 possessions','per100'),m('twoPointPct','%','pct'),m('threePointPct','%','pct'),m('effectiveFgPct','%','pct'),m('rebounds','rebounds/game'),m('offensiveRebounds','rebounds/game'),m('offensiveReboundPct','%','pct'),m('turnovers','turnovers/game','mean',-1),m('turnoverPct','%','pct',-1),m('freeThrowRate','%','pct'),m('secondHalfPoints','points/game'),m('assistRate','%','pct'),m('stealPct','%','pct'),m('blockPct','%','pct')]
};
// Context/control statistics with no clean reciprocal resistance denominator stay separate.
export const CONTROL={football:[m('possessionMinutes','minutes/game'),m('fieldGoalPct','%','pct'),m('netPuntYards','yards/punt','rate'),m('returnYardsPerAttempt','yards/return','rate')],basketball:[m('freeThrowPct','%','pct'),m('possessions','possessions/game'),m('assists','assists/game'),m('defensiveRebounds','rebounds/game')]};
