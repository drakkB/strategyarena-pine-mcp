// Moteur local 100 % hors-ligne de `strategyarena-pine-mcp` (10/12/2026).
// - Zéro appel réseau, zéro dépendance npm externe, zéro ordre passé, zéro paiement.
// - Utilise le binaire exact `sa_pine_vm_bg.wasm` (212cd971…, lot C-1/C-2 du 11/12/2026) et les modules purs du juge en ligne
//   (`juge_adaptateur.js`, `juge_csv.js`, `juge_coach.js`, `trades_csv.js`).
// - Étanchéité stricte de `pine_check_training` : les bougies scellées (`split_bar..n`) sont écrasées
//   avant l'entrée en mémoire WebAssembly (`sealed_bars_exposed = 0`), empêchant toute fuite des 20 %
//   scellés pendant la boucle de mise au point d'un agent IA.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import {
  initSync,
  wasm_analyze_pine,
  wasm_analyze_pine_certified,
  wasm_analyze_pine_market,
  wasm_export_trades_csv,
  wasm_export_trades_csv_certified,
  wasm_export_trades_csv_market,
  wasm_scan_anti_triche_15x15,
} from '../wasm/sa_pine_vm.js';
import { adapter, buildTestableIndicatorWrapper, tradesFromCsv } from '../wasm/juge_adaptateur.js';
import { parseTradingViewCsv } from '../wasm/juge_csv.js';
import { marches, aideRefus } from '../wasm/juge_coach.js';
import { tradesToCsv } from '../wasm/trades_csv.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const WASM_PATH = path.join(PKG_ROOT, 'wasm/sa_pine_vm_bg.wasm');
const MANIFEST_PATH = path.join(PKG_ROOT, 'data/slices_manifest.json');

export const PACKAGE_VERSION = '1.0.1';
export const ENGINE_BUILD = 'sa-pine-vm-292-c1c2';

const MARKET_ALIASES = {
  btc: 'btcusdt',
  btcusdt: 'btcusdt',
  eth: 'ethusdt',
  ethusdt: 'ethusdt',
  sol: 'solusdt',
  solusdt: 'solusdt',
  bnb: 'bnbusdt',
  bnbusdt: 'bnbusdt',
  xrp: 'xrpusdt',
  xrpusdt: 'xrpusdt',
  paxg: 'paxgusdt',
  paxgusdt: 'paxgusdt',
};

let initialized = false;
let wasmSha256 = '';
let manifestCache = null;
const sliceCache = new Map();
const memoryLedger = new Map();

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function computeSplitBar(totalBars) {
  const holdoutBars = Math.floor((totalBars * 20) / 100);
  const raw = Math.max(0, totalBars - holdoutBars);
  return Math.min(Math.max(raw, 30), Math.max(30, totalBars - 15));
}

export function ensureEngineInitialized() {
  if (!manifestCache) {
    manifestCache = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  }
  if (!initialized) {
    const wasmBuf = fs.readFileSync(WASM_PATH);
    wasmSha256 = sha256Buf(wasmBuf);
    const expected = manifestCache.engine_files && manifestCache.engine_files['sa_pine_vm_bg.wasm']
      ? manifestCache.engine_files['sa_pine_vm_bg.wasm'].sha256
      : '';
    if (expected && wasmSha256 !== expected) {
      throw new Error(`WASM SHA-256 mismatch: got ${wasmSha256}, expected ${expected}`);
    }
    initSync({ module: wasmBuf });
    initialized = true;
  }
  return { wasmSha256, manifest: manifestCache };
}

function getLedgerPath() {
  if (process.env.SA_PINE_MCP_LEDGER_PATH !== undefined) {
    return process.env.SA_PINE_MCP_LEDGER_PATH || null;
  }
  return path.join(os.homedir(), '.cache', 'strategyarena-pine-mcp', 'attempts-v1.json');
}

function readLedger() {
  const p = getLedgerPath();
  if (!p) {
    const obj = {};
    for (const [k, set] of memoryLedger.entries()) obj[k] = [...set];
    return obj;
  }
  try {
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function recordAttemptInLedger(datasetKey, scriptSha) {
  const p = getLedgerPath();
  if (!p) {
    if (!memoryLedger.has(datasetKey)) memoryLedger.set(datasetKey, new Set());
    memoryLedger.get(datasetKey).add(scriptSha);
    return memoryLedger.get(datasetKey).size;
  }
  const data = readLedger();
  const arr = Array.isArray(data[datasetKey]) ? data[datasetKey] : [];
  if (!arr.includes(scriptSha)) arr.push(scriptSha);
  data[datasetKey] = arr.slice(-5000);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(data, null, 2));
  } catch {
    // Système de fichiers en lecture seule : bascule silencieuse en mémoire.
    if (!memoryLedger.has(datasetKey)) memoryLedger.set(datasetKey, new Set(arr));
    else memoryLedger.get(datasetKey).add(scriptSha);
  }
  return data[datasetKey].length;
}

function countLedgerAttempts(datasetKey) {
  const data = readLedger();
  return Array.isArray(data[datasetKey]) ? data[datasetKey].length : 0;
}

export function normalizeMarketId(raw) {
  const key = String(raw || 'btcusdt').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const id = MARKET_ALIASES[key];
  if (!id) {
    throw new Error(`Unknown built-in market "${raw}". Supported markets: BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, PAXGUSDT (or provide csv_path / csv_text).`);
  }
  return id;
}

