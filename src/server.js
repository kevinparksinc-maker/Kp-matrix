import 'dotenv/config';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { buildEvidence, generateReasoning, isAccessCodeRequired, reasoningStatus, verifyReasoningConnection } from './reasoning.js';
import { intelligenceRouterStatus, runStrategicAnalysis } from './intelligence/router.js';
import { independentIntelligenceStatus, runIndependentMatchupIntelligence } from './intelligence/independent-matchup.js';
import { analystChatStatus, invalidateAnalystCache, streamAnalystChatTurn } from './intelligence/analyst-chat.js';
import { aggregateAsOfTeamStats, validDateOnly } from './boxscores/calculator.js';
import { fetchBoxScoreByLeague } from './boxscores/providers.js';
import { populationStudy, POPULATION_VERSION } from './population.js';
import { populationFixture } from './population-fixture.js';
import { providerStatus, getCollegeTeams, getCollegeTeamGames, getBasketballTempo, getBasketballBehavior } from './providers/cfbd.js';
import { compareTeamGames } from './matchup.js';
import { calculateRows } from './calculator.js';
import { liveFeedStatus } from './providers/sportsdataio.js';
import { getPublicCollegeTeamGames, getPublicCollegeTeams, getPublicFeaturedScoreboard, getPublicLiveCounts, getPublicLiveDetail, getPublicLiveScoreboard, getPublicPowerIndex, getPublicPregameMarketAndInjuries, publicFeedStatus } from './providers/espn.js';
import { getAllOverUnderBoard } from './providers/international.js';
import { getLeagueConfigById, listLeagueConfigs } from './leagues.js';
import { evaluateForecasts } from './gameday/calculations.js';
import { gameDayStatus, getGameDay, getGameDetail, loadPersistedLiveContext, lockGameForecast, persistPublicBoardGames, setGameDayStoreReady } from './gameday/service.js';
import { aiReportsForAnalysis, analysisPacket, appendChatMessage, boxScoresForGame, createChatThread, createExperiment, deleteChatThread, ensureGameDaySchema, getChatThread, getChatUsageSummary, getExperimentById, getStoredLeagueConfigs, injurySnapshotsForGame, listChatThreads, listExperiments, listLockedForecasts, marketLinesForGame, recordChatUsage, recordExperimentEvaluation, recordForecastClosingAddendum, saveAiReport, saveAnalysisPacket, saveInjurySnapshots, saveMarketLines, saveTeamBoxScores, storageBackend, teamBoxScoresForAsOf, togglePinChatMessage, updateChatThreadMeta, validationRows } from './gameday/store.js';
import { Ledger } from './ledger.js';
import { buildGameIntelligence } from './intelligence/game-intelligence.js';

const populationLedger = new Ledger(process.env.POPULATION_LEDGER_PATH || './data/population-ledger.json', populationStudy);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 3000);
const maxBody = 2_000_000;
const mime = { '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png' };
const calculations = new Map();
const reasoningCache = new Map();
const activeChatRequests = new Map();
let aiDay='', aiCalls=0;
function aiAuthorized(req){
  if(!isAccessCodeRequired(process.env))return true;
  const secret=process.env.AI_ACCESS_TOKEN;
  if(!secret)return false;
  const hash=x=>createHash('sha256').update(x).digest();
  return timingSafeEqual(hash(String(req.headers['x-ai-access-token']||'')),hash(secret));
}
async function runReasoning(req,res){
  if(!reasoningStatus().configured)return send(res,503,{error:'AI not configured. Add GEMINI_API_KEY (or AI_API_KEY) and a model to the server environment.'});
  if(!aiAuthorized(req))return send(res,403,{error:'AI access code required. Configure AI_ACCESS_TOKEN on the server and enter it in the report panel.'});
  const input=await readBody(req);
  if(typeof input.calculationId!=='string'||!['season','last5','last3'].includes(input.window))return send(res,400,{error:'A valid calculation and research window are required.'});
  const question=input.question??'';
  if(typeof question!=='string'||question.length>600)return send(res,400,{error:'Question must be at most 600 characters.'});
  const entry=calculations.get(input.calculationId);
  if(!entry||Date.now()-entry.savedAt>7200000)return send(res,404,{error:'Calculation expired. Calculate the matchup again.'});
  const key=`${input.calculationId}:${input.window}:${createHash('sha256').update(question.trim()).digest('hex')}`;
  if(reasoningCache.has(key) && input.force !== true)return send(res,200,await reasoningCache.get(key));
  const today=new Date().toISOString().slice(0,10);
  if(today!==aiDay){aiDay=today;aiCalls=0;}
  const configured=Number(process.env.AI_DAILY_LIMIT||20),limit=Number.isInteger(configured)&&configured>0?Math.min(configured,1000):20;
  if(aiCalls>=limit)return send(res,429,{error:'Daily AI request limit reached for this server.'});
  aiCalls++;
  if(reasoningCache.size>=300)reasoningCache.delete(reasoningCache.keys().next().value);
  const pending=generateReasoning(entry.result,input.window,{question:question.trim()});
  reasoningCache.set(key,pending);
  try {
    const report = await pending;
    let persistence = { status: 'unavailable' };
    try { await saveAiReport({ calculationId: input.calculationId, researchWindow: input.window, model: report.model, evidence: buildEvidence(entry.result, input.window, { question: question.trim() }), report: report.report }); persistence = { status: 'saved' }; }
    catch (error) { persistence = { status: 'unavailable', error: error.message }; }
    return send(res,200,{ ...report, persistence });
  } catch(error){
    reasoningCache.delete(key);
    try { await saveAiReport({ calculationId: input.calculationId, researchWindow: input.window, model: reasoningStatus().model, evidence: buildEvidence(entry.result, input.window, { question: question.trim() }), status: 'error', errorMessage: error.message }); } catch {}
    throw error;
  }
}
const rateBuckets = new Map();
const featureKeys = new Set(['possessions','offensiveEfficiency','defensiveEfficiency','strengthOfSchedule','recentPerformance','homeAway','restDays','playerAvailability','scoringOpportunities']);

