// Serveur MCP (Model Context Protocol) JSON-RPC 2.0 sur stdio — zéro dépendance externe.
// Compatible avec le cadrage officiel MCP (JSON délimité par saut de ligne `\n`, spécifications
// 2024-11-05 et 2025-03-26) ainsi qu'avec le cadrage `Content-Length` des hôtes hérités de LSP.
import {
  PACKAGE_VERSION,
  ENGINE_BUILD,
  toolPineStartHere,
  toolPineListMarkets,
  toolPineCheckTraining,
  toolPineJudgeSealed,
  toolPineExportTradesCsv,
} from './engine.mjs';

const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

const COMMON_DATASET_PROPS = {
  pine: {
    type: 'string',
    description: 'Full Pine Script (v4, v5 or v6) source code. Provide either `pine` or `pine_path`.',
  },
  pine_path: {
    type: 'string',
    description: 'Path to a local `.pine` or `.txt` file containing the Pine Script source.',
  },
  market: {
    type: 'string',
    description: 'Built-in Binance v4 market: BTCUSDT (default), ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, or PAXGUSDT.',
  },
  timeframe: {
    type: 'string',
    enum: ['1d', '4h', '1h'],
    description: 'Built-in candle timeframe: 1d (full history), 4h (last 20,000 bars, about 9.1 years on BTCUSDT; fewer on younger markets; default), or 1h (last 26,280 bars / 3 years).',
  },
  csv_path: {
    type: 'string',
    description: 'Optional path to a custom local OHLCV candle CSV file (300..20,000 bars, strictly increasing timestamps). Overrides `market` and `timeframe`.',
  },
  fee_bps: {
    type: 'number',
    description: 'Fallback fee in basis points per order when the script header declares no commission (default: 10 bps = 0.10%).',
  },
};

