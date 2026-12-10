#!/usr/bin/env node
// Point d'entrée double de `strategyarena-pine-mcp` :
// - Sans sous-commande (ou `mcp` / `--stdio`) : démarre le serveur MCP JSON-RPC 2.0 sur stdio
//   pour Claude Code, Claude Desktop, Cursor, Codex, Windsurf, OpenCode ou LM Studio.
// - Avec une sous-commande (`markets`, `check`, `judge`, `export-csv`) : s'exécute en CLI locale
//   pour terminal, scripts ou intégration continue (CI), 100 % hors-ligne.
import fs from 'node:fs';
import {
  PACKAGE_VERSION,
  ENGINE_BUILD,
  toolPineStartHere,
  toolPineListMarkets,
  toolPineCheckTraining,
  toolPineJudgeSealed,
  toolPineExportTradesCsv,
} from '../src/engine.mjs';
import { startMcpStdioServer } from '../src/mcp_stdio.mjs';

function printHelp() {
  process.stdout.write(`strategyarena-pine-mcp v${PACKAGE_VERSION} (${ENGINE_BUILD})
Local offline Pine Script v4/v5/v6 compiler, 4-probe execution-bias scanner,
15x15 parameter cliff mapper (pre-cut training only) and 80/20 sealed judge.
Zero network calls at runtime. Zero orders placed. Educational research on past data.

USAGE
  1) As an MCP stdio server (Claude Code, Cursor, Claude Desktop, Codex, OpenCode):
     sa-pine-mcp
     sa-pine-mcp mcp

  2) As a local command-line tool (terminal / CI):
     sa-pine-mcp markets [--json]
     sa-pine-mcp check <script.pine | -> [--market BTCUSDT] [--tf 4h] [--csv candles.csv] [--fee-bps 10] [--grid] [--json]
     sa-pine-mcp judge <script.pine | -> [--market BTCUSDT] [--tf 4h] [--certified] [--csv candles.csv] [--fee-bps 10] [--json]
     sa-pine-mcp export-csv <script.pine | -> [--market BTCUSDT] [--tf 4h] [--out trades.csv] [--json]

BUILT-IN OFFLINE MARKETS (Binance v4 up to Dec 2026, CC BY-NC-SA 4.0)
  BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, PAXGUSDT · Timeframes: 1d, 4h, 1h
`);
}

function parseCliFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--grid') flags.grid = true;
    else if (a === '--certified') flags.certified = true;
    else if (a === '--help' || a === '-h') flags.help = true;
    else if (a === '--version' || a === '-v') flags.version = true;
    else if ((a === '--market' || a === '-m') && argv[i + 1]) flags.market = argv[++i];
    else if ((a === '--tf' || a === '--timeframe' || a === '-t') && argv[i + 1]) flags.timeframe = argv[++i];
    else if (a === '--csv' && argv[i + 1]) flags.csv_path = argv[++i];
    else if (a === '--fee-bps' && argv[i + 1]) flags.fee_bps = Number(argv[++i]);
    else if ((a === '--out' || a === '-o') && argv[i + 1]) flags.output_path = argv[++i];
    else positional.push(a);
  }
  return { positional, flags };
}

function readTargetPineArg(target) {
  if (!target) {
    throw new Error('Missing Pine Script file path (or `-` to read from stdin). Run with `--help` for usage.');
  }
  if (target === '-') {
    return { pine: fs.readFileSync(0, 'utf8') };
  }
  return { pine_path: target };
}

