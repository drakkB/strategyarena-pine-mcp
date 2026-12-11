// Lot juge-pine-vm (28/11/2026) : adaptateur du nouveau moteur Pine (sa-pine-vm, paquet WebAssembly de Gemini Carbon,
// audits/2026-11-28-carbon-pine-vm) vers la sortie de l'ancien moteur (sa_judge_wasm v271r) que lisent juge_page.js,
// juge_coach.js, juge_visuel.js, juge_refute.js et juge_export.js. Module pur (aucun accès au navigateur) : le worker
// l'importe, les contrôles du lot aussi (node). Le verdict, les chiffres et les trades viennent tous du nouveau moteur ;
// rien n'est recalculé ici, seules les raisons sont relues avec les règles écrites de l'ancien moteur (verdict.rules).
// Tout ce qui n'est pas un verdict lu (refus, indicateur, erreur, sortie inattendue) renvoie { repli } : la page passe
// alors le même script à l'ancien moteur, qui répond comme avant le lot.
// Lot B-csv-convertir : ajoute l'empreinte des bougies CSV utilisateur et le gabarit explicite strategy(...) pour un indicateur collé.
// Lot C-certifie (rebasé le 29/11/2026) : mode certifié (ctx.certified) : tout code d'approximation PINE_APPROX_* /
// PINE_SECURITY_LOOKAHEAD_ON / PINE_LEVELS_NEXT_CLOSE -> repli v271r, et règle des 30 événements indépendants. Mode libre inchangé.
// Lot juge-v71-durcissement (08/12/2026) : mode libre : lectures approchées (verdict.approximations du wasm v7.1) -> jamais
// « résiste », raison approximate_reading_v71, liste FR/EN dans execution.approximations (encadré de la page, ni carte ni badge).
// Lot juge-292-en-ligne (09/12/2026) : wasm de la vague 292 (période scellée lue sur le compte d'un seul tenant) ; le mot
// « meilleure à exposition égale » du wasm passe tel quel dans result.equalExposure292 (la page l'affiche seulement quand il
// est donné) ; en certifié, la règle des 30 événements indépendants vaut aussi pour lui ; result.sealedReplay292 dit comment
// le compte scellé a été lu (reçu, jamais lu par le verdict).

// Empreintes des bougies BTCUSDT du juge (mêmes fichiers data/v<N>, mêmes fenêtres que juge_worker.js), telles que
// l'ancien moteur les calcule et que le serveur des cartes les reconnaît (backend/juge_cartes.py, DATASETS).
// Lot juge-donnees-v4 (08/12/2026) : v4 = jeu des nouveaux jugements (défaut) ; v3 = jeu des verdicts publiés avant le lot,
// choisi par ctx.donnees === 'v3' (rejeu, &donnees=v3). Les deux tables restent : un verdict v3 rejoué garde son empreinte.
// Lot calibrage C-1/C-2 (10/12/2026) : DATASET_FP_V4W1 conserve les empreintes des fenêtres 6 570 (4h) et 8 760 (1h) de data/v4
// pour le rejeu à l'identique (`ctx.donnees === 'v4w1'`) ; DATASET_FP_V4W2 porte les nouvelles fenêtres pluriannuelles par défaut.
const DATASET_FP_V3 = {
  '1d': '3be459bb7df833d5236aee93b3fcaf19f3b6134b1d0cf5c0c05ca7d427734984',
  '4h': '8a0dd05e5cfd7aa0da263941f6e24d8b70c92a580ad60924c715a943637aed24',
  '1h': '5811224b3fcdf8a537ae90ab122a797dbd93f949dd99447588ad4f9d81f6d1f5',
};
const DATASET_FP_V4W1 = {
  '1d': '9180752587f05552c806c69c0cc4a0446069164a37ba061c9b76eaca4cc2b731',
  '4h': '636ca673f841fbbbfcd39122a2872faf1a31bb1582baa4e30073622db46ff1f4',
  '1h': '1951a5fcd53475637bc6de6da9bf75a7aae9e7535c75cc10adabe30552ae7ab9',
};
export const DATASET_FP_V4W2_13140 = {
  '1d': '9180752587f05552c806c69c0cc4a0446069164a37ba061c9b76eaca4cc2b731',
  '4h': '3f00e503b2c9f8a6462ad36f69c95f99ae9cb96612fbbaa4b5258265c390670c',
  '1h': 'dedbb4615525f5f6ca68a1ad8bc2e9a5c1f356a1f8febec5f54444bf7273c4eb',
};
export const DATASET_FP_V4W2_20000 = {
  '1d': '9180752587f05552c806c69c0cc4a0446069164a37ba061c9b76eaca4cc2b731',
  '4h': '3a5f45faf1c8e67f92ed60a7e36feff326c8f0fef5ef63e5550092623f533df0',
  '1h': 'dedbb4615525f5f6ca68a1ad8bc2e9a5c1f356a1f8febec5f54444bf7273c4eb',
};
const DATASET_FP_V4W2 = DATASET_FP_V4W2_20000;
const CODE = { survives: 'survives', inconclusive: 'inconclusive', no_edge_evidence: 'mirage', mirage: 'mirage', insufficient_activity: 'insufficient_activity' };
const MIN_TRADES = 10;
const MIN_INDEPENDENT_EVENTS = 30;
export const EFFECTIVE_OBSERVATIONS_RULE_271A = "effective observations = bars in position on the test period / integrated autocorrelation time of the rule's returns on those bars (Geyer initial positive sequence, at most 2 000 lags); fewer than 30 never read survives";
// Lot C : tout code d'approximation émis par sa-pine-vm (wasm_analyze_pine_certified) interdit un verdict certifié direct et
// déclenche le repli vers v271r. PINE_DEFAULT_QTY_COMPOUNDED (100 % du capital quand aucune taille n'est déclarée) est la
// convention commune aux deux moteurs en certifié (PINE_DEFAULT_QTY_ONE_CONTRACT dans #fill-note).
const CERTIFIED_APPROX_RE = /^(PINE_(?:APPROX_[A-Z0-9_]+|SECURITY_LOOKAHEAD_ON|LEVELS_NEXT_CLOSE))\b/;
const num = (v) => typeof v === 'number' && isFinite(v);

