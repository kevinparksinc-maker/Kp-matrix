import assert from 'node:assert/strict';
import { compareTeamGames } from '../src/matchup.js';
import { generateReasoning, reasoningStatus } from '../src/reasoning.js';

const baseUrl = `http://127.0.0.1:${process.env.PORT || 3000}`;
const status = reasoningStatus();
const sections = ['conclusion', 'matchupDynamics', 'conflictingEvidence', 'reversalConditions', 'limitations'];
const unit = (possessions = 70, made = 20) => ({
  possessions,
  twoPointFieldGoals: { made, attempted: 40 },
  threePointFieldGoals: { made: 8, attempted: 24 },
  freeThrows: { made: 12, attempted: 16 },
  rebounds: { offensive: 10, defensive: 25 },
  turnovers: { total: 12 }
});
const games = prefix => [0, 1, 2, 3].map(i => ({
  gameId: `${prefix}${i}`,
  date: `2026-11-0${i + 1}T00:00:00Z`,
  status: 'completed',
  qualifiesTop200: true,
  opponentRank: 80 + i,
  points: 76,
  opponentPoints: 72,
  stats: unit(70 + i, 20),
  againstStats: unit(70 + i, 18)
}));

assert.equal(status.configured, true, 'AI_API_KEY is not available to the server process.');
assert.equal(status.accessCodeRequired, false, 'AI report access is still password-protected.');
assert.equal(status.provider, 'Google Gemini');
assert.equal(status.model, 'gemini-3.8-flash');

const httpStatus = await fetch(`${baseUrl}/api/reasoning/status`);
assert.equal(httpStatus.status, 200);
const publicStatus = await httpStatus.json();
assert.equal(publicStatus.configured, true);
assert.equal(publicStatus.accessCodeRequired, false);

const gate = await fetch(`${baseUrl}/api/reasoning`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ calculationId: 'verification-only', window: 'season' })
});
assert.notEqual(gate.status, 403, 'AI report route is still requiring the disabled private access code.');

const result = compareTeamGames({
  sport: 'basketball',
  teamA: { teamId: '1', teamName: 'Verification Alpha', games: games('a') },
  teamB: { teamId: '2', teamName: 'Verification Beta', games: games('b') },
  retrievedAt: '2026-11-20T00:00:00Z'
});
const report = await generateReasoning(result, 'season');
assert.equal(report.status, 'available');
assert.equal(report.model, 'gemini-3.8-flash');
for (const section of sections) {
  assert.ok(report.report[section]?.text);
  assert.ok(report.report[section]?.evidenceIds.length > 0);
}

console.log(JSON.stringify({
  ok: true,
  provider: report.model === 'gemini-3.8-flash' ? 'Google Gemini' : 'configured compatible provider',
  model: report.model,
  accessCodeRequired: publicStatus.accessCodeRequired,
  unauthorizedReportStatus: gate.status,
  reportStatus: report.status,
  sections: Object.fromEntries(sections.map(key => [key, {
    characters: report.report[key].text.length,
    evidenceReferences: report.report[key].evidenceIds.length
  }])),
  conclusionPreview: report.report.conclusion.text.slice(0, 280),
  notice: report.notice
}, null, 2));