function fmtSigned(v, digits = 2, suffix = '') {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}${suffix}`;
}

const rawArgv = process.argv.slice(2);
if (rawArgv.length === 0 || rawArgv[0] === 'mcp' || rawArgv[0] === '--stdio') {
  startMcpStdioServer();
} else {
  const { positional, flags } = parseCliFlags(rawArgv);
  if (flags.version) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    process.exit(0);
  }
  if (flags.help || positional[0] === 'help') {
    printHelp();
    process.exit(0);
  }

  const cmd = positional[0];
  try {
    if (cmd === 'start-here') {
      process.stdout.write(JSON.stringify(toolPineStartHere(), null, 2) + '\n');
      process.exit(0);
    }

    if (cmd === 'markets') {
      const res = toolPineListMarkets();
      if (flags.json) {
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } else {
        process.stdout.write(`Engine: ${res.engine} (WASM ${res.wasm_sha256.slice(0, 12)}…)\n`);
        for (const m of res.markets) {
          const tfs = m.slices.map((s) => `${s.timeframe}:${s.candles} bars (cut ${s.cut_utc.slice(0, 10)})`).join(' · ');
          process.stdout.write(`  - ${m.symbol.padEnd(8)} · ${tfs}\n`);
        }
        process.stdout.write(`${res.licence}\n`);
      }
      process.exit(0);
    }

    if (cmd === 'check') {
      const srcArg = readTargetPineArg(positional[1]);
      const res = toolPineCheckTraining({
        ...srcArg,
        market: flags.market,
        timeframe: flags.timeframe,
        csv_path: flags.csv_path,
        fee_bps: flags.fee_bps,
        include_grid: !!flags.grid,
      });
      if (flags.json) {
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } else if (!res.ok) {
        process.stdout.write(`[REFUSED / ACTION NEEDED] ${res.error_code || res.status}\n`);
        if (res.line) process.stdout.write(`  Line: ${res.line}\n`);
        process.stdout.write(`  Detail: ${res.hint_en || res.message || res.raw_error}\n`);
      } else {
        const eb = res.execution_bias_differential;
        const pc = res.parameter_cliff_15x15;
        process.stdout.write(`[TRAINING CHECK OK · 0 sealed bars exposed] ${res.dataset.market} ${res.dataset.timeframe} (before ${res.dataset.cut_utc.slice(0, 10)}, ${res.elapsed_ms} ms)\n`);
        process.stdout.write(`  Pre-cut training: ${res.training_baseline.closed_trades} trades · ${fmtSigned(res.training_baseline.return_pct, 2, '%')} (${res.training_baseline.fee_bps_per_side} bps/order)\n`);
        process.stdout.write(`  Execution-bias flags: ${eb.flags_count} · lookahead_on=${eb.lookahead_on.detected ? fmtSigned(eb.lookahead_on.train_inflation_pts, 1, ' pts') : 'clean'} · close_fill=${eb.process_orders_on_close.detected ? fmtSigned(eb.process_orders_on_close.train_inflation_pts, 1, ' pts') : 'clean'} · Heikin-Ashi synthetic gap=${fmtSigned(eb.heikin_ashi_distortion.train_phantom_gain_pts, 1, ' pts')}\n`);
        process.stdout.write(`  Parameter cliff (${pc.resolution}, ${pc.source_kind}, ${pc.evaluated_runs} replays): median neighbor ${fmtSigned(pc.neighbor_median_diff_pts, 1, ' pts')} · worst ±1-step ${fmtSigned(pc.immediate_worst_drop_pts, 1, ' pts')} · isolation ${pc.cliff_isolation_score_0_100}/100\n`);
      }
      process.exit(res.ok ? 0 : 2);
    }

    if (cmd === 'judge') {
      const srcArg = readTargetPineArg(positional[1]);
      const res = toolPineJudgeSealed({
        ...srcArg,
        market: flags.market,
        timeframe: flags.timeframe,
        csv_path: flags.csv_path,
        fee_bps: flags.fee_bps,
        certified: !!flags.certified,
      });
      if (flags.json) {
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } else if (!res.ok) {
        process.stdout.write(`[REFUSED] ${res.error_code || res.status}: ${res.hint_en || res.message || res.raw_error}\n`);
      } else {
        process.stdout.write(`[VERDICT: ${res.verdict.code.toUpperCase()}] ${res.dataset.market} ${res.dataset.timeframe}${res.certified ? ' (CERTIFIED)' : ''} · steps ${res.verdict.steps_passed ?? '—'}/${res.verdict.steps_measured} (${res.elapsed_ms} ms)\n`);
        process.stdout.write(`  Training (80%, before ${res.dataset.cut_utc.slice(0, 10)}): ${res.training_80pct.closed_trades} trades · ${fmtSigned(res.training_80pct.return_pct, 2, '%')} (DSR ${fmtSigned(res.training_80pct.deflated_sharpe_pct, 1, '%')})\n`);
        process.stdout.write(`  Sealed   (20%, from   ${res.dataset.cut_utc.slice(0, 10)}): ${res.sealed_20pct.closed_trades} trades · ${fmtSigned(res.sealed_20pct.return_pct, 2, '%')} vs Buy & Hold ${fmtSigned(res.sealed_20pct.buy_and_hold_pct, 2, '%')} (MaxDD ${fmtSigned(res.sealed_20pct.max_drawdown_pct, 2, '%')})\n`);
        process.stdout.write(`  Audit trades (free preview / EUR 9 full dossier): ${res.handoff_urls.audit_trades_dossier_en}\n`);
      }
      process.exit(res.ok ? 0 : 2);
    }

    if (cmd === 'export-csv') {
      const srcArg = readTargetPineArg(positional[1]);
      const res = toolPineExportTradesCsv({
        ...srcArg,
        market: flags.market,
        timeframe: flags.timeframe,
        csv_path: flags.csv_path,
        fee_bps: flags.fee_bps,
        certified: !!flags.certified,
        output_path: flags.output_path,
      });
      if (flags.json) {
        process.stdout.write(JSON.stringify(res, null, 2) + '\n');
      } else if (!res.ok) {
        process.stderr.write(`[ERROR] ${res.error_code || 'EXPORT_FAILED'}: ${res.hint_en || res.message || res.raw_error}\n`);
      } else if (res.saved_to_file) {
        process.stdout.write(`Saved ${res.total_closed_trades} trades (${res.training_closed_trades} train + ${res.sealed_closed_trades} sealed, cut date ${res.recommended_cut_date_for_dossier}) to ${res.saved_to_file}\n`);
        process.stdout.write(`${res.dossier_note}\n`);
      } else {
        process.stdout.write(res.csv_text);
      }
      process.exit(res.ok ? 0 : 2);
    }

    process.stderr.write(`Unknown subcommand "${cmd}". Run with --help for usage.\n`);
    process.exit(1);
  } catch (err) {
    process.stderr.write(`Error: ${String((err && err.message) || err)}\n`);
    process.exit(1);
  }
}