// Lot juge-v71-durcissement (08/12/2026) : lectures approchées du mode libre. Le wasm v7.1 relève dans verdict.approximations
// les codes qui rendent la lecture différente de TradingView (autre marché, unité inférieure, ticker.new / ticker.modify,
// timeframe.from_seconds, données externes lues na, filtre de séance ignoré, fonction strategy.* non reproduite…). Un tel
// verdict ne peut pas être « résiste » (le wasm le rétrograde déjà ; l'adaptateur le refait), la raison approximate_reading_v71
// le dit et execution.approximations porte les phrases FR/EN que la page affiche, sans carte publique ni badge.
const APPROX_TEXT = {
  PINE_APPROX_SECURITY_LOWER_TF: ['request.security_lower_tf or a lower timeframe: the judge does not have finer candles and reads one value per bar, where TradingView reads several.', 'request.security_lower_tf ou une unité plus fine : le juge n’a pas de bougies plus fines et lit une seule valeur par bougie, là où TradingView en lit plusieurs.'],
  PINE_APPROX_SECURITY_SYMBOL: ['request.security on another market: the judge only has the candles being judged and read them instead.', 'request.security sur un autre marché : le juge n’a que les bougies jugées et les a lues à la place.'],
  PINE_APPROX_SECURITY_GAPS_ON: ['barmerge.gaps_on: the judge carries the last higher-timeframe value forward, where TradingView returns na between two bars.', 'barmerge.gaps_on : le juge reporte la dernière valeur de l’unité supérieure, là où TradingView rend na entre deux bougies.'],
  PINE_APPROX_TICKER_NEW: ['ticker.new: the judge does not switch market, session or adjustment; it reads the candles being judged.', 'ticker.new : le juge ne change ni de marché, ni de séance, ni d’ajustement ; il lit les bougies jugées.'],
  PINE_APPROX_TICKER_MODIFY: ['ticker.modify (session, adjustment): not reproduced; the judge reads the candles as they are.', 'ticker.modify (séance, ajustement) : non reproduit ; le juge lit les bougies telles quelles.'],
  PINE_APPROX_TIMEFRAME_FROM_SECONDS: ['timeframe.from_seconds: TradingView’s conversion to the closest valid timeframe is not reproduced exactly.', 'timeframe.from_seconds : la conversion de TradingView vers l’unité valide la plus proche n’est pas reproduite à l’identique.'],
  PINE_APPROX_FINANCIAL_NA: ['request.financial, request.quandl or request.seed: external data the judge does not have, read as na (TradingView may have it).', 'request.financial, request.quandl ou request.seed : donnée externe absente du juge, lue comme na (TradingView peut l’avoir).'],
  PINE_APPROX_FUNDAMENTALS_NA: ['earnings, dividends or splits are not in your candle file: read as na, while TradingView may have them for this market.', 'résultats, dividendes ou divisions d’actions ne sont pas dans votre fichier de bougies : lus comme na, alors que TradingView peut les avoir pour ce marché.'],
  PINE_APPROX_CALC_ON_ORDER_FILLS: ['calc_on_order_fills=true: TradingView runs the script again after each fill inside the bar; the judge runs it once per bar.', 'calc_on_order_fills=true : TradingView relance le script après chaque exécution dans la bougie ; le juge le lance une fois par bougie.'],
  PINE_APPROX_TIMENOW: ['timenow (the current time) is replaced by the time of the last candle.', 'timenow (l’heure actuelle) est remplacé par l’heure de la dernière bougie.'],
  PINE_APPROX_UNKNOWN_MEMBER: ['a built-in variable (syminfo, timeframe, barstate or strategy) is not reproduced and is read as na.', 'une variable intégrée (syminfo, timeframe, barstate ou strategy) n’est pas reproduite et est lue comme na.'],
  PINE_APPROX_TIME_SESSION: ['the session filter in time() is ignored: the judge keeps every candle.', 'le filtre de séance de time() est ignoré : le juge garde toutes les bougies.'],
  PINE_APPROX_STOP_LIMIT_ENTRY: ['a stop-limit entry (stop= and limit=) is read as a plain stop order.', 'une entrée stop-limite (stop= et limit=) est lue comme un simple ordre stop.'],
  PINE_APPROX_OCA_IGNORED: ['an OCA group (oca_name, oca_type) is not reproduced.', 'un groupe OCA (oca_name, oca_type) n’est pas reproduit.'],
  PINE_APPROX_CURRENCY_CONVERSION: ['a currency conversion is assumed at 1 for 1.', 'une conversion de devise est supposée à 1 pour 1.'],
  PINE_APPROX_STRATEGY_CALL: ['a strategy.* function is not reproduced and is read as na.', 'une fonction strategy.* n’est pas reproduite et est lue comme na.'],
  PINE_APPROX_STRATEGY_RISK: ['a strategy.risk.* rule (stopping the strategy) is not applied.', 'une règle strategy.risk.* (arrêt de la stratégie) n’est pas appliquée.'],
  PINE_APPROX_TVTA_CHANGE_PERCENT_NEGATIVE: ['TradingView/ta changePercent on a negative starting value: the library’s convention for that case is not published.', 'changePercent de TradingView/ta sur une valeur de départ négative : la convention de la bibliothèque n’est pas publiée.'],
};
function approxItem(w) {
  const s = String(w || '');
  const code = (/^(PINE_[A-Z0-9_]+)/.exec(s) || [])[1] || 'PINE_APPROX';
  const line = (/at line (\d+)/.exec(s) || [])[1];
  const t = APPROX_TEXT[code] || ['part of the script is read differently from TradingView (' + code + ').', 'une partie du script est lue autrement que par TradingView (' + code + ').'];
  return { code, line: line ? Number(line) : undefined, message: (line ? 'Line ' + line + ': ' : '') + t[0], messageFr: (line ? 'Ligne ' + line + ' : ' : '') + t[1] };
}

// Lot juge-astra-js (29/11/2026) : code hors chaînes et hors commentaires //. Le contenu de chaque chaîne "…" ou '…' est vidé (les
// guillemets restent), chaque commentaire est retiré jusqu'à la fin de sa ligne. Même lecture des chaînes que
// matchBalancedCall ci-dessous (échappement \, une chaîne s'arrête à la fin de la ligne). Un titre comme
// strategy("Alpha )") ou strategy("security(") ne compte plus comme du code ; un « // » dans une chaîne n'est plus un
// commentaire. Utilisé par declaration() et par juge_worker_vm.js (request.security sur bougies CSV).
export function codeHorsChaines(pine) {
  const src = String(pine || '');
  let out = '', inStr = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === inStr || ch === '\n') { inStr = ''; out += ch; }
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; out += ch; continue; }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl < 0) break;
      i = nl - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

