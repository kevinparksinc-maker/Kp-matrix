import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('index.html reflects 7 leagues, loads workspace-unify.js, and wires all cross-panel handoffs', async () => {
  const html = await readFile('public/index.html', 'utf8');
  assert.match(html, /id="ou-live-badge">7 LEAGUES</);
  assert.match(html, /id="ou-open-pregame"/);
  assert.match(html, /id="ou-ask-ai"/);
  assert.match(html, /id="ai-open-chat"/);
  assert.match(html, /id="imi-open-chat"/);
  assert.match(html, /id="intel-open-chat"/);
  assert.match(html, /src="\/workspace-unify\.js"/);

  // Confirm IMI stays inside always-visible #pregame-analysis
  assert.ok(html.indexOf('id="independent-matchup-intelligence"') > html.indexOf('id="pregame-analysis"'));
  assert.ok(html.indexOf('id="independent-matchup-intelligence"') < html.indexOf('id="result"'));
});

test('workspace-unify.js stays strictly DOM-safe and coordinates multi-page routing, nav, context strip, and AI handoffs', async () => {
  const js = await readFile('public/workspace-unify.js', 'utf8');
  assert.equal(/\.innerHTML\s*=/.test(js), false);
  assert.equal(/window\.prompt\s*\(/.test(js), false);
  assert.match(js, /rn-context-strip/);
  assert.match(js, /PAGE_GROUPS/);
  assert.match(js, /rn-page-hidden/);
  assert.match(js, /hashchange/);
  assert.match(js, /rn-sim-empty-card/);
  assert.match(js, /showPage/);
  assert.match(js, /ai-open-chat/);
  assert.match(js, /imi-open-chat/);
  assert.match(js, /intel-open-chat/);
  assert.match(js, /rawnumbers:open-chat/);
  assert.match(js, /rawnumbers:matchup-ready/);
  assert.match(js, /simulation-lab/);
});

test('styles.css defines missing --border token and responsive mobile nav rail + context strip', async () => {
  const css = await readFile('public/styles.css', 'utf8');
  assert.match(css, /--border:\s*var\(--line\)/);
  assert.match(css, /\.rn-context-strip/);
  assert.match(css, /\.primary-nav a\.is-active/);
  assert.match(css, /overflow-x:\s*auto/);
});

test('app.js emits single unified rawnumbers:matchup-ready with window and guards hidden simulation-lab scroll', async () => {
  const app = await readFile('public/app.js', 'utf8');
  const matches = app.match(/new CustomEvent\('rawnumbers:matchup-ready'/g) || [];
  assert.equal(matches.length, 1);
  assert.match(app, /window:\s*windowId/);
  assert.match(app, /outcomeRun\.onclick\s*=/);
  assert.match(app, /!\$\('simulation-lab'\)\?\.hidden/);
});

test('overunder.js displays 7 leagues and wires Load Pregame handoff cleanly', async () => {
  const ou = await readFile('public/overunder.js', 'utf8');
  assert.match(ou, /across 7 leagues/);
  assert.match(ou, /ou-open-pregame/);
  assert.match(ou, /rawnumbers:game-selection/);
});