const send = (res, status, responseBody, type='application/json; charset=utf-8') => {
  res.writeHead(status, { 'content-type':type, 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'referrer-policy':'strict-origin-when-cross-origin', 'content-security-policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; base-uri 'self'" });
  res.end(type.startsWith('application/json') ? JSON.stringify(responseBody) : responseBody);
};
async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBody) throw Object.assign(new Error('Request too large.'), { status: 413 });
  }
  try { return JSON.parse(raw || '{}'); } catch { throw Object.assign(new Error('Invalid JSON request.'), { status: 400 }); }
}
function rateLimit(req, res, limit, windowMs, bucketName) {
  const key = `${bucketName}:${req.socket.remoteAddress || 'unknown'}`;
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) bucket = { count: 0, resetAt: now + windowMs };
  bucket.count += 1;
  rateBuckets.set(key, bucket);
  if (rateBuckets.size > 2000) for (const [k, v] of rateBuckets) if (now >= v.resetAt) rateBuckets.delete(k);
  if (bucket.count <= limit) return true;
  res.setHeader('retry-after', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
  send(res, 429, { error: 'Request rate limit reached. Wait briefly before trying again.' });
  return false;
}
function rememberCalculation(result) {
  const now = Date.now();
  for (const [id, value] of calculations) if (now - value.savedAt > 2 * 60 * 60 * 1000) calculations.delete(id);
  if (calculations.size >= 500) calculations.delete(calculations.keys().next().value);
  const calculationId = randomUUID();
  calculations.set(calculationId, { result, savedAt: now });
  return { ...result, calculationId };
}
function publicError(error) {
  if (error?.status && error.status < 500) return error.message || 'Request could not be completed.';
  if (error?.status === 503 && typeof error.message === 'string') return error.message;
  return 'The provider or storage service is temporarily unavailable. Try again shortly.';
}
function validateExperiment(body) {
  if (body?.baselineVersion !== 'opposing-stat-50-50-v1') throw Object.assign(new Error('Experimental candidates must preserve the opposing-stat-50-50-v1 baseline.'), { status: 400 });
  const entries = Object.entries(body?.candidate?.features || {});
  if (!entries.length) throw Object.assign(new Error('Select at least one experimental feature.'), { status: 400 });
  if (entries.length > featureKeys.size) throw Object.assign(new Error('Too many candidate features.'), { status: 400 });
  for (const [key, value] of entries) {
    if (!featureKeys.has(key) || value?.enabled !== true || !Number.isFinite(Number(value.weight)) || Number(value.weight) === 0 || typeof value.justification !== 'string' || value.justification.trim().length < 8 || value.justification.length > 300)
      throw Object.assign(new Error(`Feature ${key} needs a supported name, non-zero finite draft weight, and a justification of at least eight characters.`), { status: 400 });
  }
  return { features: Object.fromEntries(entries.map(([key, value]) => [key, { enabled: true, weight: Number(value.weight), justification: value.justification.trim() }])), purpose: String(body.candidate?.purpose || 'separate experiment; not an active prediction formula') };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return send(res, 204, {});
      if (!rateLimit(req, res, req.method === 'POST' ? 20 : 120, 60_000, 'api')) return;
      if (req.method === 'GET' && url.pathname === '/api/healthz') return send(res, 200, { ok: true, version: POPULATION_VERSION, provider: liveFeedStatus().liveReady ? 'licensed-live-enabled' : 'public-live-feed', persistence: gameDayStatus().persistence });
      if (req.method === 'GET' && url.pathname === '/api/reasoning/status') {
        const verify = url.searchParams.get('verify') === 'true' || url.searchParams.get('check') === 'live';
        if (!verify) return send(res, 200, reasoningStatus());
        if (!rateLimit(req, res, 10, 60_000, 'ai-verify')) return;
        const result = await verifyReasoningConnection({ bypassCooldown: true });
        return send(res, 200, result);
      }
      if (req.method === 'GET' && url.pathname === '/api/evidence') {
        const calculationId = url.searchParams.get('calculationId') || '';
        if (!calculationId) throw Object.assign(new Error('A calculation ID is required.'), { status: 400 });
        const packet = await analysisPacket(calculationId);
        if (!packet) throw Object.assign(new Error('No durable evidence packet exists for that calculation.'), { status: 404 });
        return send(res, 200, { packet, aiReports: await aiReportsForAnalysis(calculationId) });
      }
      if (req.method === 'POST' && url.pathname === '/api/reasoning') return await runReasoning(req,res);
      if (req.method === 'GET' && url.pathname === '/api/intelligence/status') {
        return send(res, 200, intelligenceRouterStatus());
      }
      if (req.method === 'POST' && url.pathname === '/api/intelligence/analyze') {
        if (!aiAuthorized(req)) return send(res, 403, { error: 'AI access code required. Configure AI_ACCESS_TOKEN on the server and enter it in the report panel.' });
        const input = await readBody(req);
        if (typeof input.calculationId !== 'string' || !['season', 'last5', 'last3'].includes(input.window)) {
          return send(res, 400, { error: 'A valid calculation and research window are required.' });
        }
        const entry = calculations.get(input.calculationId);
        if (!entry || Date.now() - entry.savedAt > 7200000) {
          return send(res, 404, { error: 'Calculation expired. Calculate the matchup again.' });
        }
        const depth = ['auto', 'standard', 'deep', 'local'].includes(input.depth) ? input.depth : 'auto';
        const question = typeof input.question === 'string' ? input.question.slice(0, 600) : '';
        const analysis = await runStrategicAnalysis(entry.result, input.window, {
          depth,
          question,
          force: input.force === true
        });
        return send(res, 200, analysis);
      }
      if (req.method === 'GET' && url.pathname === '/api/independent-intelligence/status') {
        return send(res, 200, independentIntelligenceStatus());
      }
      if (req.method === 'POST' && url.pathname === '/api/independent-intelligence/analyze') {
        if (!aiAuthorized(req)) return send(res, 403, { error: 'AI access code required. Configure AI_ACCESS_TOKEN on the server and enter it in the report panel.' });
        const input = await readBody(req);
        if (typeof input.calculationId !== 'string' || !['season', 'last5', 'last3'].includes(input.window)) {
          return send(res, 400, { error: 'A valid calculation and research window are required.' });
        }
        const entry = calculations.get(input.calculationId);
        if (!entry || Date.now() - entry.savedAt > 7200000) {
          return send(res, 404, { error: 'Calculation expired. Calculate the matchup again.' });
        }
        const question = typeof input.question === 'string' ? input.question.slice(0, 600) : '';
        const useAi = input.useAi !== false;
        const analysis = await runIndependentMatchupIntelligence(entry.result, input.window, {
          question,
          useAi,
          force: input.force === true
        });
        return send(res, 200, analysis);
      }
      if (req.method === 'GET' && url.pathname === '/api/provider') {
        const cfbd = providerStatus();
        return send(res, 200, {
          ...cfbd,
          publicFallbackActive: !cfbd.keyConfigured,
          activeSource: cfbd.keyConfigured ? cfbd.provider : 'ESPN Public Data (free, no API key required)',
          publicCollegeFeed: {
            provider: 'ESPN Public Data',
            available: true,
            keyRequired: false,
            leagues: { basketball: 'NCAA Basketball · D-I Men', football: 'NCAA Football · College' }
          }
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday/status') return send(res, 200, { ...gameDayStatus(), publicFeed: publicFeedStatus() });
      if (req.method === 'GET' && url.pathname === '/api/sos') {
        const sport = url.searchParams.get('sport') || 'basketball';
        if (!['basketball', 'football', 'nfl', 'nba'].includes(sport)) {
          return send(res, 400, { error: 'Sport must be basketball, football, nfl, or nba.' });
        }
        const index = await getPublicPowerIndex(sport);
        if (!index) return send(res, 503, { available: false, error: 'Strength of Schedule feed is temporarily unavailable.' });
        return send(res, 200, {
          available: true,
          sport: index.sport,
          source: index.source,
          season: index.season,
          lastUpdated: index.lastUpdated,
          retrievedAt: index.retrievedAt,
          count: index.count,
          teams: index.teams
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/over-under') {
        const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
        const league = url.searchParams.get('league') || 'all';
        if (!['all', 'nba', 'college', 'europe', 'korea', 'japan'].includes(league)) {
          throw Object.assign(new Error('League must be all, nba, college, europe, korea, or japan.'), { status: 400 });
        }
        return send(res, 200, await getAllOverUnderBoard({ isoDate: date, league }));
      }
      if (req.method === 'GET' && url.pathname === '/api/live-board/counts') {
        const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
        const timeZone = url.searchParams.get('timeZone') || 'America/New_York';
        if (liveFeedStatus().liveReady) {
          return send(res, 200, { available: false, mode: 'licensed', date, timeZone, totals: { live: 0, upcoming: 0, final: 0, all: 0 }, sports: {}, liveSports: [], activeSports: [] });
        }
        return send(res, 200, await getPublicLiveCounts(date, { timeZone }));
      }
      if (req.method === 'GET' && url.pathname === '/api/live-board') {
        const sport = url.searchParams.get('sport') || 'basketball';
        const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
        const timeZone = url.searchParams.get('timeZone') || 'UTC';
        const mode = url.searchParams.get('mode') || 'date';
        if (liveFeedStatus().liveReady) return send(res, 200, await getGameDay(sport, date, timeZone));
        const board = mode === 'featured'
          ? await getPublicFeaturedScoreboard(sport, { timeZone })
          : await getPublicLiveScoreboard(sport, date);
        const persistenceMeta = await persistPublicBoardGames(board);
        return send(res, 200, {
          ...board,
          storageWarning: persistenceMeta.storageWarning,
          snapshotsCaptured: persistenceMeta.snapshotCount,
          forecastsSettled: persistenceMeta.settledCount,
          persistenceBackend: storageBackend()
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/live-board/detail') {
        const sport = url.searchParams.get('sport') || '';
        const gameId = url.searchParams.get('gameId') || '';
        const rawLine = url.searchParams.get('totalLine');
        let sportsbookLine = null;
        if (rawLine !== null && rawLine !== '') {
          const parsedLine = Number(rawLine);
          if (!Number.isFinite(parsedLine) || parsedLine <= 0 || parsedLine > 500) {
            throw Object.assign(new Error('Over/Under line must be a positive number up to 500.'), { status: 400 });
          }
          sportsbookLine = parsedLine;
        }
        if (!gameId) throw Object.assign(new Error('A game ID is required.'), { status: 400 });
        if (liveFeedStatus().liveReady) return send(res, 200, await getGameDetail(sport, gameId));
        const persisted = await loadPersistedLiveContext('ESPN Public Scoreboard', gameId);
        const detail = await getPublicLiveDetail(sport, gameId, {
          pregame: persisted.pregame,
          snapshots: persisted.history,
          sportsbookLine
        });
        return send(res, 200, {
          ...detail,
          persistedSnapshotsCount: persisted.history.length,
          persistenceBackend: storageBackend()
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday') {
        const sport = url.searchParams.get('sport') || 'basketball';
        const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
        const timeZone = url.searchParams.get('timeZone') || 'UTC';
        return send(res, 200, await getGameDay(sport, date, timeZone));
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday/detail') {
        const sport = url.searchParams.get('sport') || '';
        const gameId = url.searchParams.get('gameId') || '';
        if (!gameId) throw Object.assign(new Error('A provider game ID is required.'), { status: 400 });
        return send(res, 200, await getGameDetail(sport, gameId));
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday/history') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Historical records are unavailable because Game Day database storage is not ready.'), { status: 503 });
        const allowedLimits = ['10','50','100','500','1000'];
        const limitRaw = url.searchParams.get('limit') || '10';
        if (!allowedLimits.includes(limitRaw)) throw Object.assign(new Error('Choose a history window of 10, 50, 100, 500, or 1,000 games.'), { status: 400 });
        const sport = url.searchParams.get('sport') || null;
        if (sport && !Object.hasOwn(liveFeedStatus().leagues, sport)) throw Object.assign(new Error('Choose one of the supported Game Day sports.'), { status: 400 });
        const rows = await validationRows({ sport, limit: Number(limitRaw) });
        const report = evaluateForecasts(rows, Number(limitRaw));
        const byModelVersion = Object.fromEntries([...new Set(rows.map(r => r.modelVersion || 'unknown'))].map(ver => {
          const subset = rows.filter(r => (r.modelVersion || 'unknown') === ver);
          const ev = evaluateForecasts(subset, Number(limitRaw));
          return [ver, { sampleSize: ev.settledGames, scoreMAE: ev.meanAbsoluteScoreError, marginMAE: ev.marginMAE, totalMAE: ev.totalMAE, winnerAccuracy: ev.winnerAccuracy }];
        }));
        const byWindow = Object.fromEntries([...new Set(rows.map(r => r.window || 'season'))].map(win => {
          const subset = rows.filter(r => (r.window || 'season') === win);
          const ev = evaluateForecasts(subset, Number(limitRaw));
          return [win, { sampleSize: ev.settledGames, scoreMAE: ev.meanAbsoluteScoreError, marginMAE: ev.marginMAE, totalMAE: ev.totalMAE, winnerAccuracy: ev.winnerAccuracy }];
        }));
        return send(res, 200, { available: rows.length > 0, report: { ...report, byModelVersion, byWindow }, modelVersion: 'opposing-stat-50-50-v1', backend: storageBackend(), rows });
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday/experiments') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Formula experiment storage is not ready.'), { status: 503 });
        return send(res, 200, { experiments: await listExperiments(), backend: storageBackend(), evaluationReady: true, promotionReady: false, note: 'Experiments run in complete isolation against settled historical games and are never auto-promoted into the production matrix.' });
      }
      if (req.method === 'POST' && url.pathname === '/api/gameday/experiments/evaluate') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Formula experiment storage is not ready.'), { status: 503 });
        const input = await readBody(req);
        const exp = await getExperimentById(input.id);
        if (!exp) throw Object.assign(new Error('Saved experiment draft not found.'), { status: 404 });
        const settledRows = await validationRows({ limit: 1000 });
        const baselineReport = evaluateForecasts(settledRows, 1000);
        const featureWeights = exp.candidate?.features || {};
        const evaluation = {
          testedAt: new Date().toISOString(),
          isolatedFromProduction: true,
          promoted: false,
          baselineVersion: exp.baselineVersion,
          sampleSize: settledRows.length,
          inputs: Object.keys(featureWeights),
          weights: Object.fromEntries(Object.entries(featureWeights).map(([k, v]) => [k, v.weight])),
          baselineMetrics: settledRows.length ? {
            scoreMAE: baselineReport.meanAbsoluteScoreError,
            marginMAE: baselineReport.marginMAE,
            totalMAE: baselineReport.totalMAE,
            winnerAccuracy: baselineReport.winnerAccuracy
          } : null,
          candidateMetrics: null,
          note: settledRows.length === 0
            ? 'Insufficient settled historical games to evaluate candidate weights. Production matrix remains untouched.'
            : 'Baseline metrics recorded on settled forecasts. Point-in-time historical feature standardization is required before computing adjusted candidate score errors; production matrix remains untouched and draft is not promoted.'
        };
        const updated = await recordExperimentEvaluation(exp.id, evaluation);
        return send(res, 200, { id: exp.id, ...updated, evaluation });
      }
      if (req.method === 'GET' && url.pathname === '/api/leagues') {
        const stored = gameDayStatus().persistence.ready ? await getStoredLeagueConfigs().catch(() => []) : [];
        const leagues = stored.length ? stored : listLeagueConfigs();
        return send(res, 200, { count: leagues.length, leagues, source: stored.length ? 'database' : 'canonical-registry' });
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday/market-context') {
        const sport = url.searchParams.get('sport') || 'nba';
        const gameId = url.searchParams.get('gameId') || '';
        if (!['nba', 'basketball', 'wcb'].includes(sport)) {
          throw Object.assign(new Error('Sport must be nba, basketball, or wcb.'), { status: 400 });
        }
        if (!/^\d+$/.test(gameId)) {
          throw Object.assign(new Error('A numeric gameId is required.'), { status: 400 });
        }
        const captured = await getPublicPregameMarketAndInjuries(sport, gameId);
        let persisted = { ready: false, marketLinesSaved: 0, injuriesSaved: 0, rejectedPostTipoff: 0 };
        if (gameDayStatus().persistence.ready) {
          const m = await saveMarketLines(captured.marketLines);
          const inj = await saveInjurySnapshots(captured.injuries);
          persisted = { ready: true, marketLinesSaved: m.inserted, marketLinesSkipped: m.skipped, injuriesSaved: inj.inserted, injuriesSkipped: inj.skipped, rejectedPostTipoff: inj.rejectedPostTipoff };
          const storedLines = await marketLinesForGame(captured.provider, captured.leagueId, captured.gameId);
          const storedInjuries = await injurySnapshotsForGame(captured.provider, captured.leagueId, captured.gameId);
          return send(res, 200, { ...captured, persisted, storedCounts: { marketLines: storedLines.length, injuries: storedInjuries.length } });
        }
        return send(res, 200, { ...captured, persisted });
      }
      if (req.method === 'GET' && url.pathname === '/api/gameday/forecasts') {
        if (!gameDayStatus().persistence.ready) {
          throw Object.assign(new Error('Game Day database storage is not ready.'), { status: 503 });
        }
        const leagueIdRaw = url.searchParams.get('leagueId') || null;
        if (leagueIdRaw && !getLeagueConfigById(leagueIdRaw)) {
          throw Object.assign(new Error('Unsupported leagueId.'), { status: 400 });
        }
        const rawLimit = url.searchParams.get('limit');
        const limit = rawLimit === null ? 50 : Number(rawLimit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw Object.assign(new Error('Limit must be an integer between 1 and 500.'), { status: 400 });
        }
        const forecasts = await listLockedForecasts({ leagueId: leagueIdRaw, limit });
        return send(res, 200, { count: forecasts.length, leagueId: leagueIdRaw, backend: storageBackend(), forecasts });
      }
      if (req.method === 'POST' && url.pathname === '/api/gameday/forecast/close-addendum') {
        if (!gameDayStatus().persistence.ready) {
          throw Object.assign(new Error('Game Day database storage is not ready.'), { status: 503 });
        }
        const input = await readBody(req);
        const optNum = (val, label) => {
          if (val === null || val === undefined || val === '') return null;
          const n = Number(val);
          if (!Number.isFinite(n)) throw Object.assign(new Error(`${label} must be a finite number.`), { status: 400 });
          return n;
        };
        const optInt = (val, label) => {
          const n = optNum(val, label);
          if (n === null) return null;
          if (!Number.isInteger(n)) throw Object.assign(new Error(`${label} must be an integer.`), { status: 400 });
          return n;
        };
        const optIso = (val, label) => {
          if (val === null || val === undefined || val === '') return null;
          if (typeof val !== 'string' || !Number.isFinite(Date.parse(val))) {
            throw Object.assign(new Error(`${label} must be a valid ISO date string.`), { status: 400 });
          }
          return new Date(val).toISOString();
        };
        const finalHomeScore = optInt(input.finalHomeScore, 'finalHomeScore');
        const finalAwayScore = optInt(input.finalAwayScore, 'finalAwayScore');
        if ((finalHomeScore === null) !== (finalAwayScore === null)) {
          throw Object.assign(new Error('Provide both finalHomeScore and finalAwayScore together.'), { status: 400 });
        }
        const result = await recordForecastClosingAddendum({
          predictionId: input.predictionId,
          closingTotal: optNum(input.closingTotal, 'closingTotal'),
          closingSpread: optNum(input.closingSpread, 'closingSpread'),
          closingOverOdds: optInt(input.closingOverOdds, 'closingOverOdds'),
          closingUnderOdds: optInt(input.closingUnderOdds, 'closingUnderOdds'),
          closingSpreadHomeOdds: optInt(input.closingSpreadHomeOdds, 'closingSpreadHomeOdds'),
          closingSpreadAwayOdds: optInt(input.closingSpreadAwayOdds, 'closingSpreadAwayOdds'),
          closingMoneylineHome: optInt(input.closingMoneylineHome, 'closingMoneylineHome'),
          closingMoneylineAway: optInt(input.closingMoneylineAway, 'closingMoneylineAway'),
          closingLineSource: typeof input.closingLineSource === 'string' ? input.closingLineSource.slice(0, 120) : null,
          closingLineObservedAt: optIso(input.closingLineObservedAt, 'closingLineObservedAt'),
          finalHomeScore,
          finalAwayScore,
          finalVerifiedAt: optIso(input.finalVerifiedAt, 'finalVerifiedAt')
        });
        return send(res, 200, { ...result, originalModified: false });
      }
      if (req.method === 'POST' && url.pathname === '/api/gameday/forecast') {
        const input = await readBody(req);
        if (typeof input.gameId !== 'string' || !input.gameId || typeof input.calculationId !== 'string' || !input.calculationId) throw Object.assign(new Error('A selected game and current matchup calculation are required.'), { status: 400 });
        const result = await lockGameForecast({ gameId: input.gameId, calculationId: input.calculationId, getCalculation: id => calculations.get(id)?.result || null });
        return send(res, 201, result);
      }
      if (req.method === 'POST' && url.pathname === '/api/gameday/experiments') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Formula experiment storage is not ready.'), { status: 503 });
        const input = await readBody(req);
        const candidate = validateExperiment(input);
        const result = await createExperiment({ name: input.name, baselineVersion: input.baselineVersion, candidate, referenceSnapshot: null });
        return send(res, 201, result);
      }
      if (req.method === 'GET' && url.pathname === '/api/teams') {
        const sport = url.searchParams.get('sport');
        if (providerStatus().keyConfigured) return send(res, 200, await getCollegeTeams(sport));
        return send(res, 200, await getPublicCollegeTeams(sport));
      }
      if (req.method === 'GET' && url.pathname === '/api/team-games') {
        const sport = url.searchParams.get('sport');
        const season = url.searchParams.get('season');
        const teamId = url.searchParams.get('teamId');
        const teamName = url.searchParams.get('teamName');
        const result = providerStatus().keyConfigured
          ? await getCollegeTeamGames(sport, season, teamId, teamName)
          : await getPublicCollegeTeamGames(sport, season, teamId, teamName);
        return send(res, 200, result);
      }
      if (req.method === 'GET' && url.pathname === '/api/matchup') {
        const sport=url.searchParams.get('sport'), season=url.searchParams.get('season');
        const teamAId=url.searchParams.get('teamAId'), teamAName=url.searchParams.get('teamAName');
        const teamBId=url.searchParams.get('teamBId'), teamBName=url.searchParams.get('teamBName');
        if (!teamAId || !teamBId || teamAId === teamBId) return send(res, 400, { error: 'Select two different provider teams for a matchup.' });
        const usingCfbd = providerStatus().keyConfigured;
        const [a, b] = usingCfbd
          ? await Promise.all([getCollegeTeamGames(sport, season, teamAId, teamAName), getCollegeTeamGames(sport, season, teamBId, teamBName)])
          : await Promise.all([getPublicCollegeTeamGames(sport, season, teamAId, teamAName), getPublicCollegeTeamGames(sport, season, teamBId, teamBName)]);
        const cutoff = new Date().toISOString();
        const [tempo, behavior] = (usingCfbd && sport === 'basketball') ? await Promise.all([getBasketballTempo(season,[teamAId,teamBId]),getBasketballBehavior(a,b,cutoff)]) : [null,null];
        const result = rememberCalculation(compareTeamGames({ sport, tempo, behavior, teamA: { ...a, teamId: teamAId, teamName: teamAName }, teamB: { ...b, teamId: teamBId, teamName: teamBName }, retrievedAt: cutoff }));
        let persistence = { status: 'unavailable' };
        if (gameDayStatus().persistence.ready) {
          try { persistence = { status: 'saved', backend: storageBackend(), ...(await saveAnalysisPacket({ calculationId: result.calculationId, result })) }; }
          catch (error) { persistence = { status: 'unavailable', error: error.message }; }
        }
        return send(res, 200, { ...result, persistence });
      }
      if (req.method === 'GET' && url.pathname === '/api/game-intelligence') {
        const calculationId = url.searchParams.get('calculationId') || '';
        const rawLine = url.searchParams.get('totalLine');
        let totalLine = null;
        if (rawLine !== null && rawLine !== '') {
          totalLine = Number(rawLine);
          if (!Number.isFinite(totalLine) || totalLine <= 0 || totalLine > 500) {
            throw Object.assign(new Error('Total line must be a positive number up to 500.'), { status: 400 });
          }
        }
        const entry = calculations.get(calculationId);
        if (!entry || Date.now() - entry.savedAt > 7200000) {
          throw Object.assign(new Error('Calculation expired. Recalculate the matchup.'), { status: 404 });
        }
        const windowId = url.searchParams.get('window') || 'season';
        if (!['season', 'last5', 'last3'].includes(windowId)) {
          throw Object.assign(new Error('Window must be season, last5, or last3.'), { status: 400 });
        }
        const monteCarlo = entry.result.windows?.[windowId]?.monteCarlo;
        return send(res, 200, buildGameIntelligence(monteCarlo, { totalLine }));
      }
      if (req.method === 'POST' && url.pathname === '/api/boxscores/ingest') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Game Day database storage is not ready.'), { status: 503 });
        const input = await readBody(req);
        const leagueId = String(input.leagueId || '').toLowerCase();
        if (!getLeagueConfigById(leagueId)) throw Object.assign(new Error('Unsupported leagueId.'), { status: 400 });
        if (!input.gameId && !input.gameCode) throw Object.assign(new Error('gameId (or gameCode for Euro) is required.'), { status: 400 });
        if (input.gameDate && !validDateOnly(input.gameDate)) throw Object.assign(new Error('gameDate must be YYYY-MM-DD.'), { status: 400 });
        const rows = await fetchBoxScoreByLeague({
          leagueId,
          gameId: String(input.gameId || input.gameCode),
          gameDate: input.gameDate || null,
          seasonCode: input.seasonCode || null,
          gameCode: input.gameCode || null,
          teamNames: input.teamNames && typeof input.teamNames === 'object' ? input.teamNames : {},
          homeTeamId: input.homeTeamId || null
        });
        if (!rows.length) throw Object.assign(new Error('No completed box score rows found for that game.'), { status: 404 });
        const saved = await saveTeamBoxScores(rows);
        invalidateAnalystCache();
        return send(res, 200, { saved: saved.saved, leagueId, gameId: rows[0].gameId, rows });
      }
      if (req.method === 'GET' && url.pathname === '/api/boxscores/game') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Game Day database storage is not ready.'), { status: 503 });
        const leagueId = String(url.searchParams.get('leagueId') || '').toLowerCase();
        const gameId = String(url.searchParams.get('gameId') || '');
        if (!getLeagueConfigById(leagueId) || !gameId) throw Object.assign(new Error('Valid leagueId and gameId are required.'), { status: 400 });
        const rows = await boxScoresForGame(leagueId, gameId);
        return send(res, 200, { count: rows.length, leagueId, gameId, rows });
      }
      if (req.method === 'GET' && url.pathname === '/api/boxscores/team-stats') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Game Day database storage is not ready.'), { status: 503 });
        const leagueId = String(url.searchParams.get('leagueId') || '').toLowerCase();
        const teamId = String(url.searchParams.get('teamId') || '');
        const asOfDate = String(url.searchParams.get('asOfDate') || new Date().toISOString().slice(0, 10));
        const window = url.searchParams.get('window') || 'season';
        if (!getLeagueConfigById(leagueId) || !teamId) throw Object.assign(new Error('Valid leagueId and teamId are required.'), { status: 400 });
        if (!validDateOnly(asOfDate)) throw Object.assign(new Error('asOfDate must be YYYY-MM-DD.'), { status: 400 });
        if (!['season', 'last5', 'last3'].includes(window)) throw Object.assign(new Error('window must be season, last5, or last3.'), { status: 400 });
        const rows = await teamBoxScoresForAsOf(leagueId, teamId);
        return send(res, 200, aggregateAsOfTeamStats(rows, { asOfDate, leagueId, window }));
      }
      if (req.method === 'GET' && url.pathname === '/api/chat/status') {
        return send(res, 200, analystChatStatus());
      }
      if (req.method === 'GET' && url.pathname === '/api/chat/usage') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        return send(res, 200, await getChatUsageSummary());
      }
      if (req.method === 'GET' && url.pathname === '/api/chat/threads') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        const threads = await listChatThreads({
          limit: Number(url.searchParams.get('limit') || 30),
          gameId: url.searchParams.get('gameId') || null,
          calculationId: url.searchParams.get('calculationId') || null,
          leagueId: url.searchParams.get('leagueId') || null,
          q: url.searchParams.get('q') || null
        });
        return send(res, 200, { count: threads.length, threads });
      }
      if (req.method === 'POST' && url.pathname === '/api/chat/threads') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        const input = await readBody(req);
        const thread = await createChatThread({
          id: randomUUID(),
          title: typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'New Analysis',
          scope: input.scope || (input.calculationId ? 'matchup' : input.gameId ? 'live' : 'slate'),
          leagueId: input.leagueId ? String(input.leagueId).slice(0, 32) : null,
          gameId: input.gameId ? String(input.gameId).slice(0, 64) : null,
          calculationId: input.calculationId ? String(input.calculationId).slice(0, 64) : null,
          contextSummary: input.contextSummary && typeof input.contextSummary === 'object' ? input.contextSummary : null,
          teams: Array.isArray(input.teams) ? input.teams.slice(0, 4).map(t => String(t).slice(0, 80)) : null,
          season: input.season ? String(input.season).slice(0, 24) : null
        });
        return send(res, 201, thread);
      }
      const threadMatch = url.pathname.match(/^\/api\/chat\/threads\/([a-zA-Z0-9_-]{8,80})$/);
      if (threadMatch && req.method === 'GET') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        const thread = await getChatThread(threadMatch[1]);
        if (!thread) throw Object.assign(new Error('Chat thread not found.'), { status: 404 });
        return send(res, 200, thread);
      }
      if (threadMatch && req.method === 'PATCH') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        const existing = await getChatThread(threadMatch[1]);
        if (!existing) throw Object.assign(new Error('Chat thread not found.'), { status: 404 });
        const input = await readBody(req);
        const patch = {};
        if (typeof input.title === 'string' && input.title.trim()) patch.title = input.title.trim().slice(0, 140);
        if (typeof input.leagueId === 'string') patch.leagueId = input.leagueId.trim() ? input.leagueId.trim().slice(0, 32) : null;
        if (typeof input.gameId === 'string') patch.gameId = input.gameId.trim() ? input.gameId.trim().slice(0, 64) : null;
        if (typeof input.scope === 'string' && ['slate', 'matchup', 'live', 'general', 'overunder'].includes(input.scope)) patch.scope = input.scope;
        if (Array.isArray(input.teams)) patch.teams = input.teams.slice(0, 4).map(t => String(t).slice(0, 80));
        if (typeof input.season === 'string') patch.season = input.season.trim() ? input.season.trim().slice(0, 24) : null;
        if (input.contextSummary && typeof input.contextSummary === 'object') patch.contextSummary = input.contextSummary;
        await updateChatThreadMeta(threadMatch[1], patch);
        const updated = await getChatThread(threadMatch[1]);
        return send(res, 200, updated);
      }
      if (threadMatch && req.method === 'DELETE') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        return send(res, 200, await deleteChatThread(threadMatch[1]));
      }
      const pinMatch = url.pathname.match(/^\/api\/chat\/messages\/(\d+)\/pin$/);
      if (pinMatch && req.method === 'POST') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        return send(res, 200, await togglePinChatMessage(Number(pinMatch[1])));
      }
      if (req.method === 'POST' && url.pathname === '/api/chat/stream') {
        if (!gameDayStatus().persistence.ready) throw Object.assign(new Error('Chat storage is not ready.'), { status: 503 });
        if (!aiAuthorized(req)) return send(res, 403, { error: 'AI access code required.' });
        const input = await readBody(req);
        const message = typeof input.message === 'string' ? input.message.trim() : '';
        if (!message || message.length > 2000) throw Object.assign(new Error('Enter a message between 1 and 2,000 characters.'), { status: 400 });

        let threadId = typeof input.threadId === 'string' && input.threadId.trim() ? input.threadId.trim() : null;
        const depth = ['quick', 'standard', 'deep'].includes(String(input.depth || '').toLowerCase()) ? String(input.depth).toLowerCase() : 'standard';
        const dedupKey = `${threadId || 'new'}:${createHash('sha256').update(message).digest('hex').slice(0, 16)}`;
        if (activeChatRequests.has(dedupKey)) {
          return send(res, 409, { error: 'This exact prompt is already streaming. Wait for it to finish or press Stop.' });
        }
        activeChatRequests.set(dedupKey, Date.now());

        let streamStarted = false;
        try {
          let thread = threadId ? await getChatThread(threadId) : null;
          const activeCalcId = typeof input.calculationId === 'string' && input.calculationId.trim()
            ? input.calculationId.trim()
            : (thread?.calculationId || null);
          const latestCalcEntry = activeCalcId && calculations.has(activeCalcId)
            ? calculations.get(activeCalcId)
            : (() => {
                let newest = null;
                for (const val of calculations.values()) {
                  if (!newest || val.savedAt > newest.savedAt) newest = val;
                }
                return newest;
              })();
          const contextSummary = input.contextSummary && typeof input.contextSummary === 'object'
            ? input.contextSummary
            : (thread?.contextSummary || (latestCalcEntry?.result ? {
                teams: { A: latestCalcEntry.result.teams?.A?.name, B: latestCalcEntry.result.teams?.B?.name },
                sport: latestCalcEntry.result.sport,
                season: latestCalcEntry.result.season
              } : null));
          const reqLeagueId = typeof input.leagueId === 'string' && input.leagueId.trim() ? input.leagueId.trim().slice(0, 32) : (thread?.leagueId || null);
          const reqTeams = Array.isArray(input.teams) ? input.teams.slice(0, 4).map(t => String(t).slice(0, 80)) : (thread?.teams || null);
          const reqSeason = typeof input.season === 'string' && input.season.trim() ? input.season.trim().slice(0, 24) : (thread?.season || null);

          if (!thread) {
            threadId = randomUUID();
            const autoTitle = message.length > 52 ? `${message.slice(0, 49).trim()}…` : message;
            thread = {
              ...(await createChatThread({
                id: threadId,
                title: autoTitle,
                scope: activeCalcId ? 'matchup' : input.gameId ? 'live' : 'slate',
                leagueId: reqLeagueId,
                gameId: input.gameId || null,
                calculationId: activeCalcId,
                contextSummary,
                teams: reqTeams,
                season: reqSeason
              })),
              messages: []
            };
          } else if (thread.title === 'New Analysis' && (!thread.messages || !thread.messages.length)) {
            const autoTitle = message.length > 52 ? `${message.slice(0, 49).trim()}…` : message;
            await updateChatThreadMeta(thread.id, { title: autoTitle, calculationId: activeCalcId, leagueId: reqLeagueId, contextSummary, teams: reqTeams, season: reqSeason });
            thread.title = autoTitle;
          }

          const userMsg = await appendChatMessage({ threadId: thread.id, role: 'user', content: message });

          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
            'x-content-type-options': 'nosniff'
          });
          streamStarted = true;
          const emit = (eventName, data) => {
            if (!res.writableEnded) res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
          };
          const abortCtrl = new AbortController();
          req.on('close', () => { if (!res.writableEnded) abortCtrl.abort(); });

          emit('thread', { id: thread.id, title: thread.title, userMessageId: userMsg.id, depth });
          const reply = await streamAnalystChatTurn({
            historyMessages: thread.messages || [],
            existingMemorySummary: thread.memorySummary || '',
            userMessage: message,
            contextSummary,
            depth,
            getActiveCalculation: () => latestCalcEntry?.result || null,
            onDelta: text => emit('delta', { text }),
            onTool: info => emit('tool', info),
            onFallback: info => emit('fallback', info),
            signal: abortCtrl.signal
          });
          const savedAssistant = await appendChatMessage({
            threadId: thread.id,
            role: 'assistant',
            content: reply.content,
            toolCalls: reply.toolCalls,
            interactionId: reply.interactionId,
            model: reply.model
          });
          await recordChatUsage(thread.id, { tokens: reply.usageTokens || 0 }).catch(() => {});
          if (reply.memorySummary && reply.memorySummary !== thread.memorySummary) {
            await updateChatThreadMeta(thread.id, { memorySummary: reply.memorySummary }).catch(() => {});
          }
          emit('done', {
            message: savedAssistant,
            threadId: thread.id,
            title: thread.title,
            depth: reply.depth,
            model: reply.model,
            fallbackUsed: reply.fallbackUsed,
            fallbackFrom: reply.fallbackFrom,
            fallbackReason: reply.fallbackReason,
            usageTokens: reply.usageTokens
          });
        } catch (err) {
          if (streamStarted && !res.writableEnded) {
            res.write(`event: error\ndata: ${JSON.stringify({ error: err?.message || 'Unable to reach Gemini right now.' })}\n\n`);
          } else {
            throw err;
          }
        } finally {
          activeChatRequests.delete(dedupKey);
          if (streamStarted && !res.writableEnded) res.end();
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/calculate') {
        const input = await readBody(req);
        return send(res, 200, calculateRows(input));
      }
      if (req.method === 'GET' && url.pathname === '/api/demo') {
        const sport = url.searchParams.get('sport') === 'basketball' ? 'basketball' : 'football';
        return send(res, 200, { mode: 'synthetic-demo', warning: 'SYNTHETIC DEVELOPMENT EXAMPLE — NOT REAL MATCHUP DATA', study: populationStudy(populationFixture(sport)) });
      }
      if (req.method === 'POST' && url.pathname === '/api/population') return send(res, 200, populationStudy(await readBody(req)));
      if (req.method === 'GET' && url.pathname === '/api/population/ledger/report') return send(res, 200, populationLedger.report());
      if (req.method === 'POST' && url.pathname.startsWith('/api/population/')) {
        const data = await readBody(req);
        if (url.pathname === '/api/population/lock') return send(res, 200, populationLedger.lock(data));
        if (url.pathname === '/api/population/settle') return send(res, 200, populationLedger.settle(data));
        if (url.pathname === '/api/population/note') return send(res, 200, populationLedger.note(data.gameId, data.notes));
      }
      return send(res, 404, { error: 'API route not found.' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });
    let requested;
    try {
      requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    } catch {
      return send(res, 400, { error: 'Invalid request path.' });
    }
    if (requested.includes('\0') || requested === '/assets/aistudio' || requested.startsWith('/assets/aistudio/')) {
      return send(res, 403, { error: 'Forbidden.' });
    }
    const publicRoot = path.resolve(root, 'public');
    const full = path.resolve(publicRoot, `.${requested}`);
    if (!full.startsWith(publicRoot + path.sep)) return send(res, 403, { error: 'Forbidden.' });
    const info = await stat(full);
    if (!info.isFile()) throw Object.assign(new Error('Not found.'), { status: 404 });
    const data = await readFile(full);
    const ext = path.extname(full);
    const cacheControl = ['.html', '.js', '.css'].includes(ext) ? 'no-cache' : 'public, max-age=300';
    res.writeHead(200, { 'content-type': mime[ext] || 'application/octet-stream', 'cache-control': cacheControl, 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (error.status && error.status < 500) return send(res, error.status, { error: publicError(error) });
    if (error.status === 503) return send(res, 503, { error: publicError(error) });
    send(res, 500, { error: publicError(error) });
  }
});

async function start() {
  try {
    await ensureGameDaySchema();
    setGameDayStoreReady(true);
    console.log(`Game Day durable storage ready (backend: ${storageBackend()}).`);
  } catch (error) {
    setGameDayStoreReady(false);
    console.warn(`Game Day database unavailable (${error?.code || error?.message || 'startup-error'}); application will serve explicit storage-unavailable states.`);
  }
  server.listen(port, '0.0.0.0', () => console.log(`RAW NUMBERS listening on ${port}`));
}
start();