// Arguments de la déclaration strategy(...), commentaires retirés (un commission_value commenté ne compte pas).
// Lot juge-astra-js (29/11/2026) : lue sur codeHorsChaines : avant, une parenthèse dans le titre (strategy("Alpha )", …)) fermait la
// lecture de l'en-tête et process_orders_on_close / commission_value passaient inaperçus (reçu : exécution et frais faux).
function declaration(pine) {
  const src = codeHorsChaines(pine);
  const at = src.search(/^\s*strategy\s*\(/m);
  if (at < 0) return '';
  let depth = 0, i = src.indexOf('(', at), out = '';
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) break; }
    out += c;
  }
  return out.slice(1);
}

// Extrait les arguments d'un appel (ex. indicator(...), plotshape(...)) en respectant chaînes et commentaires //.
function matchBalancedCall(src, startIdx) {
  const openIdx = src.indexOf('(', startIdx);
  if (openIdx < 0) return null;
  let depth = 0, inStr = '', i = openIdx;
  const topCommas = [];
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === inStr || ch === '\n') inStr = '';
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i + 2);
      if (nl < 0) { i = src.length; break; }
      i = nl;
      continue;
    }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') {
      depth--;
      if (depth === 0 && ch === ')') break;
    } else if (ch === ',' && depth === 1) {
      topCommas.push(i);
    }
  }
  if (depth !== 0) return null;
  const closeIdx = i;
  const firstEnd = topCommas.length ? topCommas[0] : closeIdx;
  return {
    openIdx,
    closeIdx,
    fullArgs: src.slice(openIdx + 1, closeIdx),
    firstArg: src.slice(openIdx + 1, firstEnd).trim(),
  };
}

