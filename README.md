# `strategyarena-pine-mcp` (v1.0.1)

[![drakkB/strategyarena-pine-mcp MCP server](https://glama.ai/mcp/servers/drakkB/strategyarena-pine-mcp/badges/score.svg)](https://glama.ai/mcp/servers/drakkB/strategyarena-pine-mcp)

Local, 100% offline **Model Context Protocol (MCP) stdio server & CLI** for **Pine Script (v4, v5 & v6)** compilation, 4-probe differential execution-bias scanning, 15×15 parameter cliff mapping on pre-cut training candles, and 80/20 causal sealed evaluation.

- **Engine**: Strategy Arena `sa-pine-vm` WebAssembly (`292-c1c2`, SHA-256 `212cd971…`), identical to the [Strategy Arena online judge](https://strategyarena.io/en/strategy-judge).
- **Zero external npm dependencies** (`dependencies: {}`, Node.js 18+).
- **Zero network calls at runtime**: your Pine Script code, CSV candles and results never leave your machine. No tool places broker orders, opens TradingView, publishes code or initiates a payment.
- **6 embedded Binance spot markets (`data/v4` up to Dec 2026)**: `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` (`PAXG` is a Paxos gold-backed token, distinct from spot gold `XAU/USD`) across `1d`, `4h` (last 20,000 bars, about 9.1 years on BTCUSDT; all available bars on younger markets) and `1h` (last 26,280 bars / 3 years), plus custom local OHLCV `.csv` files.

---

## Try it on Glama

This server is listed on Glama: https://glama.ai/mcp/servers/drakkB/strategyarena-pine-mcp. There you can:

- browse the server's tools and check its quality score;
- test the server online with [MCP Inspector](https://glama.ai/mcp/inspector) before installing it.

---

## 1. Connect your AI client (MCP stdio)

### Claude Code
```bash
claude mcp add strategyarena-pine -- npx -y https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz
```

### Cursor (`~/.cursor/mcp.json`) or Claude Desktop (`claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "strategyarena-pine": {
      "command": "npx",
      "args": [
        "-y",
        "https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz"
      ]
    }
  }
}
```

### Codex (`~/.codex/config.toml`)
```toml
[mcp_servers.strategyarena_pine]
command = "npx"
args = ["-y", "https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz"]
startup_timeout_sec = 20.0
tool_timeout_sec = 60.0
```

### OpenCode (`~/.config/opencode/opencode.json`)
```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "strategyarena-pine": {
      "type": "local",
      "command": [
        "npx",
        "-y",
        "https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz"
      ],
      "enabled": true
    }
  }
}
```

---

## 2. Anti-Overfitting Protocol (5 MCP Tools)

1. **`pine_start_here`** — protocol overview, supported Pine v5/v6 & AI constructs (`for float v in arr`, `chart.point`, `matrix.*`, UDTs, `export method`), and strict refusals (`last_bar_index`, `last_bar_time`, `math.random`).
2. **`pine_list_markets`** — inspect the 18 embedded `data/v4` slices, their 80/20 cut dates and SHA-256 fingerprints.
3. **`pine_check_training`** — **safe iterative tool (`sealed_bars_exposed = 0`)**: masks 100% of post-cut candles before entering WebAssembly memory, checks compilation, quantifies 4 execution-bias differentials (`lookahead_on`, `process_orders_on_close`, Heikin-Ashi synthetic chart gap, intra-bar tick flags), and evaluates up to **225 parameter combinations (`15×15`)** strictly on the pre-cut 80% training slice (even when no `input.*` is declared, by detecting `ta.*` numeric periods in the AST).
4. **`pine_judge_sealed`** — **open once when frozen**: replays the continuous wave-292 account across the sealed final 20% against Buy & Hold (Deflated Sharpe, Hansen SPA, equal-exposure check). Never re-tune parameters after calling `pine_judge_sealed`.
5. **`pine_export_trades_csv`** — writes closed trades in TradingView’s exact 15-column `"List of trades"` layout for the free preview and EUR 9 full audit dossier (Monte Carlo on trade order, drawdown vs holding, sub-period stability, fee-cancellation level) at [strategyarena.io/dossier](https://strategyarena.io/en/dossier?from=mcp-pine-local).

> **When to switch to Strategy Arena Lab Desktop ([/download](https://strategyarena.io/en/download?from=mcp-pine-local))**: whenever an AI runs multi-variant searches (GPU CUDA parameter sweeps or overnight autoresearch loops), where the sealed period must be locked on disk across the entire session and every evaluated variant counted in PBO and Deflated Sharpe.

---

## 3. Direct CLI Usage (Terminal / CI)

```bash
# List embedded markets & cut dates
npx -y https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz markets

# Pre-cut training check: compile + 4 anti-bias probes + 15x15 cliff (0 sealed bars read)
npx -y https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz check my_rule.pine --market ETHUSDT --tf 4h

# Final 80/20 sealed evaluation
npx -y https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz judge my_rule.pine --market BTCUSDT --tf 1d

# Export 15-column TradingView "List of trades" CSV
npx -y https://strategyarena.io/static/mcp/pine-vm/strategyarena-pine-mcp-1.0.1.tgz export-csv my_rule.pine --market BTCUSDT --tf 4h --out trades.csv
```

---

## Licences & Disclaimer

- Connector, MCP stdio server and CLI (`bin/`, `src/`): **MIT** (`LICENSE`).
- Bundled market slices (`data/*.bin.gz`): Binance public klines (`data-api.binance.vision`), **CC BY-NC-SA 4.0** (`NOTICE-DATA.txt`).
- Educational research and historical backtesting tool only — not investment or financial advice.
