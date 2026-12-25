import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEEP_UNDERSTANDING_ENHANCEMENT, ENHANCEMENT_VERSION } from '../src/intelligence/enhancement-layer.js';

test('DEEP_UNDERSTANDING_ENHANCEMENT covers all additive pillars cleanly without domain drift', () => {
  assert.equal(ENHANCEMENT_VERSION, 'deep-understanding-v1');
  assert.match(DEEP_UNDERSTANDING_ENHANCEMENT, /Deep Understanding & Relational Thinking/);
  assert.match(DEEP_UNDERSTANDING_ENHANCEMENT, /Unified Synthesis/);
  assert.match(DEEP_UNDERSTANDING_ENHANCEMENT, /Clear, Conversational Communication Without Losing Depth/);
  assert.match(DEEP_UNDERSTANDING_ENHANCEMENT, /Grounded Accuracy/);
  assert.match(DEEP_UNDERSTANDING_ENHANCEMENT, /Never overrides existing formulas, output schemas, or evidence rules/);
  assert.equal(/tarot|astrology|birth chart/i.test(DEEP_UNDERSTANDING_ENHANCEMENT), false);
});

test('all 4 RAW NUMBERS AI prompt layers append DEEP_UNDERSTANDING_ENHANCEMENT while preserving original prompts', async () => {
  const analystChat = await readFile('src/intelligence/analyst-chat.js', 'utf8');
  const router = await readFile('src/intelligence/router.js', 'utf8');
  const independent = await readFile('src/intelligence/independent-matchup.js', 'utf8');
  const reasoning = await readFile('src/reasoning.js', 'utf8');

  for (const [name, src] of [
    ['analyst-chat.js', analystChat],
    ['router.js', router],
    ['independent-matchup.js', independent],
    ['reasoning.js', reasoning]
  ]) {
    assert.match(src, /DEEP_UNDERSTANDING_ENHANCEMENT/, `${name} must import and append DEEP_UNDERSTANDING_ENHANCEMENT`);
  }

  // Confirm core existing prompt rules & schemas remain intact
  assert.match(analystChat, /opposing-stat-50-50-v1/);
  assert.match(router, /theMatchup, theAdvantages, theHiddenMismatch, theStrategicBattle, theAiDiscovery, theSimulation, theDisagreement, theFinalPrediction/);
  assert.match(independent, /independentWinner/);
  assert.match(reasoning, /CRITICAL ACCURACY RULES FOR SIMULATIONS/);
  assert.match(reasoning, /Return a JSON object with exactly these keys: conclusion, matchupDynamics, conflictingEvidence, reversalConditions, limitations/);
});