export const MCP_TOOLS = [
  {
    name: 'pine_start_here',
    description: 'Read the offline Pine Script v5/v6 verification protocol, supported AI constructs, strict refusals (last_bar_index, math.random), and the anti-overfitting workflow (iterate on `pine_check_training`, open `pine_judge_sealed` only once).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: 'Pine MCP Protocol & Start Here',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pine_list_markets',
    description: 'List the 6 embedded offline Binance v4 markets (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, PAXGUSDT) across 1d, 4h and 1h with candle counts, 80/20 cut dates, SHA-256 fingerprints, and custom CSV rules.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      title: 'List Offline Candle Datasets',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pine_check_training',
    description: 'SAFE ITERATIVE DEVELOPMENT TOOL (0 sealed bars exposed): compile a Pine v4/v5/v6 strategy locally, quantify 4 execution-bias differentials (lookahead_on future leak, process_orders_on_close, Heikin-Ashi synthetic chart gap, intra-bar tick flags), and map the 15x15 (up to 225-point) parameter cliff strictly on the pre-cut 80% training slice. Always use this tool while writing, fixing or tuning a script.',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_DATASET_PROPS,
        include_grid: {
          type: 'boolean',
          description: 'Set true to include the full 2D matrix arrays (`cell_diffs_pts`, `cell_returns_pct`) in addition to the cliff summary metrics.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Compile & Scan Pine on Pre-Cut Training Only (15x15 + Anti-Bias)',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pine_judge_sealed',
    description: 'FINAL 80/20 SEALED EVALUATION: run the full Strategy Arena causal judge (`sa-pine-vm` wave 292) including the final 20% sealed holdout, Buy & Hold comparison, Deflated Sharpe, Hansen SPA test, and equal-exposure reading. Call ONCE after freezing your script with `pine_check_training`; never re-tune parameters after reading the sealed result.',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_DATASET_PROPS,
        certified: {
          type: 'boolean',
          description: 'Strict certified mode (BTCUSDT v4 reference dataset only): refuses any OHLC approximation and requires >= 30 effective independent observations on the sealed period (exposed bars divided by the Geyer autocorrelation time of the sealed returns).',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Judge Pine Strategy on Sealed 20% Holdout',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'pine_export_trades_csv',
    description: 'Export closed trades (training + sealed) in TradingView’s exact 15-column "List of trades" CSV layout (UTC dates, net P&L after fees on 10,000 compounded reference capital), ready to inspect locally or upload to https://strategyarena.io/dossier for the free preview and EUR 9 full audit dossier.',
    inputSchema: {
      type: 'object',
      properties: {
        ...COMMON_DATASET_PROPS,
        certified: {
          type: 'boolean',
          description: 'Use certified execution path (BTCUSDT v4 only).',
        },
        output_path: {
          type: 'string',
          description: 'Optional local file path where the 15-column CSV should be written.',
        },
        include_csv_text: {
          type: 'boolean',
          description: 'When `output_path` is provided, set true to also include the full `csv_text` in the JSON response.',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: 'Export Closed Trades in TradingView 15-Column CSV Format',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

const WORKFLOW_MD = `# Strategy Arena Local Pine MCP (${PACKAGE_VERSION} · ${ENGINE_BUILD})

1. **Zero network calls**: all Pine Script compilation and candle replays run locally in WebAssembly (\`sa-pine-vm\`).
2. **Protect the 20% sealed period**: while coding, fixing compile errors, removing \`lookahead_on\` / \`process_orders_on_close\` / Heikin-Ashi distortions, or checking parameter stability (15x15 cliff), call **only** \`pine_check_training\`. It physically overwrites post-cut candles before entering WASM (\`sealed_bars_exposed = 0\`).
3. **One sealed verdict**: once frozen, call \`pine_judge_sealed\` once. Do not tune parameters on the sealed result.
4. **Deeper trade-level audit**: export trades via \`pine_export_trades_csv\` for the free preview on https://strategyarena.io/dossier?from=mcp-pine-local (full Monte Carlo, sub-period & fee-cancellation dossier: EUR 9 once). For multi-variant GPU sweeps with counted attempts, install Strategy Arena Lab Desktop (https://strategyarena.io/download?from=mcp-pine-local).
`;

export function dispatchToolCall(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  switch (name) {
    case 'pine_start_here':
      return toolPineStartHere();
    case 'pine_list_markets':
      return toolPineListMarkets();
    case 'pine_check_training':
      return toolPineCheckTraining(args);
    case 'pine_judge_sealed':
      return toolPineJudgeSealed(args);
    case 'pine_export_trades_csv':
      return toolPineExportTradesCsv(args);
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { jsonRpcCode: -32602 });
  }
}

export function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    return {
      jsonrpc: '2.0',
      id: msg && msg.id !== undefined ? msg.id : null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }

  // Notifications JSON-RPC (pas d'id) : aucune réponse sur le flux
  if (msg.id === undefined) {
    return null;
  }

  const { id, method, params } = msg;

  try {
    if (method === 'initialize') {
      const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05';
      const negotiated = SUPPORTED_PROTOCOLS.has(requested) ? requested : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: {
            tools: {},
            resources: {},
            prompts: {},
          },
          serverInfo: {
            name: 'strategyarena-pine-mcp',
            version: PACKAGE_VERSION,
          },
          instructions: 'Local offline Pine Script v4/v5/v6 compiler, 4-probe execution-bias scanner, 15x15 parameter cliff mapper and 80/20 causal judge (Strategy Arena sa-pine-vm). Always iterate with `pine_check_training` (0 sealed bars exposed) while writing or tuning a script, then call `pine_judge_sealed` ONCE when frozen.',
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'tools/call') {
      const toolName = params && params.name;
      const toolArgs = (params && params.arguments) || {};
      if (!toolName || typeof toolName !== 'string') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing tool `name` in tools/call' },
        };
      }
      try {
        const out = dispatchToolCall(toolName, toolArgs);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
            isError: false,
          },
        };
      } catch (toolErr) {
        if (toolErr && toolErr.jsonRpcCode) throw toolErr;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error: String((toolErr && toolErr.message) || toolErr),
                }, null, 2),
              },
            ],
            isError: true,
          },
        };
      }
    }

    if (method === 'resources/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'pine://protocol/workflow.md',
              name: 'Pine Script Local Verification Workflow',
              description: 'Anti-overfitting workflow and offline data notice for strategyarena-pine-mcp.',
              mimeType: 'text/markdown',
            },
          ],
        },
      };
    }

    if (method === 'resources/read') {
      const uri = params && params.uri;
      if (uri === 'pine://protocol/workflow.md') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'text/markdown', text: WORKFLOW_MD }],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource URI: ${uri}` },
      };
    }

    if (method === 'prompts/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          prompts: [
            {
              name: 'build_and_audit_pine_v6',
              description: 'Write or audit a Pine Script v6 strategy without execution bias or sealed-period leakage.',
              arguments: [
                { name: 'idea', description: 'Trading rule idea or Pine Script snippet to test', required: true },
                { name: 'market', description: 'Market symbol (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, PAXGUSDT)', required: false },
              ],
            },
          ],
        },
      };
    }

    if (method === 'prompts/get') {
      const name = params && params.name;
      if (name !== 'build_and_audit_pine_v6') {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${name}` } };
      }
      const a = (params && params.arguments) || {};
      const mkt = a.market || 'BTCUSDT';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          description: 'Causal Pine v6 workflow with training-only 15x15 cliff check before a single sealed evaluation',
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Write or audit a Pine Script v6 strategy for: ${a.idea || 'a trend rule'} on ${mkt} 4h.\n1. Use realistic fees (0.10% per order) and standard OHLC execution (no unlagged lookahead_on, no process_orders_on_close=true).\n2. Test compilation, execution biases and the 15x15 parameter neighborhood ONLY with \`pine_check_training\` until clean.\n3. Freeze the parameters and call \`pine_judge_sealed\` ONCE. Report the exact result as returned, including if it fails or is inconclusive.`,
              },
            },
          ],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: (err && err.jsonRpcCode) || -32603,
        message: String((err && err.message) || err),
      },
    };
  }
}