// Construit un gabarit strategy(...) explicite et rejouable par sa-pine-vm à partir d'un script indicator(...)/study(...).
export function buildTestableIndicatorWrapper(pine, insp) {
  const rawSrc = String(pine || '').trim();
  const safeTitle = String((insp && insp.title) || 'Indicator').replace(/"/g, "'").trim() || 'Indicator';
  const stratDecl = `strategy("${safeTitle} [Testable Strategy]", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=100, commission_type=strategy.commission.percent, commission_value=0.10)`;

  // 1) Remplacer la déclaration indicator(...) ou study(...), même sur plusieurs lignes
  let bodySrc = rawSrc;
  const declRe = /^[ \t]*(?:indicator|study)[ \t]*\(/gm;
  const dm = declRe.exec(rawSrc);
  if (dm) {
    const bal = matchBalancedCall(rawSrc, dm.index);
    if (bal) {
      bodySrc = rawSrc.slice(0, dm.index) + stratDecl + rawSrc.slice(bal.closeIdx + 1);
    }
  } else if (!/^[ \t]*strategy[ \t]*\(/m.test(bodySrc)) {
    bodySrc = '//@version=5\n' + stratDecl + '\n' + bodySrc;
  }

  // 2) Déterminer des conditions d'entrée et de sortie explicites et lisibles
  const signals = (insp && Array.isArray(insp.signals)) ? insp.signals : [];
  const isIdent = (s) => typeof s === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
  const longIdent = signals.find((s) => s.polarity_hint === 'long' && isIdent(s.identifier));
  const shortIdent = signals.find((s) => s.polarity_hint === 'short' && isIdent(s.identifier) && (!longIdent || s.identifier !== longIdent.identifier));

  let orderLines = null;
  if (longIdent && shortIdent) {
    orderLines = [
      `if ${longIdent.identifier}`,
      '    strategy.entry("Long", strategy.long)',
      `if ${shortIdent.identifier}`,
      '    strategy.close("Long")',
    ];
  }

  // Extraire les expressions en ligne des appels plotshape / plotchar / alertcondition si ce ne sont pas de simples identifiants.
  // Lot pine-vm-v7-99pct (08/12/2026) : extrait aussi series=/condition= nommés en 2e/3e position et sécurise « x ? low : na » en booléen.
  function extractPlotSeriesExpr(fullArgs, firstArg) {
    const parts = [];
    let cur = '', depth = 0, inStr = '';
    for (let i = 0; i < fullArgs.length; i++) {
      const ch = fullArgs[i];
      if (inStr) {
        cur += ch;
        if (ch === '\\' && i + 1 < fullArgs.length) { cur += fullArgs[++i]; continue; }
        if (ch === inStr || ch === '\n') inStr = '';
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = ch; cur += ch; continue; }
      if (ch === '(' || ch === '[') { depth++; cur += ch; continue; }
      if (ch === ')' || ch === ']') { depth = Math.max(0, depth - 1); cur += ch; continue; }
      if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    let picked = '';
    for (const p of parts) {
      const nm = /^(?:series|condition)\s*=\s*([\s\S]+)$/.exec(p);
      if (nm) { picked = nm[1].trim(); break; }
    }
    if (!picked) {
      const firstPos = parts.find((p) => !/^[A-Za-z_]\w*\s*=/.test(p));
      picked = (firstPos || firstArg || '').replace(/^\s*(?:series|condition)\s*=\s*/, '').trim();
    }
    if (!picked || /^[A-Za-z_]\w*\s*=/.test(picked)) return '';
    if (/\?[\s\S]*:\s*na\b/.test(picked)) return `not na(${picked})`;
    return picked;
  }
  if (!orderLines) {
    const callRe = /^[ \t]*(?:plotshape|plotchar|alertcondition)[ \t]*\(/gm;
    const inlineLongs = [], inlineShorts = [], inlineAny = [];
    let cm;
    while ((cm = callRe.exec(rawSrc)) !== null) {
      const bal = matchBalancedCall(rawSrc, cm.index);
      if (!bal || !bal.fullArgs) continue;
      const expr = extractPlotSeriesExpr(bal.fullArgs, bal.firstArg);
      if (!expr) continue;
      const hay = (bal.fullArgs + ' ' + expr).toLowerCase();
      if (/\b(buy|long|bull|up|achat|hauss|triangleup|belowbar|crossover)\b/.test(hay)) inlineLongs.push(expr);
      else if (/\b(sell|short|bear|down|exit|vente|baiss|triangledown|abovebar|crossunder)\b/.test(hay)) inlineShorts.push(expr);
      else inlineAny.push(expr);
    }
    const lExpr = inlineLongs[0] || inlineAny[0] || (longIdent ? longIdent.identifier : null);
    const sExpr = inlineShorts[0] || inlineAny[1] || (shortIdent ? shortIdent.identifier : null);
    if (lExpr) {
      orderLines = [
        `saLongCond = ${lExpr}`,
        `saExitCond = ${sExpr || `not (${lExpr})`}`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    }
  }

  // Sinon, inspecter les constructions classiques d'indicateurs (SuperTrend, Bollinger/Keltner, MACD, RSI/MFI, ou courbes plot)
  const cleanSrc = rawSrc.replace(/\/\/[^\n]*/g, '');
  if (!orderLines) {
    const stMatch = /\[\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\]\s*=\s*ta\.supertrend\s*\(/.exec(cleanSrc);
    const bbMatch = /\[\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\]\s*=\s*ta\.(?:bb|kc)\s*\(/.exec(cleanSrc);
    const macdMatch = /\[\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*,\s*[A-Za-z_]\w*\s*\]\s*=\s*ta\.macd\s*\(/.exec(cleanSrc);
    const rsiMatch = /^\s*([A-Za-z_]\w*)\s*=\s*ta\.(?:rsi|mfi)\s*\(/m.exec(cleanSrc);
    const plotIdents = signals.filter((s) => s.kind === 'plot' && isIdent(s.identifier)).map((s) => s.identifier);
    // Revue B : noms usuels des scripts intégrés de TradingView, qui calculent RSI, MACD et Bollinger sans ta.rsi, ta.macd
    // ni ta.bb. Courbes tracées lues dans le texte (plot(x, ...)), y compris p1 = plot(upper, ...).
    const srcPlots = [...cleanSrc.matchAll(/\bplot\s*\(\s*([A-Za-z_]\w*)\s*[,)]/g)].map((x) => x[1]).filter((x) => !/^(na|close|open|high|low)$/.test(x));
    const pickPlot = (re) => srcPlots.find((x) => re.test(x));
    const bandHi = pickPlot(/^(upper|up_?band|top)/i), bandLo = pickPlot(/^(lower|lo_?band|bottom)/i);
    const macdLine = pickPlot(/^macd/i), sigLine = pickPlot(/^(signal|sig)/i);
    const levels = [...cleanSrc.matchAll(/\bhline\s*\(\s*(-?\d+(?:\.\d+)?)\s*[,)]/g)].map((x) => parseFloat(x[1]));
    const oscLo = levels.length >= 2 ? Math.min(...levels) : NaN, oscHi = levels.length >= 2 ? Math.max(...levels) : NaN;
    const oscLine = srcPlots[0];

    if (stMatch && stMatch[2] !== '_') {
      orderLines = [
        `saLongCond = ${stMatch[2]} < 0`,
        `saExitCond = ${stMatch[2]} > 0`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (bbMatch && bbMatch[2] !== '_' && bbMatch[3] !== '_') {
      orderLines = [
        `saLongCond = close < ${bbMatch[3]}`,
        `saExitCond = close > ${bbMatch[2]}`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (macdMatch && macdMatch[1] !== '_' && macdMatch[2] !== '_') {
      orderLines = [
        `saLongCond = ta.crossover(${macdMatch[1]}, ${macdMatch[2]})`,
        `saExitCond = ta.crossunder(${macdMatch[1]}, ${macdMatch[2]})`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (rsiMatch) {
      orderLines = [
        `saLongCond = ta.crossover(${rsiMatch[1]}, 30)`,
        `saExitCond = ta.crossunder(${rsiMatch[1]}, 70)`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (bandHi && bandLo && bandHi !== bandLo) {
      orderLines = [
        `saLongCond = close < ${bandLo}`,
        `saExitCond = close > ${bandHi}`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (macdLine && sigLine && macdLine !== sigLine) {
      orderLines = [
        `saLongCond = ta.crossover(${macdLine}, ${sigLine})`,
        `saExitCond = ta.crossunder(${macdLine}, ${sigLine})`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (oscLine && oscLo < oscHi) {
      orderLines = [
        `saLongCond = ta.crossover(${oscLine}, ${oscLo})`,
        `saExitCond = ta.crossunder(${oscLine}, ${oscHi})`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (plotIdents.length >= 2) {
      orderLines = [
        `saLongCond = ta.crossover(${plotIdents[0]}, ${plotIdents[1]})`,
        `saExitCond = ta.crossunder(${plotIdents[0]}, ${plotIdents[1]})`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else if (plotIdents.length === 1) {
      orderLines = [
        `saLongCond = ta.crossover(close, ${plotIdents[0]})`,
        `saExitCond = ta.crossunder(close, ${plotIdents[0]})`,
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    } else {
      orderLines = [
        'saLongCond = ta.crossover(close, ta.sma(close, 20))',
        'saExitCond = ta.crossunder(close, ta.sma(close, 20))',
        'if saLongCond',
        '    strategy.entry("Long", strategy.long)',
        'if saExitCond',
        '    strategy.close("Long")',
      ];
    }
  }

  return [
    bodySrc,
    '',
    '// ─── Règles explicites d’entrée et de sortie (à relire ou adapter avant de juger) ───',
    ...orderLines,
  ].join('\n');
}

// Lot C : formule exacte de sa_judge_wasm/src/judge.rs:521-548 (proof_v5_244a.rs) : trades clôturés sur la période scellée
// triés par entrée ; un trade ouvre un nouvel événement indépendant lorsqu'il entre au moins maxHoldBars bougies après la
// fin de l'événement courant.
export function countIndependentEvents(sealedTrades) {
  if (!Array.isArray(sealedTrades) || !sealedTrades.length) {
    return { events: 0, closedTrades: 0, maxHoldBars: 1 };
  }
  let maxHold = 1;
  const pairs = [];
  for (const t of sealedTrades) {
    const e0 = Number(t.entry_index ?? t.entry_bar ?? 0);
    const e1 = Number(t.exit_index ?? t.exit_bar ?? e0);
    const hold = Math.max(0, e1 - e0);
    if (hold > maxHold) maxHold = hold;
    pairs.push([e0, e1]);
  }
  pairs.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  let events = 1;
  let end = pairs[0][1];
  for (let i = 1; i < pairs.length; i++) {
    const [entry, exit] = pairs[i];
    if (entry - end >= maxHold) {
      events += 1;
      end = exit;
    } else if (exit > end) {
      end = exit;
    }
  }
  return { events, closedTrades: sealedTrades.length, maxHoldBars: maxHold };
}

// Lot calibrage C-2 (10/12/2026) : portage JS à l'identique (parité <= 1e-12 avec Rust/WASM `compute_effective_observations_271a`)
// de la mesure de la vague 271 A de la Lab (`proof_v5_244a.rs:377-395`) : barres exposées divisées par le temps d'autocorrélation
// intégré τ de Geyer (séquence positive initiale par paires de retards `(k, k+1)`, au plus 2 000 retards).
export function computeEffectiveObservations271a(strategyReturns) {
  const held = [];
  if (strategyReturns && typeof strategyReturns.length === 'number') {
    for (let i = 0; i < strategyReturns.length; i++) {
      const r = Number(strategyReturns[i]);
      if (r !== 0 && Number.isFinite(r)) held.push(r);
    }
  }
  const n = held.length;
  let tau = 1.0;
  if (n >= 10) {
    let sum = 0.0;
    for (let i = 0; i < n; i++) sum += held[i];
    const mean = sum / n;
    const a = new Float64Array(n);
    let vSum = 0.0;
    for (let i = 0; i < n; i++) {
      const x = held[i] - mean;
      a[i] = x;
      vSum += x * x;
    }
    const v = vSum / n;
    if (v > 0.0) {
      const dot = (k) => {
        let s = 0.0;
        const m = n - k;
        for (let i = 0; i < m; i++) s += a[i] * a[i + k];
        return s;
      };
      const limit = Math.min(Math.floor(n / 2), 2000);
      let k = 1;
      while (k < limit) {
        const g = (dot(k) + dot(k + 1)) / (n * v);
        if (g <= 0.0) break;
        tau += 2.0 * g;
        k += 2;
      }
    }
  }
  const effective = n / tau;
  const round2 = (x) => (!Number.isFinite(x) ? 0 : Math.round(x * 100) / 100);
  const round4 = (x) => (!Number.isFinite(x) ? 0 : Math.round(x * 10000) / 10000);
  return {
    barsInPosition: n,
    autocorrelationTime: round4(tau),
    effectiveObservations: round2(effective),
    autocorrelationTimeRaw: tau,
    effectiveObservationsRaw: effective,
    minimumForSurvives: MIN_INDEPENDENT_EVENTS,
    rule: EFFECTIVE_OBSERVATIONS_RULE_271A,
  };
}

// Lot C : premier code d'approximation incompatible avec le mode certifié, ou null si la lecture est exacte.
export function firstCertifiedApproximation(warnings) {
  for (const w of warnings || []) {
    const m = CERTIFIED_APPROX_RE.exec(String(w || ''));
    if (m) return m[1];
  }
  return null;
}

// Avertissements du nouveau moteur : codes connus de la page (GAP_TEXT de juge_page.js) ou phrase FR/EN écrite ici.
function gaps(warnings) {
  const out = [];
  for (const w of warnings || []) {
    const s = String(w || '');
    const code = (/^(PINE_[A-Z0-9_]+)/.exec(s) || [])[1] || ''; // juge-moteur-details : chiffres admis (PINE_V6_…)
    const line = (/at line (\d+)/.exec(s) || [])[1];
    if (code === 'PINE_DEFAULT_QTY_COMPOUNDED') out.push({ code: 'PINE_DEFAULT_QTY_ONE_CONTRACT' });
    else if (code === 'PINE_SECURITY_LOOKAHEAD_ON') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}barmerge.lookahead_on reads the future; the judge replaced it with lookahead_off. The verdict is for this causal version.`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}barmerge.lookahead_on lit le futur ; le juge l’a remplacé par lookahead_off. Le verdict porte sur cette version causale.` });
    // Lot juge-moteur-details (30/11/2026) : bougies synthétiques et écritures v5 que TradingView v6 refuse (le verdict n'en dépend pas).
    else if (code === 'PINE_SYNTHETIC_CANDLES') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}Heikin Ashi, Renko and similar candles are not market prices; the judge computed on standard candles. The verdict is for standard candles.`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}les bougies Heikin Ashi, Renko et apparentées ne sont pas des prix de marché ; le juge a calculé sur des bougies standard. Le verdict porte sur les bougies standard.` });
    else if (code === 'PINE_V6_WHEN_REMOVED') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}when= no longer exists in Pine v6: TradingView will not compile this line. Use an if block.`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}when= n’existe plus en Pine v6 : TradingView ne compilera pas cette ligne. Utilisez un bloc if.` });
    else if (code === 'PINE_V6_NZ_BOOL') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}nz() on a true/false value is refused by Pine v6 on TradingView. Remove nz().`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}nz() sur une valeur vrai/faux est refusé par Pine v6 sur TradingView. Retirez nz().` });
    else if (code === 'PINE_V6_NUMBER_AS_BOOL') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}a number used as an if condition is refused by Pine v6 on TradingView. Write a comparison, for example x > 0.`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}un nombre employé comme condition de if est refusé par Pine v6 sur TradingView. Écrivez une comparaison, par exemple x > 0.` });
    // Lot moteur-v2 (30/11/2026) : données fondamentales absentes (crypto) et convention de rang centile non vérifiée.
    else if (code === 'PINE_FUNDAMENTALS_NA') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}earnings, dividends and splits have no data on a crypto pair: they were read as na. The verdict is for this reading.`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}résultats, dividendes et divisions d’actions n’ont pas de données sur une paire crypto : ils ont été lus comme na. Le verdict porte sur cette lecture.` });
    else if (code === 'PINE_PERCENTILE_CONVENTION') out.push({ code, message: 'A percentile or percent-rank function uses the textbook convention, not checked against TradingView: values near the edges may differ slightly.', messageFr: 'Une fonction de centile ou de rang utilise la convention des manuels, non vérifiée face à TradingView : les valeurs proches des bords peuvent légèrement différer.' });
    else if (code === 'PINE_LEVELS_NEXT_CLOSE') out.push({ code, message: 'A stop or target set at the close was already crossed by that close: it acts from the next bar.', messageFr: 'Un stop ou un objectif posé à la clôture était déjà franchi par cette clôture : il agit à partir de la bougie suivante.' });
    // Lot moteur-v3 (01/12/2026) : frais relevés au plancher du juge, levier au-delà du compte, compte vidé (liquidation).
    else if (code === 'PINE_FEE_FLOOR') out.push({ code, message: 'The commission the script declares is below the judge’s fee: every fill pays at least the judge’s fee per side, as does the buy-and-hold it is compared with.', messageFr: 'La commission déclarée par le script est inférieure aux frais du juge : chaque exécution paie au moins les frais du juge par côté, comme la détention à laquelle il est comparé.' });
    else if (code === 'PINE_EXPOSURE_ABOVE_EQUITY') out.push({ code, message: 'The script commits more than its account at an order (leverage or pyramiding): it can never get « survives », because its gap over buy-and-hold may come from leverage.', messageFr: 'Le script engage plus que son compte à un ordre (levier ou pyramide) : il ne peut jamais obtenir « résiste », car son écart avec la détention peut venir du levier.' });
    // Lot juge-v71-durcissement : request.security sur les bougies CSV du visiteur (mention, sans effet sur le verdict).
    else if (code === 'PINE_SECURITY_RESAMPLED_CSV') out.push({ code, message: `${line ? 'Line ' + line + ': ' : ''}the higher timeframe of request.security is rebuilt from your candles, days read in UTC: on markets with sessions, the day’s close is read one bar later than TradingView does.`, messageFr: `${line ? 'Ligne ' + line + ' : ' : ''}l’unité supérieure de request.security est reconstruite depuis vos bougies, journées lues en UTC : sur un marché à séances, la clôture du jour est lue une bougie plus tard que dans TradingView.` });
    else if (code === 'PINE_ACCOUNT_EMPTIED') out.push({ code, message: 'The account equity reached zero: every position was liquidated and no order was accepted afterwards.', messageFr: 'L’équité du compte a touché zéro : toutes les positions ont été liquidées et plus aucun ordre n’a été accepté ensuite.' });
  }
  return out;
}

function trade(t) {
  return { side: t.side === 'short' ? 'short' : 'long', entry_index: t.entry_bar, exit_index: t.exit_bar, entry_price: t.entry_price,
    exit_price: t.exit_price, pnl_pct: t.net_pnl_pct, reason: String(t.exit_reason || 'exit').slice(0, 60),
    mfe_pct: num(t.mfe_pct) ? t.mfe_pct : undefined, mae_pct: num(t.mae_pct) ? t.mae_pct : undefined };
}

const iso = (ms) => (num(ms) ? new Date(ms).toISOString() : undefined);

// raw : objet JSON de wasm_analyze_pine (wasm_analyze_pine_certified en certifié). ctx : { pine, unit, ts (horodatages de la
// fenêtre), scriptSha256, certified, csv, donnees ('v4' par défaut, 'v3' pour le rejeu d'un verdict publié avant le 08/12/2026) }.
// Renvoie { result } (forme de l'ancien moteur) ou { repli: motif }.
// Lot juge-292-en-ligne (09/12/2026) : le mot « meilleure à exposition égale » de la vague 292 de la Lab, calculé par le wasm à
// côté du verdict (verdict.equal_exposure_292) : le SPA de la Lab sur ln(1+r) de la règle contre la détention ramenée à la part
// moyenne du compte que la règle tient dans le marché, au niveau du SPA du verdict (5 %), une baisse maximale au plus celle de
// la détention, et toutes les conditions de « résiste » qui ne comparent pas à la détention entière. Jamais une marche du
// verdict, jamais à la place de « résiste ». Mode certifié : la règle des 30 événements indépendants (une condition de
// « résiste » qui ne compare pas à la détention) vaut aussi pour le mot.
export const WORD_292 = 'better_at_equal_exposure';
function equalExposure292(b, certified, indep, eff271a, eventsRule) {
  if (!b || typeof b !== 'object' || typeof b.word !== 'string') return undefined;
  const s = b.sealed || {}, g = s.growth || {};
  const out = { word: b.word, missing: Array.isArray(b.missing) ? b.missing.slice() : [], criterion: b.criterion,
    exposurePct: s.exposurePct, rulePct: s.rulePct, holdingPct: s.holdingPct, holdingAtEqualExposurePct: s.holdingAtEqualExposurePct,
    ruleMaxDrawdownPct: s.ruleMaxDrawdownPct, holdingMaxDrawdownPct: s.holdingMaxDrawdownPct,
    pValuePct: g.pValuePct, alphaPct: g.alphaPct, decision: g.decision, simulations: g.simulations };
  if (out.word === WORD_292 && certified) {
    if (eventsRule === 'v2') {
      if (!(eff271a && typeof eff271a.effectiveObservations === 'number' && eff271a.effectiveObservations >= MIN_INDEPENDENT_EVENTS)) {
        out.word = 'not_yet';
        out.missing.push('effective_observations_below_30');
      }
    } else if (!(indep && typeof indep.events === 'number' && indep.events >= MIN_INDEPENDENT_EVENTS)) {
      out.word = 'not_yet';
      out.missing.push('independent_events_below_30');
    }
  }
  return out;
}
// Lot juge-292-en-ligne : comment le compte scellé a été lu (coupe de la vague 292 : « continuous », ou « reset_account_identical »
// quand le compte d'avant décrivait le même compte scellé), pour le reçu ; jamais lu par le verdict.
function sealedReplay292(c) {
  if (!c || typeof c !== 'object') return undefined;
  return { account: c.account, carriedPieces: c.carried_pieces, carriedSharePct: c.carried_share_pct, entryFeePct: c.entry_fee_pct, accountEmptiedBeforeCut: c.account_emptied_before_cut };
}

export function adapter(raw, ctx) {
  if (!raw || typeof raw !== 'object') return { repli: 'sortie' };
  if (raw.ok !== true) return { repli: 'refus', detail: String(raw.error || '').slice(0, 200) };
  if (raw.is_indicator) {
    // Lot C : en certifié, un indicateur part à l'ancien moteur sans gabarit, comme avant le lot (pas de bouton « Convertir »).
    if (ctx && ctx.certified) return { repli: 'indicateur' };
    // Revue B : l'indicateur reste jugé (refusé) par l'ancien moteur, comme en prod ; le gabarit converti voyage avec le
    // repli pour le bouton « Convertir » de la page. Le rejeu serveur (judge_pvm_replay.mjs) ne lit que repli et detail.
    let indicatorWrapper = '';
    try { indicatorWrapper = buildTestableIndicatorWrapper(ctx && ctx.pine, raw.indicator || {}); } catch (e) { indicatorWrapper = ''; }
    return { repli: 'indicateur', indicatorWrapper };
  }
  const v = raw.verdict;
  if (!v || !v.train || !v.sealed || !CODE[v.verdict_code] || !num(v.split_bar)) return { repli: 'sortie' };
  const ts = ctx.ts, n = ts ? ts.length : 0;
  if (!(v.split_bar > 0 && v.split_bar < n)) return { repli: 'sortie' };
  const certified = !!(ctx && ctx.certified);
  if (certified && ctx.csv) return { repli: 'csv_certifie' };
  if (certified) {
    const approxCode = firstCertifiedApproximation(v.warnings);
    if (approxCode) return { repli: 'certifie_approx', detail: approxCode };
  }
  const judgeMode = certified ? 'certified' : 'free';
  let code = CODE[v.verdict_code];
  // Lot juge-v71-durcissement : lectures approchées du mode libre (le certifié les a déjà renvoyées à l'ancien moteur).
  const approximations = (!certified && Array.isArray(v.approximations)) ? v.approximations.map(approxItem) : [];
  const tr = v.train, s = v.sealed;
  const decl = declaration(ctx.pine);
  const poc = /\bprocess_orders_on_close\s*=\s*true\b/.test(decl);
  const qtyType = (/\bdefault_qty_type\s*=\s*strategy\.(percent_of_equity|cash|fixed)\b/.exec(decl) || [])[1];
  const qtyValue = parseFloat((/\bdefault_qty_value\s*=\s*([0-9.]+)/.exec(decl) || [])[1]);
  const fee = num(v.fee_bps_per_side) ? v.fee_bps_per_side : 10;
  // Sans default_qty_type, le nouveau moteur compose 100 % du capital (avertissement PINE_DEFAULT_QTY_COMPOUNDED).
  const compounded = (v.warnings || []).some((w) => /PINE_DEFAULT_QTY_COMPOUNDED/.test(String(w)));
  const execution = {
    engine: 'sa-pine-vm', feeBps: fee, commissionDeclared: /\bcommission_value\s*=/.test(decl), fillModel: poc ? 'signal_close' : 'next_open',
    processOrdersOnClose: poc, quantityType: qtyType || (compounded ? 'percent_of_equity' : undefined),
    quantityValue: qtyType ? (num(qtyValue) ? qtyValue : undefined) : (compounded ? 100 : undefined),
    judgeGaps: gaps(v.warnings), gaps: [], inputs: [], higherTimeframes: [],
    approximations,
  };
  const fpTable = ctx.donnees === 'v3' ? DATASET_FP_V3 : (ctx.donnees === 'v4w1' ? DATASET_FP_V4W1 : DATASET_FP_V4W2);
  const dsFp = (ctx.csv && ctx.csv.sha256) ? String(ctx.csv.sha256) : (fpTable[ctx.unit] || '');
  const eventsRule = (ctx.eventsRule === 'v1' || ctx.donnees === 'v3' || ctx.donnees === 'v4w1') ? 'v1' : 'v2';
  const base = { ok: true, moteur: 'pine-vm', schema: 'sa.judge.verdict.v254', engineSchema: v.schema || 'sa.pine_vm.verdict.v1',
    scriptSha256: ctx.scriptSha256 || '', datasetFingerprintSha256: dsFp, feeBps: fee, judgeMode, execution,
    pineVersion: raw.pine_version || '', scriptTitle: raw.script_title || '' };
  // Moins de 10 trades à l'entraînement : l'ancien moteur n'ouvre pas la période scellée et renvoie cette erreur (même
  // forme : la page affiche « Pas assez de trades », la marche activité dit le nombre de trades d'entraînement).
  if (code === 'insufficient_activity' && num(tr.trades) && tr.trades < MIN_TRADES) {
    return { result: Object.assign(base, { ok: undefined, error: { code: 'proof.training_activity_insufficient', field: 'script',
      details: { minTrainTrades: MIN_TRADES, trainTrades: tr.trades, testPeriodOpened: false },
      message: `The training part made ${tr.trades} trades (at least ${MIN_TRADES} are needed to judge it): the test period was not opened.` } }) };
  }
  const sealedTrades = (raw.sealed_trades || []).map(trade);
  // Lot C + C-2 (10/12/2026) : en mode certifié, `eventsRule === 'v2'` lit le compteur Geyer 271 A (`effective_observations_271a >= 30`)
  // exposé par le moteur Rust/WASM (ou recalculé à l'identique en JS), tandis que `eventsRule === 'v1'` conserve `countIndependentEvents`
  // pour rejouer à l'identique les badges certifiés déjà publiés.
  const indep = certified ? countIndependentEvents(sealedTrades) : null;
  const rawEff = certified
    ? (v.effective_observations_271a && typeof v.effective_observations_271a === 'object'
        ? v.effective_observations_271a
        : (Array.isArray(v.sealed_strategy_returns) ? computeEffectiveObservations271a(v.sealed_strategy_returns) : null))
    : null;
  const eff271a = rawEff ? {
    barsInPosition: rawEff.barsInPosition,
    autocorrelationTime: rawEff.autocorrelationTime,
    effectiveObservations: rawEff.effectiveObservations,
    minimumForSurvives: rawEff.minimumForSurvives ?? MIN_INDEPENDENT_EVENTS,
    rule: rawEff.rule || EFFECTIVE_OBSERVATIONS_RULE_271A,
  } : null;
  const useGeyerV2 = certified && eventsRule === 'v2' && eff271a && num(eff271a.effectiveObservations);
  const indepObj = indep ? Object.assign(
    {
      events: indep.events,
      closedTrades: indep.closedTrades,
      maxHoldBars: indep.maxHoldBars,
      axis: 'bars',
      minimumForSurvives: MIN_INDEPENDENT_EVENTS,
      eventsRule: useGeyerV2 ? 'v2' : 'v1',
    },
    eff271a ? { effectiveObservations271a: eff271a } : {}
  ) : null;
  const dsr = v.train_dsr_pct, p = num(v.spa_p_value) ? v.spa_p_value * 100 : undefined;
  const gate = (id) => (v.gates || []).find((g) => g.id === id);
  const spaGate = gate('stationary_spa');
  const spaOk = spaGate ? !!spaGate.passed : (num(p) && p <= 5);
  const reasons = [];
  if (code === 'insufficient_activity') reasons.push('holdout_trades_below_10');
  else if (code === 'mirage') {
    if (!(s.return_pct > 0)) reasons.push('holdout_not_profitable');
    if (num(dsr) && dsr < 50) reasons.push('dsr_below_50');
    if (!reasons.length) reasons.push(num(dsr) ? 'holdout_not_profitable' : 'dsr_missing');
  } else if (code === 'inconclusive') {
    if (!(s.excess_return_pct > 0)) reasons.push('holdout_below_buy_hold');
    if (!spaOk) reasons.push(num(p) ? 'spa_test_not_significant' : 'spa_missing');
    if (num(dsr) && dsr < 95) reasons.push('dsr_below_95');
    // Lot moteur-v3 : levier au-delà du compte ou compte vidé (jamais « résiste »).
    if ((v.warnings || []).some((w) => /^PINE_(EXPOSURE_ABOVE_EQUITY|ACCOUNT_EMPTIED)/.test(String(w)))) reasons.push('exposure_above_equity_289');
  }
  // Lot juge-v71-durcissement : une lecture approchée interdit « résiste » (déjà rétrogradé par le wasm v7.1 ; refait ici).
  if (approximations.length && (code === 'survives' || code === 'inconclusive')) {
    reasons.push('approximate_reading_v71');
    if (code === 'survives') code = 'inconclusive';
  }
  // Lot C + C-2 : règle certifiée (`effective_observations_below_30` en v2, `independent_events_below_30` en v1).
  let stepsPassed = v.steps_passed;
  if (certified && (code === 'survives' || code === 'inconclusive')) {
    const failedCertActivity = useGeyerV2
      ? (eff271a.effectiveObservations < MIN_INDEPENDENT_EVENTS)
      : (indep.events < MIN_INDEPENDENT_EVENTS);
    if (failedCertActivity) {
      reasons.push(useGeyerV2 ? 'effective_observations_below_30' : 'independent_events_below_30');
      if (code === 'survives') code = 'inconclusive';
      if (typeof stepsPassed === 'number' && stepsPassed > 0) stepsPassed = Math.max(0, stepsPassed - 1);
    }
  }
  const split = v.split_bar;
  const statistics = {
      fixedRule243b: { alphaPct: 5, trials: v.effective_trials || 1, eligible: true, regime: 'fixed_rule_preregistered_v1',
        deflatedSharpe: num(dsr) ? { probabilitySharpeExceedsBenchmarkPct: dsr, status: 'complete', trials: v.effective_trials || 1 } : { status: 'missing' } },
      spaVsBuyHoldTest: num(p) ? { status: 'complete', consistentPValuePct: p, simulationsCompleted: v.spa_bootstraps,
        consistentExceedanceCount: num(v.spa_bootstraps) ? Math.round(v.spa_p_value * v.spa_bootstraps) : undefined,
        spaResolution246d: { alphaPct: 5, decision: spaOk ? 'significant' : 'not_significant' } } : { status: 'missing' },
    };
  if (indepObj) { statistics.independentEvents244a = indepObj; statistics.independentEvents = indepObj; }
  const verdictOut = { code, reasons, judgeMode, alphaPct: 5, trials: v.effective_trials || 1, regime: 'fixed_rule_preregistered_v1',
    stepsPassed, stepsTotal: v.steps_total };
  if (certified) {
    verdictOut.eventsRule = useGeyerV2 ? 'v2' : 'v1';
    if (eff271a) {
      verdictOut.eventGate271a = {
        reads: useGeyerV2 ? 'effective_observations' : 'independent_events',
        effectiveObservations: eff271a.effectiveObservations,
        events: indep ? indep.events : undefined,
        minimum: MIN_INDEPENDENT_EVENTS,
      };
    }
  }
  return { result: Object.assign(base, {
    verdict: verdictOut,
    window: { startIndex: 0, bars: n, trainBars: split, endIndexInclusive: n - 1, holdoutPercent: 20 },
    train: { trades: tr.trades, pnlPct: tr.return_pct, winRatePct: tr.win_rate_pct, maxDrawdownPct: tr.max_drawdown_pct },
    holdout: { bars: s.bars, trades: s.trades, closedTrades: s.trades, pnlPct: s.return_pct, buyHoldPct: s.buy_hold_return_pct,
      excessVsBuyHoldPct: s.excess_return_pct, maxDrawdownPct: s.max_drawdown_pct, winRatePct: s.win_rate_pct, startIndex: split,
      endIndexInclusive: n - 1, firstTimestamp: iso(ts[split]), lastTimestamp: iso(ts[n - 1]) },
    statistics,
    sealedTrades,
    equalExposure292: equalExposure292(v.equal_exposure_292, certified, indep, eff271a, useGeyerV2 ? 'v2' : 'v1'),
    sealedReplay292: sealedReplay292(v.sealed_replay_292),
  }) };
}

// Une ligne CSV (guillemets doublés comme dans trades_csv.js).
function cells(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

// Export « Liste des transactions » du nouveau moteur (wasm_export_trades_csv, 15 colonnes, 2 lignes par trade, dates
// UTC « AAAA-MM-JJ HH:MMZ ») relu en trades de la forme de l'ancien moteur, indices dans la fenêtre ts.
// Renvoie { ok, trades, pnlPct } ; pnlPct = « Cumulative P&L % » du dernier trade.
export function tradesFromCsv(text, ts) {
  const key = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  const at = new Map();
  for (let i = 0; i < ts.length; i++) { const k = key(ts[i]); if (!at.has(k)) at.set(k, i); }
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length || !/^Trade #/.test(lines[0])) return { ok: false, trades: [], message: 'csv' };
  const trades = [];
  let cur = null, pnlPct = 0;
  for (const line of lines.slice(1)) {
    const c = cells(line);
    if (c.length < 15) return { ok: false, trades: [], message: 'csv_row' };
    const type = c[1], idx = at.get(c[2]);
    if (idx === undefined) return { ok: false, trades: [], message: 'csv_date' };
    const f = (k) => parseFloat(c[k]);
    if (/^Entry/.test(type)) {
      cur = { side: /short/.test(type) ? 'short' : 'long', entry_index: idx, entry_price: f(4), pnl_pct: f(8), mfe_pct: f(10), mae_pct: f(12) };
    } else if (/^Exit/.test(type) && cur) {
      cur.exit_index = idx; cur.exit_price = f(4); cur.reason = String(c[3] || 'exit').slice(0, 60);
      pnlPct = f(14);
      trades.push(cur); cur = null;
    }
  }
  return { ok: true, trades, pnlPct };
}
