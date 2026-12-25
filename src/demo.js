import {analyze} from './engine.js';import {fixture} from './fixture.js';
for(const sport of ['football','basketball']){const r=analyze(fixture(sport));console.log(JSON.stringify({sport,assessment:r.assessment,weightedIndex:r.weightedIndex,coverage:r.coverage,projection:r.projection,categoryWins:r.categoryWins,matrix:r.matrix,warnings:r.warnings},null,2));}