export function startMcpStdioServer() {
  // Protéger stdout : toute trace console éventuelle est redirigée vers stderr.
  const writeStdout = process.stdout.write.bind(process.stdout);
  console.log = (...args) => console.error(...args);
  console.warn = (...args) => console.error(...args);

  let buf = Buffer.alloc(0);
  let framingMode = null; // 'line' | 'content-length'

  function sendResponse(resp) {
    if (!resp) return;
    const json = JSON.stringify(resp);
    if (framingMode === 'content-length') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      writeStdout(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      writeStdout(json + '\n');
    }
  }

  function processBuffer() {
    while (buf.length > 0) {
      // Ignorer les retours chariot / espaces de tête hors trame Content-Length
      if (!framingMode) {
        const preview = buf.subarray(0, Math.min(buf.length, 32)).toString('utf8').trimStart();
        if (!preview) return;
        framingMode = /^Content-Length:/i.test(preview) ? 'content-length' : 'line';
      }

      if (framingMode === 'content-length') {
        const sepIdx = buf.indexOf('\r\n\r\n');
        const altIdx = sepIdx < 0 ? buf.indexOf('\n\n') : -1;
        const headerEnd = sepIdx >= 0 ? sepIdx : altIdx;
        const sepLen = sepIdx >= 0 ? 4 : 2;
        if (headerEnd < 0) return;

        const headerStr = buf.subarray(0, headerEnd).toString('utf8');
        const m = /Content-Length:\s*(\d+)/i.exec(headerStr);
        if (!m) {
          buf = Buffer.alloc(0);
          sendResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Missing Content-Length header' } });
          return;
        }
        const bodyLen = Number(m[1]);
        if (buf.length < headerEnd + sepLen + bodyLen) return;

        const bodyStr = buf.subarray(headerEnd + sepLen, headerEnd + sepLen + bodyLen).toString('utf8');
        buf = buf.subarray(headerEnd + sepLen + bodyLen);
        try {
          const parsed = JSON.parse(bodyStr);
          if (Array.isArray(parsed)) {
            const batchOut = parsed.map(handleJsonRpcMessage).filter(Boolean);
            if (batchOut.length) sendResponse(batchOut);
          } else {
            sendResponse(handleJsonRpcMessage(parsed));
          }
        } catch {
          sendResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
      } else {
        const nlIdx = buf.indexOf(0x0a); // '\n'
        if (nlIdx < 0) return;
        const line = buf.subarray(0, nlIdx).toString('utf8').trim();
        buf = buf.subarray(nlIdx + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          if (Array.isArray(parsed)) {
            const batchOut = parsed.map(handleJsonRpcMessage).filter(Boolean);
            if (batchOut.length) sendResponse(batchOut);
          } else {
            sendResponse(handleJsonRpcMessage(parsed));
          }
        } catch {
          sendResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
      }
    }
  }

  process.stdin.on('data', (chunk) => {
    buf = buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([buf, chunk]);
    processBuffer();
  });

  process.stdin.on('end', () => {
    process.exit(0);
  });
}
