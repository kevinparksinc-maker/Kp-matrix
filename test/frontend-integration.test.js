import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../public/', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');

const gameDayHooks = [
  'gameday-sport', 'gameday-date', 'gameday-interval', 'gameday-refresh', 'gameday-next-games', 'gameday-status',
  'provider-detail', 'mode-label', 'count-live', 'count-upcoming', 'count-final', 'gameday-games',
  'gameday-detail', 'live-intelligence-empty', 'live-intelligence-content', 'history-limit',
  'history-sport', 'history-refresh', 'history-status', 'history-results', 'history-breakdowns',
  'history-games', 'experiment-form', 'experiment-name', 'experiment-save', 'experiment-status',
  'experiment-list'
];

test('shipped page mounts every Game Day controller hook and connected section', async () => {
  const html = await read('index.html');
  for (const id of gameDayHooks) assert.match(html, new RegExp(`id=["']${id}["']`), `missing #${id}`);
  for (const anchor of ['gameday', 'pregame-analysis', 'simulation-lab', 'live-intelligence', 'historical-validation', 'formula-lab']) {
    assert.match(html, new RegExp(`href=["']#${anchor}["']`), `missing navigation anchor #${anchor}`);
    assert.match(html, new RegExp(`id=["']${anchor}["']`), `missing section #${anchor}`);
  }
  assert.match(html, /<script src="\/app\.js" type="module"><\/script>/);
  assert.match(html, /<script src="\/gameday\.js"><\/script>/);
});

test('matchup frontend dispatches the Game Day integration event after rendering', async () => {
  const app = await read('app.js');
  assert.match(app, /new CustomEvent\('rawnumbers:matchup',\s*\{\s*detail:\s*result\s*\}\)/);
  const gameDay = await read('gameday.js');
  assert.match(gameDay, /rawnumbers:matchup/);
  assert.match(gameDay, /autoLockEligibleForecasts\(event\.detail\)/);
});

test('Game Day exposes a direct handoff into Pregame Analysis', async () => {
  const app = await read('app.js');
  const gameDay = await read('gameday.js');
  assert.match(gameDay, /Run this matchup in Pregame Analysis/);
  assert.match(gameDay, /rawnumbers:game-selection/);
  assert.match(gameDay, /autoCalculate: true/);
  assert.match(gameDay, /dispatchGameSelection\(game\)/);
  assert.match(app, /rawnumbers:game-selection/);
  assert.match(app, /team-a/);
  assert.match(app, /team-b/);
  assert.match(app, /if \(game\.autoCalculate !== false\)/);
  assert.match(app, /await calculateReal\(\)/);
  assert.match(app, /simulation-lab.*scrollIntoView/);
});

test('Simulation Lab renders transparent segment and representative-game data', async () => {
  const app = await read('app.js');
  const html = await read('index.html');
  assert.match(html, /id="simulation-lab"/);
  assert.match(html, /simulation-lab-content/);
  assert.match(app, /renderSimulationLab/);
  assert.match(app, /simulation-game-picker/);
  assert.match(app, /Representative simulated games/);
});

test('AI control exposes generation and regeneration behavior', async () => {
  const app = await read('app.js');
  const html = await read('index.html');
  assert.match(html, /id="ai-generate"/);
  assert.match(app, /Generate Intelligence Report/);
  assert.match(app, /Regenerate Intelligence Report/);
  assert.match(app, /force:true/);
  assert.match(html, /id="ai-question"/);
  assert.match(html, /id="ai-auto"/);
  assert.match(app, /focusQuestion|question/);
});

test('Game Day defaults to a populated category and can find the next verified game date', async () => {
  const gameDay = await read('gameday.js');
  assert.match(gameDay, /populatedCategory/);
  assert.match(gameDay, /No verified fixtures were returned in the next 14 days/);
  assert.match(gameDay, /No synthetic games are substituted/);
});