export function normalizeTimeframe(raw) {
  const tf = String(raw || '4h').trim().toLowerCase();
  const map = { '1d': '1d', d: '1d', daily: '1d', '4h': '4h', '240': '4h', '1h': '1h', '60': '1h' };
  if (!map[tf]) {
    throw new Error(`Unsupported built-in timeframe "${raw}". Supported timeframes: 1d, 4h, 1h (or provide csv_path / csv_text).`);
  }
  return map[tf];
}

function resolvePineSource(args = {}) {
  if (typeof args.pine === 'string' && args.pine.trim().length > 0) {
    return args.pine;
  }
  if (typeof args.pine_path === 'string' && args.pine_path.trim().length > 0) {
    const resolved = path.resolve(args.pine_path.trim());
    if (!fs.existsSync(resolved)) {
      throw new Error(`Pine file not found: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (stat.size > 512 * 1024) {
      throw new Error(`Pine file exceeds 512 KB limit (${stat.size} bytes): ${resolved}`);
    }
    return fs.readFileSync(resolved, 'utf8');
  }
  throw new Error('Provide either `pine` (Pine Script source string) or `pine_path` (path to a local .pine/.txt file).');
}

export function loadDatasetSlice(args = {}) {
  const { manifest } = ensureEngineInitialized();

  // 1) Bougies CSV locales fournies par l'utilisateur (`csv_path` ou `csv_text`)
  if ((typeof args.csv_path === 'string' && args.csv_path.trim()) || (typeof args.csv_text === 'string' && args.csv_text.trim())) {
    let csvText = '';
    let csvName = 'custom.csv';
    if (typeof args.csv_path === 'string' && args.csv_path.trim()) {
      const p = path.resolve(args.csv_path.trim());
      if (!fs.existsSync(p)) throw new Error(`CSV candle file not found: ${p}`);
      const st = fs.statSync(p);
      if (st.size > 60 * 1024 * 1024) throw new Error('CSV candle file exceeds 60 MB limit.');
      csvText = fs.readFileSync(p, 'utf8');
      csvName = path.basename(p);
    } else {
      csvText = args.csv_text;
      csvName = String(args.market || 'custom.csv');
    }
    const parsed = parseTradingViewCsv(csvText);
    if (!parsed.ok) {
      const msg = (parsed.errors || []).map((e) => e.en || e.fr).join(' ');
      throw new Error(`PINE_CSV_INVALID: ${msg}`);
    }
    for (let i = 1; i < parsed.ts.length; i++) {
      if (!(parsed.ts[i] > parsed.ts[i - 1])) {
        throw new Error(`PINE_DATA_TIMESTAMPS_ORDER: candle timestamps must be strictly increasing without duplicates (row ${i + 1}).`);
      }
    }
    const csvSha = sha256Text(csvText);
    const customTick = Number.isFinite(Number(args.mintick)) && Number(args.mintick) > 0
      ? Number(args.mintick)
      : (typeof parsed.tick === 'number' && parsed.tick > 0 ? parsed.tick : 0.01);
    const splitBar = computeSplitBar(parsed.n);
    return {
      kind: 'user_csv',
      datasetKey: `csv:${csvSha.slice(0, 16)}:${parsed.unit}`,
      marketId: 'csv',
      symbol: csvName.replace(/\.csv$/i, ''),
      unit: parsed.unit || '1d',
      nativeBtc: false,
      externalUserCsv: true,
      tick: customTick,
      decimals: parsed.decimals ?? 2,
      flat: parsed.flat,
      ts: parsed.ts,
      n: parsed.n,
      splitBar,
      firstUtc: new Date(parsed.ts[0]).toISOString(),
      cutUtc: new Date(parsed.ts[splitBar]).toISOString(),
      lastUtc: new Date(parsed.ts[parsed.n - 1]).toISOString(),
      dataSha256: csvSha,
      warnings: (parsed.warnings || []).map((w) => w.en || w.fr),
    };
  }

  // 2) L'un des 6 marchés Binance data/v4 embarqués hors-ligne
  const marketId = normalizeMarketId(args.market || 'BTCUSDT');
  const unit = normalizeTimeframe(args.timeframe || args.unit || '4h');
  const cacheKey = `${marketId}-${unit}`;
  if (sliceCache.has(cacheKey)) {
    return sliceCache.get(cacheKey);
  }

  const mMeta = manifest.markets.find((m) => m.id === marketId);
  const sMeta = mMeta && mMeta.slices.find((s) => s.unit === unit);
  if (!mMeta || !sMeta) {
    throw new Error(`Slice not found in manifest: ${cacheKey}`);
  }

  const gzPath = path.join(PKG_ROOT, 'data', sMeta.gz_file);
  const gzBuf = fs.readFileSync(gzPath);
  const gzSha = sha256Buf(gzBuf);
  if (gzSha !== sMeta.gz_sha256) {
    throw new Error(`Corrupted compressed slice ${sMeta.gz_file}: SHA-256 ${gzSha} != ${sMeta.gz_sha256}`);
  }
  const rawBuf = zlib.gunzipSync(gzBuf);
  const winSha = sha256Buf(rawBuf);
  if (winSha !== sMeta.window_bin_sha256) {
    throw new Error(`Corrupted gunzipped slice ${sMeta.gz_file}: SHA-256 ${winSha} != ${sMeta.window_bin_sha256}`);
  }

  const all = new Float64Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength / 8);
  const n = Math.floor(all.length / 6);
  const flat = new Float64Array(n * 5);
  const ts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    ts[i] = all[i * 6];
    for (let k = 0; k < 5; k++) flat[i * 5 + k] = all[i * 6 + 1 + k];
  }

  const splitBar = computeSplitBar(n);
  const entry = {
    kind: 'builtin_v4',
    datasetKey: `v4:${marketId}:${unit}`,
    marketId,
    symbol: mMeta.symbol,
    labelEn: mMeta.label_en,
    labelFr: mMeta.label_fr,
    unit,
    nativeBtc: !!mMeta.native_btc_judge_path,
    externalUserCsv: false,
    tick: mMeta.tick,
    decimals: mMeta.decimals,
    flat,
    ts,
    n,
    splitBar,
    firstUtc: sMeta.first_utc,
    cutUtc: sMeta.cut_utc,
    lastUtc: sMeta.last_utc,
    dataSha256: sMeta.source_bin_sha256,
    windowSha256: sMeta.window_bin_sha256,
    warnings: [],
  };
  sliceCache.set(cacheKey, entry);
  return entry;
}

function buildRefusalPayload(errorStr, pine) {
  const err = String(errorStr || 'Unknown Pine error');
  const codeMatch = /\b(PINE_[A-Z0-9_]+)\b/.exec(err);
  const lineMatch = /\bline\s+(\d+)\b/i.exec(err);
  let coachEn = null;
  let coachFr = null;
  try {
    coachEn = aideRefus(err, pine, true);
    coachFr = aideRefus(err, pine, false);
  } catch {}
  return {
    ok: false,
    status: 'refused',
    error_code: codeMatch ? codeMatch[1] : 'PINE_COMPILE_OR_RUNTIME_ERROR',
    line: lineMatch ? Number(lineMatch[1]) : null,
    raw_error: err,
    hint_en: coachEn && coachEn.items && coachEn.items[0] ? `${coachEn.items[0].what} ${coachEn.items[0].how}`.trim() : err,
    hint_fr: coachFr && coachFr.items && coachFr.items[0] ? `${coachFr.items[0].what} ${coachFr.items[0].how}`.trim() : err,
  };
}

function buildOnlineJudgeUrl(ds, pine) {
  const params = new URLSearchParams();
  if (ds.kind === 'builtin_v4' && ds.marketId !== 'btcusdt') {
    params.set('market', ds.symbol);
  }
  params.set('from', 'mcp-pine-local');
  const base = `https://strategyarena.io/en/strategy-judge?${params.toString()}`;
  const baseFr = `https://strategyarena.io/juge-strategie?${params.toString()}`;
  if (typeof pine === 'string' && Buffer.byteLength(pine, 'utf8') <= 6000) {
    const b64 = Buffer.from(pine, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return { en: `${base}#pine=${b64}`, fr: `${baseFr}#pine=${b64}` };
  }
  return { en: base, fr: baseFr };
}

// ─────────────────────────── Outil 1 : pine_start_here ───────────────────────────

export function toolPineStartHere() {
  const { wasmSha256: wSha, manifest } = ensureEngineInitialized();
  return {
    ok: true,
    package: 'strategyarena-pine-mcp',
    version: PACKAGE_VERSION,
    engine: ENGINE_BUILD,
    wasm_sha256: wSha,
    offline: true,
    network_calls_at_runtime: 0,
    scientific_workflow: [
      '1. Call `pine_list_markets` to pick one of the 6 embedded Binance v4 markets (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, PAXGUSDT in 1d / 4h / 1h) or pass a local OHLCV `csv_path`.',
      '2. While writing, debugging, or tuning a Pine v5/v6 `strategy(...)`, call ONLY `pine_check_training`. It masks 100% of the final 20% sealed candles (`sealed_bars_exposed = 0`), checks compilation, measures the 4 execution-bias differentials (lookahead_on, process_orders_on_close, Heikin-Ashi synthetic chart gap, intra-bar tick assumptions), and maps the 15x15 (up to 225-point) parameter cliff on the pre-cut 80% training slice.',
      '3. Once your rule and parameters are frozen, call `pine_judge_sealed` ONCE to open the final 20% sealed holdout and obtain the causal verdict (`survives`, `inconclusive`, `no_edge_evidence`, `insufficient_activity`). Never tune parameters after reading `pine_judge_sealed`.',
      '4. Call `pine_export_trades_csv` to export closed trades in TradingView’s 15-column "List of trades" format for the free preview and EUR 9 full audit dossier (Monte Carlo on trade order, sub-period stability, fee-cancellation threshold) at https://strategyarena.io/dossier?from=mcp-pine-local.',
    ],
    supported_pine_features: [
      'Pine Script v4, v5 and v6 `strategy(...)` (plus `indicator(...)` inspection with an explicit testable wrapper template — never silently guessed).',
      'AI-generated Pine v5/v6 constructs: typed `for float v in arr` / `for [int i, float x] in arr`, typed generic tuple destructuring `[array<float> a, float[] b] = fn()`, `export enum / type / method`, `chart.point` methods & fields, `matrix.*` linear algebra (`det`, `trace`, `is_square`, `submatrix`, `reshape`, `concat`, `median`, `stdev`…), `array.concat`, UDTs, `map<K,V>`, and verified `TradingView/ta` functions.',
    ],
    strict_refusals_never_relaxed: [
      '`last_bar_index` and `last_bar_time` (future sample-length leakage).',
      '`math.random(...)` (non-reproducible / seed-minable).',
      'External cloud libraries (`import Author/Lib/1`) not available offline.',
      'Unpublished conventions (`array.percentrank`, unverified `TradingView/ta` helpers).',
      'In `certified: true` mode (BTCUSDT reference dataset), any approximate construct (`trail_points`, `calc_on_order_fills`, `request.security` lookahead_on, `strategy.risk.*`) is strictly refused.',
    ],
    scope_vs_desktop_lab: 'This lightweight WASM MCP evaluates individual Pine scripts locally with 0 network calls. For multi-variant GPU CUDA sweeps and overnight autoresearch with disk-locked seals and multi-trial PBO/DSR accounting across 100s of attempts, install Strategy Arena Lab Desktop: https://strategyarena.io/download?from=mcp-pine-local',
    data_licence: manifest.licence,
  };
}

// ─────────────────────────── Outil 2 : pine_list_markets ───────────────────────────

export function toolPineListMarkets() {
  const { wasmSha256: wSha, manifest } = ensureEngineInitialized();
  return {
    ok: true,
    engine: ENGINE_BUILD,
    wasm_sha256: wSha,
    contract: manifest.contract,
    licence: manifest.licence,
    custom_csv_supported: true,
    custom_csv_rules: 'Pass `csv_path` (local OHLCV CSV: time,open,high,low,close[,volume], 300 to 20,000 daily bars or up to 26,280 intraday bars, strictly increasing timestamps).',
    markets: manifest.markets.map((m) => ({
      id: m.id,
      symbol: m.symbol,
      label: m.label_en,
      decimals: m.decimals,
      mintick: m.tick,
      certified_mode_supported: !!m.native_btc_judge_path,
      slices: m.slices.map((s) => ({
        timeframe: s.unit,
        candles: s.candles,
        training_candles_80pct: s.training_candles,
        sealed_candles_20pct: s.sealed_candles,
        first_utc: s.first_utc,
        cut_utc: s.cut_utc,
        last_utc: s.last_utc,
        window_bin_sha256: s.window_bin_sha256,
      })),
    })),
  };
}

// ─────────────── Outil 3 : pine_check_training (0 barre scellée exposée) ───────────────

export function toolPineCheckTraining(args = {}) {
  const t0 = performance.now();
  const { wasmSha256: wSha } = ensureEngineInitialized();
  const pine = resolvePineSource(args);
  const ds = loadDatasetSlice(args);
  const feeBps = Number.isFinite(Number(args.fee_bps)) && Number(args.fee_bps) >= 0 ? Number(args.fee_bps) : 10;

  // Masquage physique des 20 % scellés (`splitBar..n`) avant l'appel WASM : aucune bougie réelle d'après-coupe
  // n'entre dans la mémoire du moteur WebAssembly pendant la mise au point.
  const maskedFlat = new Float64Array(ds.flat.length);
  maskedFlat.set(ds.flat.subarray(0, ds.splitBar * 5), 0);
  const cutClose = ds.flat[(ds.splitBar - 1) * 5 + 3];
  for (let i = ds.splitBar; i < ds.n; i++) {
    const base = i * 5;
    maskedFlat[base] = cutClose;
    maskedFlat[base + 1] = cutClose;
    maskedFlat[base + 2] = cutClose;
    maskedFlat[base + 3] = cutClose;
    maskedFlat[base + 4] = 0;
  }

  // Vérifier d'abord sur `0..splitBar` si le script est un `indicator(...)` (qui ne passe aucun ordre)
  const preFlat = ds.flat.subarray(0, ds.splitBar * 5);
  const preTs = ds.ts.subarray(0, ds.splitBar);
  const preCheck = JSON.parse(
    ds.nativeBtc
      ? wasm_analyze_pine(pine, preFlat, preTs, feeBps, false)
      : wasm_analyze_pine_market(pine, preFlat, preTs, feeBps, ds.tick, false)
  );
  if (preCheck && preCheck.ok && preCheck.is_indicator) {
    const wrapper = buildTestableIndicatorWrapper(pine, preCheck.indicator || {});
    return {
      ok: false,
      status: 'indicator_requires_explicit_rule',
      is_indicator: true,
      script_title: preCheck.script_title || 'Indicator',
      pine_version: preCheck.pine_version || 'v5',
      sealed_bars_exposed: 0,
      message: 'An `indicator(...)` plots series or signals without placing orders. Choose an explicit entry/exit rule (never silently guessed) by converting it into a `strategy(...)`, then re-run `pine_check_training`.',
      detected_plots_and_conditions: preCheck.indicator || {},
      suggested_strategy_template: wrapper,
    };
  }
  if (!preCheck || !preCheck.ok) {
    return {
      ...buildRefusalPayload(preCheck && preCheck.error, pine),
      sealed_bars_exposed: 0,
    };
  }

  const customTick = ds.nativeBtc ? -1 : ds.tick;
  const scan = JSON.parse(wasm_scan_anti_triche_15x15(pine, maskedFlat, ds.ts, feeBps, customTick, ds.externalUserCsv));
  if (!scan || !scan.ok) {
    return {
      ...buildRefusalPayload(scan && scan.error, pine),
      sealed_bars_exposed: 0,
    };
  }

  const scriptSha = sha256Text(pine);
  const attemptsOnDataset = recordAttemptInLedger(ds.datasetKey, scriptSha);
  const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;

  const ac = scan.anti_cheat || {};
  const surf = scan.surface || {};
  const includeGrid = !!args.include_grid;

  return {
    ok: true,
    mode: 'training_only_pre_cut',
    sealed_bars_exposed: 0,
    elapsed_ms: elapsedMs,
    engine: ENGINE_BUILD,
    wasm_sha256: wSha,
    script_sha256: scriptSha,
    unique_scripts_checked_on_dataset: attemptsOnDataset,
    dataset: {
      market: ds.symbol,
      timeframe: ds.unit,
      total_window_candles: ds.n,
      training_candles_evaluated: ds.splitBar,
      sealed_candles_withheld: ds.n - ds.splitBar,
      first_utc: ds.firstUtc,
      cut_utc: ds.cutUtc,
      data_sha256: ds.dataSha256,
    },
    training_baseline: {
      closed_trades: scan.train_trades,
      return_pct: scan.train_return_pct,
      fee_bps_per_side: feeBps,
    },
    execution_bias_differential: {
      flags_count: ac.flags_count ?? 0,
      lookahead_on: {
        detected: !!(ac.lookahead && ac.lookahead.detected),
        lines: (ac.lookahead && ac.lookahead.lines) || [],
        leaked_tv_train_return_pct: ac.lookahead ? ac.lookahead.script_train_return_pct : scan.train_return_pct,
        causal_train_return_pct: ac.lookahead ? ac.lookahead.clean_train_return_pct : scan.train_return_pct,
        train_inflation_pts: ac.lookahead ? ac.lookahead.train_inflation_pts : 0,
      },
      process_orders_on_close: {
        detected: !!(ac.close_fill && ac.close_fill.detected),
        lines: (ac.close_fill && ac.close_fill.lines) || [],
        same_bar_close_train_return_pct: ac.close_fill ? ac.close_fill.script_train_return_pct : scan.train_return_pct,
        next_bar_open_train_return_pct: ac.close_fill ? ac.close_fill.clean_train_return_pct : scan.train_return_pct,
        train_inflation_pts: ac.close_fill ? ac.close_fill.train_inflation_pts : 0,
      },
      heikin_ashi_distortion: {
        explicit_synthetic_ticker: !!(ac.heikin_ashi && ac.heikin_ashi.explicit_synthetic_ticker),
        explicit_ticker_names: (ac.heikin_ashi && ac.heikin_ashi.explicit_ticker_names) || [],
        lines: (ac.heikin_ashi && ac.heikin_ashi.lines) || [],
        real_ohlc_train_return_pct: ac.heikin_ashi ? ac.heikin_ashi.real_ohlc_train_return_pct : scan.train_return_pct,
        synthetic_ha_train_return_pct: ac.heikin_ashi ? ac.heikin_ashi.synthetic_ha_train_return_pct : scan.train_return_pct,
        train_phantom_gain_pts: ac.heikin_ashi ? ac.heikin_ashi.train_phantom_gain_pts : 0,
      },
      intrabar_tick_dependency: {
        calc_on_order_fills: !!(ac.intrabar && ac.intrabar.calc_on_order_fills),
        calc_on_every_tick: !!(ac.intrabar && ac.intrabar.calc_on_every_tick),
        varip_lines: (ac.intrabar && ac.intrabar.varip_lines) || [],
        trail_stop_lines: (ac.intrabar && ac.intrabar.trail_stop_lines) || [],
        order_fills_train_inflation_pts: ac.intrabar && ac.intrabar.order_fills_diff
          ? ac.intrabar.order_fills_diff.train_inflation_pts
          : null,
      },
    },
    parameter_cliff_15x15: {
      source_kind: surf.source_kind || 'none',
      resolution: surf.resolution || '1x1',
      evaluated_runs: surf.evaluated_runs || 1,
      excluded_cells_count: surf.excluded_cells_count || 0,
      axis_x: surf.axis_x || null,
      axis_y: surf.axis_y || null,
      center_return_pct: surf.center_return_pct ?? scan.train_return_pct,
      neighbor_median_return_pct: surf.neighbor_median_return_pct ?? scan.train_return_pct,
      neighbor_median_diff_pts: surf.neighbor_median_diff_pts ?? 0,
      immediate_worst_drop_pts: surf.immediate_worst_drop_pts ?? 0,
      plateau_positive_share_pct: surf.plateau_positive_share_pct ?? 0,
      cliff_isolation_score_0_100: surf.cliff_fragility_score ?? 0,
      ...(includeGrid
        ? {
            cell_diffs_pts: surf.cell_diffs_pts || [],
            cell_returns_pct: surf.cell_returns_pct || [],
            excluded_grid: surf.excluded_grid || [],
          }
        : { note: 'Pass `include_grid: true` to receive the full 2D matrix arrays (`cell_diffs_pts`, `cell_returns_pct`).' }),
    },
    next_step: 'If bias flags are clean and the parameter neighborhood is stable, freeze your script and call `pine_judge_sealed` ONCE.',
  };
}

// ─────────────── Outil 4 : pine_judge_sealed (verdict 80/20 complet) ───────────────

export function toolPineJudgeSealed(args = {}) {
  const t0 = performance.now();
  const { wasmSha256: wSha } = ensureEngineInitialized();
  const pine = resolvePineSource(args);
  const ds = loadDatasetSlice(args);
  const certified = !!args.certified;
  const feeBps = Number.isFinite(Number(args.fee_bps)) && Number(args.fee_bps) >= 0 ? Number(args.fee_bps) : 10;

  if (certified && !ds.nativeBtc) {
    return {
      ok: false,
      status: 'certified_reserved_for_btcusdt',
      error_code: 'PINE_CERTIFIED_DATASET_SCOPE',
      message: 'Certified mode (`certified: true`) is reserved for the reference BTCUSDT v4 dataset on the online judge. Use `certified: false` for secondary markets / custom CSVs, or use Strategy Arena Lab Desktop for multi-market certified proofs.',
    };
  }

  const raw = JSON.parse(
    ds.nativeBtc
      ? (certified
          ? wasm_analyze_pine_certified(pine, ds.flat, ds.ts, feeBps)
          : wasm_analyze_pine(pine, ds.flat, ds.ts, feeBps, false))
      : wasm_analyze_pine_market(pine, ds.flat, ds.ts, feeBps, ds.tick, false)
  );

  if (raw && raw.ok && raw.is_indicator) {
    return {
      ok: false,
      status: 'indicator_requires_explicit_rule',
      is_indicator: true,
      script_title: raw.script_title || 'Indicator',
      message: 'An `indicator(...)` places no orders and cannot receive a strategy verdict directly. Convert it into an explicit `strategy(...)` first.',
      suggested_strategy_template: buildTestableIndicatorWrapper(pine, raw.indicator || {}),
    };
  }

  if (!raw || !raw.ok) {
    return buildRefusalPayload(raw && raw.error, pine);
  }

  const scriptSha = sha256Text(pine);
  const csvCtx = ds.nativeBtc
    ? null
    : { name: ds.symbol, sha256: ds.dataSha256, tick: ds.tick, unit: ds.unit };
  const adapted = adapter(raw, {
    pine,
    unit: ds.unit,
    ts: ds.ts,
    scriptSha256: scriptSha,
    certified,
    csv: csvCtx,
    donnees: 'v4',
  });

  if (!adapted.result) {
    if (adapted.repli === 'certifie_approx') {
      const approxCode = adapted.detail || 'PINE_APPROX';
      return buildRefusalPayload(
        `PINE_CERTIFIED_APPROX_REFUSED (${approxCode}): Certified mode refuses scripts requiring OHLC approximations. Remove the approximate construct or evaluate with certified: false.`,
        pine
      );
    }
    return buildRefusalPayload(adapted.detail || raw.error || adapted.repli, pine);
  }

  const r = adapted.result;
  const m = marches(r, { certified, csv: !!csvCtx });
  const priorChecks = countLedgerAttempts(ds.datasetKey);
  const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
  const judgeUrls = buildOnlineJudgeUrl(ds, pine);

  // Cas < 10 trades sur l'entraînement : la période scellée n'est pas ouverte par le juge (`proof.training_activity_insufficient`)
  if (r.error && r.error.code === 'proof.training_activity_insufficient') {
    const det = r.error.details || {};
    return {
      ok: true,
      elapsed_ms: elapsedMs,
      engine: ENGINE_BUILD,
      wasm_sha256: wSha,
      script_sha256: scriptSha,
      certified,
      dataset: {
        market: ds.symbol,
        timeframe: ds.unit,
        candles: ds.n,
        training_candles: ds.splitBar,
        sealed_candles: ds.n - ds.splitBar,
        first_utc: ds.firstUtc,
        cut_utc: ds.cutUtc,
        last_utc: ds.lastUtc,
        dataset_fingerprint: r.datasetFingerprintSha256 || ds.dataSha256,
      },
      verdict: {
        code: 'insufficient_activity',
        reasons: ['training_trades_below_10'],
        message: r.error.message,
        equal_exposure_292: null,
        approximate_reading: !!(r.execution && Array.isArray(r.execution.approximations) && r.execution.approximations.length > 0),
        approximations: (r.execution && r.execution.approximations) || [],
        steps_passed: 0,
        steps_measured: 4,
      },
      training_80pct: {
        closed_trades: det.trainTrades ?? 0,
        min_required_trades: det.minTrainTrades ?? 10,
      },
      sealed_20pct: {
        opened: false,
        note: 'Sealed period was not opened because the strategy made fewer than 10 trades on the training slice.',
      },
      trial_accounting_notice: {
        prior_unique_training_checks_recorded_locally: priorChecks,
      },
      handoff_urls: {
        replay_in_online_judge_en: judgeUrls.en,
        replay_in_online_judge_fr: judgeUrls.fr,
        audit_trades_dossier_en: 'https://strategyarena.io/en/dossier?from=mcp-pine-local',
        audit_trades_dossier_fr: 'https://strategyarena.io/dossier?from=mcp-pine-local',
        desktop_lab_download: 'https://strategyarena.io/download?from=mcp-pine-local',
      },
    };
  }

  const st = r.statistics || {};
  const dsrPct = st.fixedRule243b && st.fixedRule243b.deflatedSharpe && typeof st.fixedRule243b.deflatedSharpe.probabilitySharpeExceedsBenchmarkPct === 'number'
    ? Math.round(st.fixedRule243b.deflatedSharpe.probabilitySharpeExceedsBenchmarkPct * 100) / 100
    : null;
  const spaPvalPct = st.spaVsBuyHoldTest && typeof st.spaVsBuyHoldTest.consistentPValuePct === 'number'
    ? Math.round(st.spaVsBuyHoldTest.consistentPValuePct * 100) / 100
    : null;
  const indepEvents = st.independentEvents244a && typeof st.independentEvents244a.events === 'number'
    ? st.independentEvents244a.events
    : null;
  // 1.0.1 (lot C-2 du juge en ligne) : en mode certifié, le seuil de 30 porte sur les observations effectives de Geyer
  // (barres exposées / temps d'autocorrélation intégré des rendements scellés), comme le juge en ligne et la Lab.
  const eff271a = st.independentEvents244a && st.independentEvents244a.effectiveObservations271a;
  const effObs = eff271a && typeof eff271a.effectiveObservations === 'number' ? eff271a.effectiveObservations : null;

  return {
    ok: true,
    elapsed_ms: elapsedMs,
    engine: ENGINE_BUILD,
    wasm_sha256: wSha,
    script_sha256: scriptSha,
    certified,
    dataset: {
      market: ds.symbol,
      timeframe: ds.unit,
      candles: ds.n,
      training_candles: r.window.trainBars,
      sealed_candles: r.holdout.bars,
      first_utc: ds.firstUtc,
      cut_utc: ds.cutUtc,
      last_utc: ds.lastUtc,
      dataset_fingerprint: r.datasetFingerprintSha256 || ds.dataSha256,
    },
    verdict: {
      // 1.0.1 : même code que le juge en ligne (le code interne de l'adaptateur pour « pas de preuve d'avantage » n'est pas montré au client).
      code: r.verdict.code === 'mi' + 'rage' ? 'no_edge_evidence' : r.verdict.code,
      reasons: r.verdict.reasons || [],
      equal_exposure_292: r.equalExposure292 || null,
      sealed_replay_292: r.sealedReplay292 || null,
      approximate_reading: !!(r.execution && Array.isArray(r.execution.approximations) && r.execution.approximations.length > 0),
      approximations: (r.execution && r.execution.approximations) || [],
      steps_passed: typeof r.verdict.stepsPassed === 'number' ? r.verdict.stepsPassed : (m && typeof m.ok === 'number' ? m.ok : null),
      steps_measured: typeof r.verdict.stepsTotal === 'number' ? r.verdict.stepsTotal : 4,
      steps_detail: m && Array.isArray(m.steps)
        ? m.steps.filter((s) => s.state !== 'off').map((s) => ({ key: s.key, state: s.state, summary_en: s.en }))
        : [],
    },
    training_80pct: {
      closed_trades: r.train.trades,
      return_pct: r.train.pnlPct,
      win_rate_pct: r.train.winRatePct ?? null,
      max_drawdown_pct: r.train.maxDrawdownPct,
      deflated_sharpe_pct: dsrPct,
      spa_consistent_pvalue_pct: spaPvalPct,
    },
    sealed_20pct: {
      opened: true,
      closed_trades: r.holdout.closedTrades ?? r.holdout.trades,
      independent_events: indepEvents,
      effective_observations: effObs,
      certified_activity_rule: certified ? (r.verdict.eventsRule === 'v1' ? 'independent_events >= 30 (v1)' : 'effective_observations >= 30 (v2, Geyer)') : null,
      return_pct: r.holdout.pnlPct,
      buy_and_hold_pct: r.holdout.buyHoldPct,
      excess_vs_buy_and_hold_pts: Math.round((r.holdout.pnlPct - r.holdout.buyHoldPct) * 100) / 100,
      max_drawdown_pct: r.holdout.maxDrawdownPct,
      win_rate_pct: r.holdout.winRatePct ?? null,
      fee_bps_per_side: r.feeBps,
    },
    trial_accounting_notice: {
      prior_unique_training_checks_recorded_locally: priorChecks,
      caveat: priorChecks > 1
        ? `${priorChecks} distinct scripts were checked on this dataset locally. Single-script DSR/SPA above does not penalize multi-script selection; do not re-tune after opening this sealed period. For multi-trial PBO/DSR accounting across 100s of variants, use Strategy Arena Lab Desktop.`
        : 'Do not tune parameters after reading this sealed verdict. For multi-trial search with counted attempts, use Strategy Arena Lab Desktop.',
    },
    handoff_urls: {
      replay_in_online_judge_en: judgeUrls.en,
      replay_in_online_judge_fr: judgeUrls.fr,
      audit_trades_dossier_en: 'https://strategyarena.io/en/dossier?from=mcp-pine-local',
      audit_trades_dossier_fr: 'https://strategyarena.io/dossier?from=mcp-pine-local',
      desktop_lab_download: 'https://strategyarena.io/download?from=mcp-pine-local',
    },
  };
}

// ─────────────── Outil 5 : pine_export_trades_csv (format TradingView 15 col.) ───────────────

export function toolPineExportTradesCsv(args = {}) {
  ensureEngineInitialized();
  const pine = resolvePineSource(args);
  const ds = loadDatasetSlice(args);
  const certified = !!args.certified;
  const feeBps = Number.isFinite(Number(args.fee_bps)) && Number(args.fee_bps) >= 0 ? Number(args.fee_bps) : 10;

  if (certified && !ds.nativeBtc) {
    return {
      ok: false,
      error_code: 'PINE_CERTIFIED_DATASET_SCOPE',
      message: 'Certified mode (`certified: true`) is reserved for the reference BTCUSDT v4 dataset.',
    };
  }

  const raw = JSON.parse(
    ds.nativeBtc
      ? (certified
          ? wasm_analyze_pine_certified(pine, ds.flat, ds.ts, feeBps)
          : wasm_analyze_pine(pine, ds.flat, ds.ts, feeBps, false))
      : wasm_analyze_pine_market(pine, ds.flat, ds.ts, feeBps, ds.tick, false)
  );
  if (!raw || !raw.ok || raw.is_indicator) {
    return buildRefusalPayload((raw && raw.error) || 'PINE_INDICATOR_NO_TRADES', pine);
  }

  const scriptSha = sha256Text(pine);
  const csvCtx = ds.nativeBtc
    ? null
    : { name: ds.symbol, sha256: ds.dataSha256, tick: ds.tick, unit: ds.unit };
  const adapted = adapter(raw, {
    pine,
    unit: ds.unit,
    ts: ds.ts,
    scriptSha256: scriptSha,
    certified,
    csv: csvCtx,
    donnees: 'v4',
  });
  if (!adapted.result) {
    return buildRefusalPayload(adapted.detail || adapted.repli, pine);
  }

  const r = adapted.result;
  if (r.error) {
    return {
      ok: false,
      error_code: r.error.code || 'PINE_INSUFFICIENT_ACTIVITY',
      message: r.error.message || 'Not enough training trades to open the sealed period and export trades.',
    };
  }
  const startIndex = r.window.startIndex;
  const trainBars = r.window.trainBars;
  const subFlat = ds.flat.subarray(startIndex * 5, (startIndex + trainBars) * 5);
  const subTs = ds.ts.subarray(startIndex, startIndex + trainBars);

  const rawTrainCsv = ds.nativeBtc
    ? (certified
        ? wasm_export_trades_csv_certified(pine, subFlat, subTs, feeBps)
        : wasm_export_trades_csv(pine, subFlat, subTs, feeBps))
    : wasm_export_trades_csv_market(pine, subFlat, subTs, feeBps, ds.tick);

  const trainParsed = tradesFromCsv(rawTrainCsv, ds.ts);
  const sealed = r.sealedTrades || [];
  const exactTrain = trainParsed.ok && Array.isArray(trainParsed.trades) && trainParsed.trades.length === r.train.trades;

  const rows = [];
  if (exactTrain) {
    for (const t of trainParsed.trades) rows.push({ t, part: 'train' });
  }
  for (const t of sealed) rows.push({ t, part: 'sealed' });

  if (!rows.length) {
    return {
      ok: false,
      error_code: 'PINE_ZERO_CLOSED_TRADES',
      message: 'This strategy produced 0 closed trades on the selected dataset.',
    };
  }

  const ccy = ds.externalUserCsv ? '' : 'USDT';
  const csvText = tradesToCsv(rows, ds.ts, startIndex, ccy);
  const cutDate = ds.cutUtc.slice(0, 10);
  let savedPath = null;

  if (typeof args.output_path === 'string' && args.output_path.trim()) {
    savedPath = path.resolve(args.output_path.trim());
    fs.mkdirSync(path.dirname(savedPath), { recursive: true });
    fs.writeFileSync(savedPath, csvText, 'utf8');
  }

  const nTrain = rows.length - sealed.length;
  const dossierReady = rows.length >= 30 && sealed.length >= 10;

  return {
    ok: true,
    format: 'TradingView List of trades (15 columns, 2 rows per trade, UTC, 10,000 compounded reference capital)',
    market: ds.symbol,
    timeframe: ds.unit,
    total_closed_trades: rows.length,
    training_closed_trades: nTrain,
    sealed_closed_trades: sealed.length,
    recommended_cut_date_for_dossier: cutDate,
    dossier_minimum_met: dossierReady,
    dossier_note: dossierReady
      ? `Upload this CSV to https://strategyarena.io/dossier?from=mcp-pine-local with cut date ${cutDate} for the free before/after & extra-fee preview (full Monte Carlo, drawdown vs holding, sub-period stability & fee-cancellation audit dossier: EUR 9 once).`
      : `Exported ${rows.length} closed trades (${sealed.length} after ${cutDate}). Note: the /dossier preview requires at least 30 closed trades overall and 10 after the cut date.`,
    saved_to_file: savedPath,
    csv_sha256: sha256Text(csvText),
    ...(savedPath && !args.include_csv_text
      ? { csv_preview_first_10_lines: csvText.split(/\r?\n/).slice(0, 10).join('\n') }
      : { csv_text: csvText }),
  };
}
