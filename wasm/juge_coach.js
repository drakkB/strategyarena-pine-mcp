// Juge en ligne : compte rendu « coach de progrès » (15/11/2026, option B de l'audit du but, règle « rigueur au verdict,
// espoir dans la suite »). Le verdict du moteur ne change pas : ce module ne fait que le présenter.
// Règles :
//  - tout chiffre vient de la sortie du wasm (verdict, holdout, train, statistics) ; aucun appel réseau ;
//  - les quatre marches mesurées reprennent les seuils du moteur (judge.rs, fixed_rule_verdict) : « résiste » <=> 4 sur 4
//    en mode libre ; le mot « Résiste » n'apparaît que pour le code survives ;
//  - le code technique (survives, inconclusive, mirage, insufficient_activity, refused) reste dans le détail ;
//  - jamais « prometteuse », « presque », « gagnante », « recommandée » ; recherche sur données passées, pas un conseil.

const MIN_TRADES = 10;   // judge.rs MIN_HOLDOUT_TRADES et MIN_TRAIN_TRADES_FOR_STATISTICS
const DSR_OK = 95;       // condition de « résiste »
export const N_MESUREES = 4;

const num = (v) => typeof v === 'number' && isFinite(v);
function f(v, d, EN, sign) {
  if (!num(v)) return '—';
  const s = Math.abs(v).toFixed(d);
  const neg = v < 0 && Number(s) !== 0;
  return (neg ? '−' : (sign && v > 0 ? '+' : '')) + (EN ? s : s.replace('.', ','));
}
const pc = (v, EN, d = 1) => f(v, d, EN, true) + (EN ? '%' : ' %');
const pts = (v, EN) => f(v, 1, EN, false) + (EN ? ' points' : ' points');
// Sharpe déflaté tronqué au dixième (jamais arrondi vers le seuil), comme le compte rendu du 4/11.
const dsrTxt = (v, EN) => num(v) ? f(Math.floor(v * 10) / 10, 1, EN) + (EN ? '%' : ' %') : '—';
// Part de marchés au hasard : une décimale sous 10, pour ne jamais afficher « 5 » quand le moteur a lu 5,3.
const pTxt = (p, EN) => num(p) ? (p < 10 && Math.round(p) !== p ? f(p, 1, EN) : String(Math.round(p))) : '—';

// Même lecture que spa_significant_246d (judge.rs) : la décision de résolution d'abord, sinon p <= alpha.
export function spaDecision(spa, alpha) {
  const d = spa && spa.spaResolution246d && spa.spaResolution246d.decision;
  if (d === 'significant') return true;
  if (d === 'not_significant') return false;
  if (d === 'spa_resolution_insufficient') return null;
  if (!spa || !num(spa.consistentPValuePct)) return undefined;
  const p = num(spa.observedTestStatistic) && spa.observedTestStatistic <= 0 ? 100 : spa.consistentPValuePct;
  return p <= alpha;
}

const LAB = {
  fr: { activite: 'activité', detention: 'gain face à la détention', essais: 'essais comptés', hasard: 'hasard', autre_marche: 'autre marché', en_avant: 'période en avant' },
  en: { activite: 'activity', detention: 'gain vs holding', essais: 'trials counted', hasard: 'chance', autre_marche: 'other market', en_avant: 'forward period' },
};
export const SYMBOL = { ok: '✓', ko: '✗', na: '·', off: '—' };

// Marches à partir de la sortie du wasm. Renvoie null pour un refus d'import (rien n'a été rejoué).
// state : ok (franchie), ko (pas encore), na (non jugée : le moteur s'est arrêté avant), off (non mesurée par le juge en ligne).
export function marches(r, opts = {}) {
  if (!r || typeof r !== 'object') return null;
  const asset = { fr: opts.csv ? 'l’actif' : 'le BTC', en: opts.csv ? 'the asset' : 'BTC' };
  const steps = [];
  const add = (key, state, fr, en) => steps.push({ key, state, fr, en, label: { fr: LAB.fr[key], en: LAB.en[key] } });
  const tail = () => {
    add('autre_marche', 'off', 'Non mesurée par le juge en ligne : rejugez la même règle sur les bougies d’un autre marché (fichier CSV).', 'Not measured by the online judge: judge the same rule on another market’s candles (CSV file).');
    add('en_avant', 'off', 'Non mesurée par le juge en ligne : il ne suit pas encore un script dans le temps.', 'Not measured by the online judge: it does not follow a script over time yet.');
  };
  // Cas 1 : moins de 10 trades à l'entraînement, la période scellée n'est pas ouverte.
  const det = r.error && r.error.code === 'proof.training_activity_insufficient' ? (r.error.details || {}) : null;
  if (det) {
    const n = det.trainTrades, min = num(det.minTrainTrades) ? det.minTrainTrades : MIN_TRADES;
    add('activite', 'ko', `Seulement ${n ?? '—'} trades sur la période d’entraînement, il en faut ${min} pour ouvrir la période scellée.`, `Only ${n ?? '—'} trades on the training period, ${min} are needed to open the sealed period.`);
    for (const k of ['detention', 'essais', 'hasard']) add(k, 'na', 'Non jugée : le juge s’est arrêté avant.', 'Not judged: the judge stopped before.');
    tail();
    return finish(steps, 'insufficient_activity', { trainTrades: n });
  }
  const v = r.verdict, h = r.holdout, tr = r.train || {};
  if (!v || !v.code || !h) return null;
  const st = r.statistics || {}, fixed = st.fixedRule243b || {}, spa = st.spaVsBuyHoldTest || {};
  const dsr = (fixed.deflatedSharpe || {}).probabilitySharpeExceedsBenchmarkPct;
  const alpha = num(v.alphaPct) ? v.alphaPct : (num(fixed.alphaPct) ? fixed.alphaPct : 5);
  const reasons = new Set(v.reasons || []);
  const nS = num(h.trades) ? h.trades : 0;           // le moteur compte holdout.trades
  const nT = num(tr.trades) ? tr.trades : null;
// lot juge-judgemode : mode à la racine (ancien moteur) ou dans verdict
  const certified = (v.judgeMode || r.judgeMode) === 'certified';
  const ev = st.independentEvents244a || {};
  // Activité : trades scellés et d'entraînement ; en mode certifié, les observations indépendantes effectives (v2 Geyer) ou événements v1.
  const effLow = certified && reasons.has('effective_observations_below_30');
  const evLow = certified && reasons.has('independent_events_below_30');
  const eff = ev.effectiveObservations271a || {};
  const actOk = nS >= MIN_TRADES && (nT == null || nT >= MIN_TRADES) && !evLow && !effLow;
  let fr, en;
  if (nS < MIN_TRADES) { fr = `Seulement ${nS} trades sur la période jamais vue, il en faut ${MIN_TRADES}.`; en = `Only ${nS} trades on the period it never saw, ${MIN_TRADES} are needed.`; }
  else if (nT != null && nT < MIN_TRADES) { fr = `Seulement ${nT} trades sur l’entraînement, il en faut ${MIN_TRADES}.`; en = `Only ${nT} trades on training, ${MIN_TRADES} are needed.`; }
  else if (effLow) { fr = `${f(eff.effectiveObservations, 1, false)} observations indépendantes effectives (${eff.barsInPosition ?? '—'} barres exposées, τ = ${f(eff.autocorrelationTime, 2, false)}), il en faut ${eff.minimumForSurvives ?? 30} en mode certifié.`; en = `${f(eff.effectiveObservations, 1, true)} effective independent observations (${eff.barsInPosition ?? '—'} bars in position, τ = ${f(eff.autocorrelationTime, 2, true)}), ${eff.minimumForSurvives ?? 30} needed in certified mode.`; }
  else if (evLow) { fr = `${ev.events} événements indépendants, il en faut ${ev.minimumForSurvives ?? 30} en mode certifié.`; en = `${ev.events} independent events, ${ev.minimumForSurvives ?? 30} needed in certified mode.`; }
  else if (certified && ev.eventsRule === 'v2' && num(eff.effectiveObservations)) { fr = `${nS} trades sur la période jamais vue (il en faut ${MIN_TRADES}), ${f(eff.effectiveObservations, 1, false)} observations effectives (seuil certifié : ${eff.minimumForSurvives ?? 30}).`; en = `${nS} trades on the period it never saw (${MIN_TRADES} needed), ${f(eff.effectiveObservations, 1, true)} effective observations (certified threshold: ${eff.minimumForSurvives ?? 30}).`; }
  else { fr = `${nS} trades sur la période jamais vue (il en faut ${MIN_TRADES}).`; en = `${nS} trades on the period it never saw (${MIN_TRADES} needed).`; }
  add('activite', actOk ? 'ok' : 'ko', fr, en);
  // Le moteur s'arrête à l'activité : les autres marches ne sont pas jugées.
  if (v.code === 'insufficient_activity') {
    for (const k of ['detention', 'essais', 'hasard']) add(k, 'na', 'Non jugée : trop peu de trades pour mesurer.', 'Not judged: too few trades to measure.');
    tail();
    return finish(steps, v.code, { reasons });
  }
  // Gain et détention : le moteur exige un gain (sinon mirage) et un gain au-dessus de la détention.
  const pnl = h.pnlPct, bh = h.buyHoldPct;
  const detOk = num(pnl) && num(bh) && pnl > 0 && pnl > bh;
  if (detOk) { fr = `${pc(pnl, false)} sur la période jamais vue, quand garder ${asset.fr} faisait ${pc(bh, false)}.`; en = `${pc(pnl, true)} on the period it never saw, while holding ${asset.en} made ${pc(bh, true)}.`; }
  else if (num(pnl) && pnl <= 0) { fr = `${pc(pnl, false)} sur la période jamais vue : une perte, même si garder ${asset.fr} faisait ${pc(bh, false)}.`; en = `${pc(pnl, true)} on the period it never saw: a loss, even though holding ${asset.en} made ${pc(bh, true)}.`; }
  else { fr = `${pc(pnl, false)} sur la période jamais vue, mais garder ${asset.fr} faisait ${pc(bh, false)}.`; en = `${pc(pnl, true)} on the period it never saw, but holding ${asset.en} made ${pc(bh, true)}.`; }
  add('detention', detOk ? 'ok' : 'ko', fr, en);
  // Essais comptés : Sharpe déflaté de l'entraînement, N essais du moteur (1 pour un script jugé seul).
  const essOk = num(dsr) && dsr >= DSR_OK;
  if (!num(dsr)) { fr = 'Sharpe déflaté de l’entraînement non calculable.'; en = 'Training Deflated Sharpe not computable.'; }
  else { fr = `Sharpe déflaté de l’entraînement : ${dsrTxt(dsr, false)} (il faut ${DSR_OK} %).`; en = `Training Deflated Sharpe: ${dsrTxt(dsr, true)} (${DSR_OK}% needed).`; }
  add('essais', essOk ? 'ok' : 'ko', fr, en);
  // Hasard : test SPA contre la détention, même décision que le moteur.
  const dec = spaDecision(spa, alpha);
  const p = spa.consistentPValuePct;
  if (dec === undefined) { fr = 'Le test contre le hasard n’a pas tourné pour ce script.'; en = 'The test against chance did not run for this script.'; }
  else if (dec === null) { fr = `Test contre le hasard pas assez précis pour trancher (${pTxt(p, false)} sur 100, seuil ${pTxt(alpha, false)}).`; en = `Test against chance not precise enough to decide (${pTxt(p, true)} out of 100, threshold ${pTxt(alpha, true)}).`; }
  else { fr = `Sur 100 marchés tirés au hasard, ${pTxt(p, false)} font aussi bien face à la détention (il en faut ${pTxt(alpha, false)} au plus).`; en = `Out of 100 random markets, ${pTxt(p, true)} do as well against holding (${pTxt(alpha, true)} at most).`; }
  add('hasard', dec === true ? 'ok' : 'ko', fr, en);
  tail();
  return finish(steps, v.code, { reasons, certified });
}

function finish(steps, code, extra) {
  const measured = steps.filter((s) => s.state !== 'off');
  return { code, steps, k: measured.filter((s) => s.state === 'ok').length, n: N_MESUREES, ...extra };
}

// Titre : le verdict, sans adjectif qui juge la personne, sans rien promettre.
export function titre(code, m, EN) {
  const k = m ? m.k : 0, n = m ? m.n : N_MESUREES;
  if (code === 'survives') return EN ? 'Survives' : 'Résiste';
  // Lot juge-v71-durcissement : lecture approchée (jamais « résiste », même 4 marches sur 4).
  if (code === 'inconclusive' && m && m.reasons && typeof m.reasons.has === 'function' && m.reasons.has('approximate_reading_v71')) return EN ? 'Limited verdict: approximate reading of your script' : 'Verdict limité : lecture approchée de votre script';
  if (code === 'inconclusive') return EN ? `No evidence of an edge yet: ${k} of ${n} steps passed` : `Pas encore de preuve d’avantage : ${k} marche${k > 1 ? 's' : ''} sur ${n} franchie${k > 1 ? 's' : ''}`;
  if (code === 'mirage') return EN ? 'No evidence of an edge, for now' : 'Pas de preuve d’avantage, pour l’instant';
  if (code === 'insufficient_activity') return EN ? 'Not enough trades to judge yet' : 'Pas encore assez de trades pour juger';
  if (code === 'budget') return EN ? 'Too much computation for this period' : 'Trop de calcul pour cette période';
  return EN ? 'This script is not read as written' : 'Ce script n’est pas lu tel quel';
}

export function ligneMarches(m, EN) {
  if (!m) return '';
  const lang = EN ? 'en' : 'fr';
  return (EN ? 'Steps passed: ' : 'Marches franchies : ') + m.steps.map((s) => s.label[lang] + ' ' + SYMBOL[s.state]).join(EN ? ', ' : ', ') + '.';
}

// Ce qui tient, ce qui manque, la marche suivante, ce que le verdict a évité.
export function blocs(r, m, unit, EN, opts = {}) {
  const lang = EN ? 'en' : 'fr';
  const asset = opts.csv ? (EN ? 'the asset' : 'l’actif') : (EN ? 'BTC' : 'le BTC');
  const by = Object.fromEntries(m.steps.map((s) => [s.key, s]));
  const tient = m.steps.filter((s) => s.state === 'ok').map((s) => s[lang]);
  // Lot juge-292-en-ligne (09/12/2026) : le mot « meilleure à exposition égale » (vague 292 de la Lab), une ligne positive de plus
  // quand il est donné ; jamais une marche, jamais à la place de « résiste ».
  const eq292 = r && r.equalExposure292;
  const _n292 = (v) => typeof v === 'number' && isFinite(v);
  if (eq292 && eq292.word === 'better_at_equal_exposure' && _n292(eq292.rulePct) && _n292(eq292.holdingAtEqualExposurePct) && _n292(eq292.exposurePct)) {
    const pv = num(eq292.pValuePct) ? f(eq292.pValuePct, eq292.pValuePct < 0.1 ? 2 : 1, EN) : '—';
    const av = num(eq292.alphaPct) ? f(eq292.alphaPct, Number.isInteger(eq292.alphaPct) ? 0 : 2, EN) : '—';
    const ex = f(eq292.exposurePct, 1, EN, false) + (EN ? '%' : ' %');
    tient.push(EN
      ? `Better at equal exposure: ${pc(eq292.rulePct, true)} on the period never seen against ${pc(eq292.holdingAtEqualExposurePct, true)} for holding brought to its share of the account in the market (${ex}); the test in compounded growth tells it apart from chance (${pv}%, threshold ${av}%).`
      : `Meilleure à exposition égale : ${pc(eq292.rulePct, false)} sur la période jamais vue contre ${pc(eq292.holdingAtEqualExposurePct, false)} pour la détention ramenée à sa part du compte dans le marché (${ex}) ; le test en croissance composée la distingue du hasard (${pv} %, seuil ${av} %).`);
  }
  if (!tient.length) tient.push(EN ? 'Nothing measurable on this period.' : 'Rien de mesurable sur cette période.');
  const manque = m.steps.filter((s) => s.state === 'ko').map((s) => s[lang]);
  const rs = m.reasons || new Set();
  if (rs.has('approximate_reading_v71')) manque.push(EN ? 'Approximate reading: part of the script is read differently from TradingView (list at the top of the verdict); « survives » is impossible while those lines remain.' : 'Lecture approchée : une partie du script est lue autrement que par TradingView (liste en tête du verdict) ; « résiste » est impossible tant que ces lignes restent.');
  if (rs.has('holdout_reopened') || rs.has('holdout_period_already_seen')) manque.push(EN ? 'Certified mode: this sealed period was already opened.' : 'Mode certifié : cette période scellée avait déjà été ouverte.');
  // Autres unités : pour la même règle, une unité plus courte donne en général plus de trades.
  const other = opts.csv ? (EN ? 'a longer candle file' : 'un fichier de bougies plus long')
    : unit === '1d' ? (EN ? '4h or 1h' : '4h ou 1h') : unit === '4h' ? (EN ? '1h, or 1D (full history)' : '1h, ou 1D (tout l’historique)') : (EN ? '4h (up to 20,000 candles) or 1D (full history)' : '4h (jusqu’à 20 000 bougies) ou 1D (tout l’historique)');
  const firstKo = ['activite', 'detention', 'essais', 'hasard'].find((k) => by[k] && by[k].state === 'ko');
  let suite;
  if (rs.has('approximate_reading_v71')) {
    suite = EN ? 'Remove or replace the lines read approximately (list at the top of the verdict), then judge again: only a script read exactly can get « survives ».' : 'Retirez ou remplacez les lignes lues de façon approchée (liste en tête du verdict), puis jugez à nouveau : seul un script lu exactement peut obtenir « résiste ».';
  } else if (m.code === 'survives' || !firstKo) {
    suite = EN ? 'Keep it as it is and judge it again on candles it has not seen yet; judge it on another market too (your candles, CSV file). A result on the past says nothing about the future.'
      : 'Gardez-la telle quelle et rejugez-la sur des bougies qu’elle n’a pas encore vues ; jugez-la aussi sur un autre marché (vos bougies, fichier CSV). Un résultat sur le passé ne dit rien de l’avenir.';
  } else if (firstKo === 'activite') {
    suite = EN ? `Judge the same rule on ${other}: it may make more trades there. A version that trades more often is another rule, and it will be judged as such.`
      : `Rejugez la même règle en ${other} : elle peut y faire plus de trades. Une version qui trade plus souvent est une autre règle, et elle sera jugée comme telle.`;
  } else if (firstKo === 'detention') {
    suite = EN ? 'Before changing it, write in one sentence what the rule assumes about the market, then test that idea as it is on another timeframe or another market (your candles, CSV file). Tuning parameters until it passes would only fit the same data.'
      : 'Avant de la retoucher, écrivez en une phrase ce que la règle suppose du marché, puis testez cette idée telle quelle sur une autre unité de temps ou un autre marché (vos bougies, fichier CSV). Régler les paramètres jusqu’à passer ne ferait que coller aux mêmes données.';
  } else if (firstKo === 'essais') {
    suite = EN ? 'The training result itself is fragile. Change the hypothesis rather than the parameters: each setting tried on the same data weakens a good result.'
      : 'Le résultat d’entraînement lui-même est fragile. Changez d’hypothèse plutôt que de régler les paramètres : chaque réglage essayé sur les mêmes données affaiblit un bon résultat.';
  } else {
    suite = EN ? `The same rule on ${other} (more independent trades), or on another market with your candles (CSV file); or keep it as it is and judge it again when new candles are in.`
      : `La même règle en ${other} (plus de trades indépendants), ou sur un autre marché avec vos bougies (fichier CSV) ; ou gardez-la telle quelle et rejugez-la quand de nouvelles bougies seront là.`;
  }
  // Ce que le verdict a évité : un fait mesuré, jamais une prévision.
  const h = r.holdout || {}, tr = r.train || {};
  const spa = (r.statistics || {}).spaVsBuyHoldTest || {};
  let evite;
  if (rs.has('approximate_reading_v71') && !firstKo) {
    evite = EN ? 'Taking a result computed on an approximate reading for TradingView’s: the gap may come from the lines the judge reads differently.' : 'Prendre un résultat calculé sur une lecture approchée pour celui de TradingView : l’écart peut venir des lignes que le juge lit autrement.';
  } else if (m.code === 'survives') {
    evite = EN ? 'What this verdict does not say: the future. It rests on a past period.' : 'Ce que ce verdict ne dit pas : l’avenir. Il porte sur une période passée.';
  } else if (by.activite && by.activite.state === 'ko') {
    const n = m.trainTrades ?? (num(h.trades) && h.trades < MIN_TRADES ? h.trades : tr.trades);
    evite = EN ? `Drawing a conclusion from ${n ?? '—'} trades: a few lucky trades can make the whole result.` : `Conclure sur ${n ?? '—'} trades : quelques trades chanceux peuvent faire tout le résultat.`;
  } else if (num(h.pnlPct) && h.pnlPct <= 0 && num(tr.pnlPct) && tr.pnlPct > 0) {
    evite = EN ? `Taking the training result (${pc(tr.pnlPct, true)} in ${tr.trades} trades) for an edge: on the period it never saw, the same rule made ${pc(h.pnlPct, true)}.`
      : `Prendre le résultat d’entraînement (${pc(tr.pnlPct, false)} en ${tr.trades} trades) pour un avantage : sur la période qu’elle n’avait jamais vue, la même règle a fait ${pc(h.pnlPct, false)}.`;
  } else if (num(h.pnlPct) && h.pnlPct <= 0) {
    evite = EN ? `Trusting a rule that made ${pc(h.pnlPct, true)} on the period it never saw.` : `Faire confiance à une règle qui a fait ${pc(h.pnlPct, false)} sur la période qu’elle n’avait jamais vue.`;
  } else if (by.detention && by.detention.state === 'ko') {
    evite = EN ? `Believing it beats the market: holding ${asset} made ${pc(h.buyHoldPct, true)} over the same period.` : `Croire qu’elle bat le marché : garder ${asset} faisait ${pc(h.buyHoldPct, false)} sur la même période.`;
  } else if (by.hasard && by.hasard.state === 'ko' && num(h.pnlPct) && num(h.buyHoldPct)) {
    evite = EN ? `Taking a lead of ${pts(h.pnlPct - h.buyHoldPct, true)} over holding for an edge: ${pTxt(spa.consistentPValuePct, true)} random markets out of 100 do as well.`
      : `Prendre une avance de ${pts(h.pnlPct - h.buyHoldPct, false)} sur la détention pour un avantage : ${pTxt(spa.consistentPValuePct, false)} marchés tirés au hasard sur 100 font aussi bien.`;
  } else {
    evite = EN ? 'Taking a good training result for a solid edge: once trials are counted, it stays under 95%.' : 'Prendre un bon résultat d’entraînement pour un avantage solide : une fois les essais comptés, il reste sous 95 %.';
  }
  return { tient, manque, suite, evite };
}

// ---------------------------------------------------------------- refus à l'import
// Un refus dit ce qui n'est pas lu, la ligne en cause et la correction la plus simple. Les textes du moteur sont en
// anglais : chaque élément est reconnu par motif ; un élément inconnu garde une phrase générale (le message du moteur
// reste en entier dans le détail et dans la demande pour l'IA).
const ITEM_RULES = [
  [/PINE_EXTERNAL_IMPORT/, {
    fr: ['Bibliothèque externe TradingView introuvable hors ligne ({fn}).', 'Intégrez le code de la fonction dans le script, ou auditez directement votre export TradingView sur /dossier. De TradingView/ta, le juge lit seulement tema, dema, ichimoku, stochRsi, aroon, ao, donchian et changePercent.'],
    en: ['External TradingView library cannot be fetched offline ({fn}).', 'Inline the helper function into your script, or audit your TradingView List of trades directly on /en/dossier. From TradingView/ta, the judge reads only tema, dema, ichimoku, stochRsi, aroon, ao, donchian and changePercent.'] }],
  // Lot juge-v71-durcissement (08/12/2026) : bibliothèque TradingView/ta restreinte aux fonctions reproduites, math.random refusé.
  [/PINE_UNSUPPORTED_TVTA_VERSION/, {
    fr: ['Version de la bibliothèque TradingView/ta inexistante ou absente ({fn}).', 'Écrivez une version publiée, de 1 à 14 (par exemple import TradingView/ta/7 as tvta), puis jugez à nouveau.'],
    en: ['TradingView/ta library version missing or not published ({fn}).', 'Write a published version, from 1 to 14 (for example import TradingView/ta/7 as tvta), then judge again.'] }],
  [/PINE_UNSUPPORTED_TVTA/, {
    fr: ['Fonction de la bibliothèque TradingView/ta que le juge ne lit pas ({fn}) : absente de la bibliothèque, absente de la version importée, ou dont le code n’est pas publié.', 'Copiez le code de la fonction dans le script, ou utilisez une fonction intégrée ta.*. De TradingView/ta, le juge lit seulement tema, dema, ichimoku, stochRsi (v3 et après), aroon (v4), ao (v5), donchian et changePercent (v7).'],
    en: ['A TradingView/ta library function the judge does not read ({fn}): not in the library, not in the imported version, or its code is not published.', 'Copy the function’s code into the script, or use a built-in ta.* function. From TradingView/ta, the judge reads only tema, dema, ichimoku, stochRsi (v3 on), aroon (v4), ao (v5), donchian and changePercent (v7).'] }],
  [/PINE_UNSUPPORTED_RANDOM/, {
    fr: ['math.random tire une suite que TradingView ne publie pas (une autre à chaque exécution sans graine) : un verdict sur un tirage au hasard ne se reproduit pas, le juge le refuse.', 'Remplacez le tirage au hasard par une règle sur les prix, puis jugez à nouveau.'],
    en: ['math.random draws a sequence TradingView does not publish (a new one at every run without a seed): a verdict on a random draw cannot be reproduced, so the judge refuses it.', 'Replace the random draw with a rule on prices, then judge again.'] }],
  [/PINE_DATA_TIMESTAMPS_ORDER/, {
    fr: ['Deux bougies à la même date, ou un retour en arrière dans les dates du fichier.', 'Triez le fichier par date, retirez les doublons, puis rechargez-le.'],
    en: ['Two candles at the same date, or a step back in time in the file’s dates.', 'Sort the file by date, remove the duplicates, then load it again.'] }],
  [/PINE_UNSUPPORTED_LAST_BAR_INDEX/, {
    fr: ['last_bar_index / last_bar_time lit la fin de la série (connaissance du futur) : le juge le refuse partout, même dans un affichage (plot, label, table).', 'Retirez last_bar_index / last_bar_time du script, affichages compris, pour juger la règle de façon causale.'],
    en: ['last_bar_index / last_bar_time reads the end of the dataset (future knowledge): the judge refuses it everywhere, even in a display (plot, label, table).', 'Remove last_bar_index / last_bar_time from the script, displays included, to judge the rule causally.'] }],
  [/PINE_NEGATIVE_LAG/, {
    fr: ['Décalage historique négatif (ex. close[-1]) : lecture directe du futur.', 'Utilisez un décalage positif ou nul (>= 0) pour garder une règle causale.'],
    en: ['Negative history offset (e.g. close[-1]): direct lookahead into the future.', 'Use a non-negative offset (>= 0) to keep the rule causal.'] }],
  [/PINE_RUNTIME_ERROR/, {
    fr: ['Le script a déclenché son propre runtime.error() sur cette unité de temps ({fn}).', 'Choisissez l’unité de temps attendue par le script (bouton ci-dessous s’il est proposé) ou commentez runtime.error().'],
    en: ['The script triggered its own runtime.error() on this timeframe ({fn}).', 'Switch to the timeframe the script expects (1-click button below when detected) or comment out runtime.error().'], fix: 'runtime_error' }],
  [/PINE_CERTIFIED_APPROX_REFUSED.*PINE_APPROX_TRAILING_STOP_OHLC/, {
    fr: ['Mode certifié : stop suiveur intrabarre en ticks (trail_points / trail_price / trail_offset) impossible à certifier sur bougies OHLC seules.', 'Remplacez-le par un stop fixe (stop = strategy.position_avg_price * (1 - p)), ou décochez « Mode certifié » pour une lecture approchée en mode libre.'],
    en: ['Certified mode: intra-bar tick trailing stop (trail_points / trail_price / trail_offset) cannot be certified from OHLC candles alone.', 'Replace it with a fixed stop (stop = strategy.position_avg_price * (1 - p)), or uncheck “Certified mode” for an approximate reading in free mode.'], fix: 'trail' }],
  [/PINE_CERTIFIED_APPROX_REFUSED.*PINE_APPROX_CALC_ON_ORDER_FILLS/, {
    fr: ['Mode certifié : calc_on_order_fills=true relance le script à l’intérieur de la bougie après chaque ordre, ce qui ne se certifie pas sur OHLC seules.', 'Retirez calc_on_order_fills=true de strategy(...), ou décochez « Mode certifié ».'],
    en: ['Certified mode: calc_on_order_fills=true re-runs the script intra-bar after each fill, which cannot be certified on OHLC bars alone.', 'Remove calc_on_order_fills=true from strategy(...), or uncheck “Certified mode”.'], fix: 'calc' }],
  [/PINE_CERTIFIED_APPROX_REFUSED.*PINE_APPROX_STRATEGY_RISK/, {
    fr: ['Mode certifié : une règle d’arrêt global strategy.risk.* n’est pas appliquée en mode certifié.', 'Retirez la ligne strategy.risk.*, ou décochez « Mode certifié ».'],
    en: ['Certified mode: a global halt rule strategy.risk.* is not enforced in certified mode.', 'Remove the strategy.risk.* line, or uncheck “Certified mode”.'], fix: 'risk' }],
  [/PINE_CERTIFIED_APPROX_REFUSED/, {
    fr: ['Mode certifié : votre script utilise une construction qui demanderait une lecture approchée ({fn}), refusée en mode certifié.', 'Retirez ou remplacez cette construction pour un verdict certifié, décochez « Mode certifié » pour une lecture en mode libre (signalée comme approchée), ou auditez votre export TradingView sur /dossier.'],
    en: ['Certified mode: your script uses a construct that would require an approximate reading ({fn}), which is refused in certified mode.', 'Remove or replace that construct for a certified verdict, uncheck “Certified mode” for a free-mode reading (flagged as approximate), or audit your TradingView export on /en/dossier.'] }],
  [/Unsupported array method `array\.percentrank`/, {
    fr: ['array.percentrank n’est pas reproduit : la convention exacte de TradingView en cas d’ex-æquo sur un tableau n’est pas publiée.', 'Écrivez le comptage explicitement avec une boucle for sur le tableau (ex. count <= cible), ou auditez votre export TradingView sur /dossier.'],
    en: ['array.percentrank is not reproduced: TradingView’s exact tie-handling convention on arrays is not published.', 'Write the rank count explicitly with a for loop over the array (e.g. count <= target), or audit your TradingView export on /en/dossier.'] }],
  [/PINE_UNSUPPORTED_CALL|Unsupported array method/, {
    fr: ['Une fonction ou méthode Pine n’est pas encore portée : {fn}.', 'Remplacez cet appel par un équivalent standard (ou auditez directement l’export TradingView sur /dossier).'],
    en: ['A Pine function or method is not supported yet: {fn}.', 'Replace that call with a standard equivalent (or audit your TradingView List of trades directly on /en/dossier).'] }],
  [/Pine (?:parse|syntax) error|^Line \d+:/, {
    fr: ['Erreur de syntaxe Pine sur cette ligne ({fn}) : écriture absente de Pine Script (ex. elif / « : » Python, commentaire /* … */ sur plusieurs lignes, ou parenthèse incomplète).', 'Corrigez la syntaxe Pine de la ligne indiquée (utilisez // pour les commentaires, else if sans « : »), ou cliquez sur le bouton du débogueur Pine.'],
    en: ['Pine syntax error on this line ({fn}): non-Pine syntax (e.g. Python elif / “:”, multi-line /* … */ comment, or unclosed bracket).', 'Fix the Pine syntax on the indicated line (use // for comments, else if without “:”), or use the Pine debugger button.'] }],
  [/PINE_AI_NO_CODE_BLOCK/, {
    fr: ['Ce texte ne contient pas de bloc de code Pine complet (strategy(...) ou indicator(...)).', 'Collez le code complet depuis //@version=5 jusqu’à la dernière ligne.'],
    en: ['This text contains no complete Pine code block (strategy(...) or indicator(...)).', 'Paste the complete code from //@version=5 to the last line.'] }],
  [/calc_on_order_fills\s*=\s*true/, {
    fr: ['calc_on_order_fills=true dans la déclaration : TradingView rejoue le script après chaque ordre, et cette lecture n’est pas encore comparée à TradingView.', 'Retirez calc_on_order_fills=true de la déclaration. Le script n’est alors plus exactement le vôtre : comparez la nouvelle version dans TradingView.'],
    en: ['calc_on_order_fills=true in the declaration: TradingView runs the script again after each fill, and this reading is not yet compared with TradingView.', 'Remove calc_on_order_fills=true from the declaration. The script is then no longer exactly yours: compare the new version in TradingView.'], fix: 'calc' }],
  [/not Pine statements|Markdown code block/, {
    fr: ['Du texte autour du code n’est pas du Pine (explications, balises ```).', 'Collez seulement le code, de //@version=5 à sa dernière ligne.'],
    en: ['Text around the code is not Pine (explanations, ``` fences).', 'Paste only the code, from //@version=5 to its last line.'], fix: 'texte' }],
  [/tick trailing stop|trail_points|trail_offset|trail_price|PINE_TRAILING_STOP_UNSUPPORTED/, {
    fr: ['Stop suiveur en ticks de TradingView (trail_points, trail_offset) : il bouge à l’intérieur de la bougie.', 'Remplacez-le par un stop figé à l’entrée (stop = strategy.position_avg_price * (1 - p)), ou par un stop qui ne fait que se resserrer (math.max).'],
    en: ['TradingView tick trailing stop (trail_points, trail_offset): it moves inside the bar.', 'Replace it with a stop frozen at entry (stop = strategy.position_avg_price * (1 - p)), or with a stop that only tightens (math.max).'], fix: 'trail' }],
  [/moves freely while the position is open|can loosen/, {
    fr: ['Un stop qui bouge pendant la position et peut reculer.', 'Faites-le seulement se resserrer : pour un long, stop := math.max(stop, nouveau_niveau).'],
    en: ['A stop that moves while the position is open and can move back.', 'Make it only tighten: for a long, stop := math.max(stop, new_level).'] }],
  [/computed again on every bar while the position is open/, {
    fr: ['Un niveau limit= recalculé à chaque bougie pendant la position.', 'Figez-le à l’entrée (une variable var posée à côté de strategy.entry), ou calculez-le depuis strategy.position_avg_price.'],
    en: ['A limit= level computed again on every bar while the position is open.', 'Freeze it at entry (a var set next to strategy.entry), or compute it from strategy.position_avg_price.'] }],
  [/ta\.[a-z_]+\(\) is not carried/, {
    fr: ['Un indicateur du script n’est pas encore lu par le juge : {ta}.', 'Pas de correction mécanique : remplacez-le par un indicateur de la liste acceptée (la demande pour votre IA la donne).'],
    en: ['An indicator of the script is not read by the judge yet: {ta}.', 'No mechanical fix: replace it with an indicator from the accepted list (the request for your AI gives it).'] }],
  [/runtime\.error/, {
    fr: ['runtime.error() peut arrêter le script sur ces bougies.', 'Retirez le bloc qui appelle runtime.error() s’il ne sert pas au backtest.'],
    en: ['runtime.error() can stop the script on these bars.', 'Remove the block that calls runtime.error() if the backtest does not need it.'], fix: 'runtime_error' }],
  [/quantity risks a share of equity on a distance that is not the stop/, {
    fr: ['La quantité risque une part du capital sur une distance qui n’est pas le stop de cette entrée.', 'Calculez la quantité avec la même distance que le stop de l’entrée.'],
    en: ['The quantity risks a share of equity on a distance that is not this entry’s stop.', 'Size the quantity with the same distance as the entry’s stop.'] }],
  [/close of the long position can be true on the same bar|close of the short position can be true on the same bar|entry and a close can fire on the same bar|PINE_ENTRY_AND_CLOSE_SAME_BAR/, {
    fr: ['L’entrée et la sortie peuvent être vraies sur la même bougie : TradingView et le juge ne feraient pas les mêmes trades.', 'Écrivez deux conditions qui s’excluent : ajoutez « and not (condition de sortie) » à l’entrée, ou une attente après la sortie.'],
    en: ['The entry and the exit can both be true on the same bar: TradingView and the judge would make different trades.', 'Write two conditions that exclude each other: add “and not (exit condition)” to the entry, or a wait after the exit.'] }],
  [/PINE_ENTRY_SIGNAL_REASSIGNED|feeds an entry and is changed/, {
    fr: ['Une variable qui commande l’entrée est modifiée plus loin dans le script.', 'Écrivez la condition finale en une seule affectation, par exemple signal = condition1 and condition2.'],
    en: ['A variable that drives the entry is changed later in the script.', 'Write the final condition in one assignment, for example signal = condition1 and condition2.'], fix: 'signal_reassigned' }],
  [/no entry can fire with the default inputs/, {
    fr: ['Avec les valeurs par défaut des input, aucune entrée ne peut se déclencher sur ces bougies.', 'Vérifiez les valeurs par défaut des input (une option désactivée, un filtre impossible) : le juge prend celles du script.'],
    en: ['With the default input values, no entry can fire on these bars.', 'Check the default input values (a switched-off option, an impossible filter): the judge uses the script’s defaults.'] }],
  [/unexpected Op\("<"\)|the character `/, {
    fr: ['Des caractères qui ne sont pas du Pine (balises HTML, guillemets typographiques) sont dans le texte.', 'Collez le code brut depuis l’éditeur Pine ou depuis le bloc de code de votre IA, sans mise en forme.'],
    en: ['Characters that are not Pine (HTML tags, typographic quotes) are in the text.', 'Paste the raw code from the Pine editor or from your AI’s code block, without formatting.'] }],
  [/strategy\.exit is called neither next to its entry nor only while the position is open|strategy\.exit is called next to an entry that can fire again/, {
    fr: ['strategy.exit est appelé à un endroit où TradingView peut déplacer ses niveaux.', 'Appelez strategy.exit juste à côté de son strategy.entry, ou seulement quand la position est ouverte (if strategy.position_size > 0).'],
    en: ['strategy.exit is called where TradingView can move its levels.', 'Call strategy.exit right next to its strategy.entry, or only while the position is open (if strategy.position_size > 0).'] }],
  [/strategy\.risk\./, {
    fr: ['Une règle strategy.risk.* (perte maximale, drawdown maximal) n’est pas reprise.', 'Retirez la ligne strategy.risk.* : le juge mesure la baisse maximale sans couper la stratégie.'],
    en: ['A strategy.risk.* rule (maximum loss, maximum drawdown) is not carried.', 'Remove the strategy.risk.* line: the judge measures the drawdown without stopping the strategy.'], fix: 'risk' }],
  [/a quantity that is not a share of strategy\.equity/, {
    fr: ['Une quantité qui n’est pas une part du capital.', 'Donnez la taille dans la déclaration (default_qty_type=strategy.percent_of_equity) et retirez qty= de l’entrée.'],
    en: ['A quantity that is not a share of equity.', 'Set the size in the declaration (default_qty_type=strategy.percent_of_equity) and remove qty= from the entry.'], fix: 'entry_qty' }],
  [/changes while the position is open: `limit=` would move/, {
    fr: ['L’objectif (limit=) change pendant que la position est ouverte.', 'Figez-le à l’entrée (une variable var posée à côté de strategy.entry), ou calculez-le depuis strategy.position_avg_price.'],
    en: ['The target (limit=) changes while the position is open.', 'Freeze it at entry (a var set next to strategy.entry), or compute it from strategy.position_avg_price.'] }],
  [/strategy\.opentrades\.[a-z_]+\(\) is not carried/, {
    fr: ['La sortie lit strategy.opentrades (par exemple la barre d’entrée), que le juge ne reprend pas.', 'Pour une sortie après N barres, gardez la barre d’entrée dans une variable var posée à côté de strategy.entry.'],
    en: ['The exit reads strategy.opentrades (for example the entry bar), which the judge does not carry.', 'For an exit after N bars, keep the entry bar in a var set next to strategy.entry.'] }],
  [/slippage in ticks/, {
    fr: ['Le slippage déclaré dépasse ce que le juge compte en frais.', 'Mettez slippage=1 au plus, ou comptez-le dans commission_value.'],
    en: ['The declared slippage is more than the judge counts as fees.', 'Set slippage=1 at most, or count it in commission_value.'], fix: 'slippage' }],
  [/PINE_TIMEFRAME_CONTEXT|chart timeframe state/, {
    fr: ['Le script change de comportement selon l’unité du graphique.', 'Choisissez une unité et retirez la branche qui lit l’unité du graphique.'],
    en: ['The script behaves differently depending on the chart timeframe.', 'Pick one timeframe and remove the branch that reads the chart timeframe.'] }],
  [/PINE_FUNCTION_COMPLEX/, {
    fr: ['Une fonction du script est trop longue pour être reprise.', 'Écrivez-la en une seule expression.'],
    en: ['A function of the script is too long to be carried.', 'Write it as a single expression.'] }],
  [/PINE_QTY_TYPE_NOT_PRESERVED|strategy\.fixed|strategy\.cash/, {
    fr: ['Quantité fixe ou en cash dans la déclaration.', 'Mettez default_qty_type=strategy.percent_of_equity, default_qty_value=100 : mêmes signaux, rendements rapportés au capital.'],
    en: ['Fixed or cash quantity in the declaration.', 'Set default_qty_type=strategy.percent_of_equity, default_qty_value=100: same signals, returns relative to equity.'], fix: 'qty' }],
  [/PINE_ENTRY_ARGUMENT_NOT_PRESERVED/, {
    fr: ['L’entrée précise une quantité, un prix limite ou un stop (qty=, limit=, stop=).', 'Entrée au marché seulement : strategy.entry("L", strategy.long), la taille venant de la déclaration.'],
    en: ['The entry sets a quantity, a limit price or a stop (qty=, limit=, stop=).', 'Market entry only: strategy.entry("L", strategy.long), the size coming from the declaration.'], fix: 'entry_qty' }],
  [/PINE_TIME_FILTER_DROPPED/, {
    fr: ['Un filtre d’heure ou de session n’est pas repris.', 'Retirez le filtre de session ; une fenêtre de dates time >= timestamp(...) passe.'],
    en: ['A time or session filter is not carried.', 'Remove the session filter; a date window time >= timestamp(...) passes.'] }],
  [/PINE_SLIPPAGE_NOT_PRESERVED/, {
    fr: ['Le slippage déclaré dépasse ce que le juge compte en frais.', 'Mettez slippage=1 au plus, ou comptez-le dans commission_value.'],
    en: ['The declared slippage is more than the judge counts as fees.', 'Set slippage=1 at most, or count it in commission_value.'], fix: 'slippage' }],
  [/PINE_NOT_NOT_PRESERVED/, {
    fr: ['Une négation (not …) dans la condition d’entrée n’est pas reprise.', 'Écrivez la condition sans not (par exemple close >= x au lieu de not (close < x)) ; un « not na(x) » peut souvent être retiré.'],
    en: ['A negation (not …) in the entry condition is not carried.', 'Write the condition without not (for example close >= x instead of not (close < x)); a “not na(x)” can often be removed.'] }],
  [/PINE_CROSS_READ_AS_STATE/, {
    fr: ['Un croisement serait lu comme un état durable.', 'Écrivez le croisement avec ta.crossover(a, b) sur des moyennes nommées (une variable par moyenne).'],
    en: ['A crossing would be read as a lasting state.', 'Write the crossing with ta.crossover(a, b) on named averages (one variable per average).'] }],
  [/PINE_EXIT_DROPPED|PINE_EXIT_LEVELS_NOT_PRESERVED|PINE_EXIT_NOT_IN_SOURCE/, {
    fr: ['Le stop ou l’objectif de strategy.exit n’est pas repris.', 'Stop et objectif en pourcentage du prix d’entrée : strategy.exit("X", stop = strategy.position_avg_price * (1 - p), limit = strategy.position_avg_price * (1 + q)).'],
    en: ['The stop or target of strategy.exit is not carried.', 'Stop and target in percent of the entry price: strategy.exit("X", stop = strategy.position_avg_price * (1 - p), limit = strategy.position_avg_price * (1 + q)).'] }],
  [/PINE_CLOSE_NOT_PRESERVED/, {
    fr: ['La condition d’un strategy.close n’est pas reprise.', 'Écrivez la sortie avec des indicateurs de la liste acceptée, en une seule condition.'],
    en: ['The condition of a strategy.close is not carried.', 'Write the exit with indicators from the accepted list, as one condition.'] }],
  [/PINE_CONDITION_DROPPED/, {
    fr: ['Une partie de la condition d’entrée serait perdue.', 'C’est souvent la conséquence d’un autre élément de cette liste : corrigez-les d’abord.'],
    en: ['Part of the entry condition would be lost.', 'It is often a consequence of another item in this list: fix those first.'] }],
  [/PINE_SHORT_ENTRY_INVENTED|PINE_LONG_ENTRY_NOT_PRESERVED|PINE_SHORT_ENTRY_NOT_PRESERVED/, {
    fr: ['Le sens d’une entrée (long ou short) ne serait pas repris.', 'C’est souvent la conséquence d’un autre élément de cette liste : corrigez-les d’abord.'],
    en: ['The side of an entry (long or short) would not be carried.', 'It is often a consequence of another item in this list: fix those first.'] }],
  [/PINE_(ARRAY|MATRIX|MAP)_RUNTIME/, {
    fr: ['Tableaux, matrices ou maps.', 'Pas de correction mécanique : le juge ne les rejoue pas.'],
    en: ['Arrays, matrices or maps.', 'No mechanical fix: the judge does not replay them.'] }],
  [/PINE_LOOP_RUNTIME/, {
    fr: ['Une boucle (for, while).', 'Pas de correction mécanique : le juge ne la rejoue pas.'],
    en: ['A loop (for, while).', 'No mechanical fix: the judge does not replay it.'] }],
  [/PINE_DATA_REQUIRED|PINE_SECURITY|request\.security/, {
    fr: ['request.security sur des données que le juge n’a pas (autre symbole, unité plus courte, ou bougie en cours).', 'Lisez seulement une unité plus longue du même marché, avec chaque valeur décalée d’au moins [1] si lookahead_on.'],
    en: ['request.security on data the judge does not have (another symbol, a shorter timeframe, or the bar in progress).', 'Read only a longer timeframe of the same market, with every value offset by at least [1] if lookahead_on.'] }],
];
const ITEM_DEFAULT = {
  fr: ['Une construction du script n’est pas reprise telle quelle.', 'Le message du moteur, dans le détail, la nomme ; la demande pour votre IA le reprend en entier.'],
  en: ['A construct of the script is not carried as written.', 'The engine message, in the detail, names it; the request for your AI includes it in full.'],
};

function lineOf(text) {
  const m = /^line (\d+):/i.exec(text) || /\bat line (\d+)\b/i.exec(text) || /\bchanged at line (\d+)\b/i.exec(text);
  return m ? parseInt(m[1], 10) : null;
}

// Découpe le message du moteur en éléments : la liste du lecteur des scripts entiers « (1) … ; (2) … », puis les codes
// du lecteur ligne à ligne « PINE_X … at line N: … | … » ainsi que les diagnostics directs de sa-pine-vm.
export function refusalItems(raw) {
  const text = String(raw || '').replace(/^ArenaScript parse error: /, '');
  const items = [];
  const cut = text.indexOf(' The line-by-line reader: ');
  const whole = cut >= 0 ? text.slice(0, cut) : text;
  const lbl = cut >= 0 ? text.slice(cut + 26) : '';
  if (/PINE_AI_SHAPE_NOT_CARRIED|PINE_AI_APPROXIMATION_CERTIFIED/.test(whole) && /\(1\) /.test(whole)) {
    const list = whole.slice(whole.indexOf('(1) '));
    for (const part of list.split(/;?\s*\(\d+\) /).map((s) => s.trim()).filter(Boolean)) items.push({ src: part.replace(/\.$/, ''), line: lineOf(part) });
  }
  const lblParts = (lbl || (items.length ? '' : text)).split(' | ').map((s) => s.trim()).filter((s) => /PINE_[A-Z0-9_]+|Pine (?:parse|syntax) error|^Line \d+:|Unsupported array method/i.test(s));
  for (const part of lblParts) items.push({ src: part, line: lineOf(part), secondary: items.length > 0 });
  return items;
}

function ruleFor(src) {
  for (const [re, t] of ITEM_RULES) if (re.test(src)) return t;
  return null;
}

// Aide pour un refus : éléments traduits (au plus 6, sans doublon), ligne du script, correction, et une correction
// mécanique quand il y en a une.
export function aideRefus(raw, pine, EN) {
  const lang = EN ? 'en' : 'fr';
  const lines = String(pine || '').split('\n');
  const out = [], seen = new Set();
  let fixKinds = new Set();
  const items = refusalItems(raw);
  // Ordre : la liste du lecteur des scripts entiers, puis le lecteur ligne à ligne (souvent des conséquences).
  for (const it of items) {
    const rule = ruleFor(it.src);
    const t = rule ? rule[lang] : ITEM_DEFAULT[lang];
    if (rule && rule.fix) fixKinds.add(rule.fix);
    const ta = (/(ta\.[a-z_]+)\(\)/.exec(it.src) || [])[1] || '';
    const fnMatch = /`([^`]+)`/.exec(it.src) || /PINE_RUNTIME_ERROR[^:]*:\s*(.+)$/.exec(it.src) || /Pine (?:parse|syntax) error[^:]*:\s*(.+)$/i.exec(it.src) || /^Line \d+:\s*(.+)$/i.exec(it.src);
    const fn = fnMatch ? fnMatch[1].trim().slice(0, 90) : (ta || '—');
    const quoi = t[0].replace('{ta}', ta).replace('{fn}', fn);
    const key = quoi + '|' + (it.line || '');
    if (seen.has(key)) continue;
    seen.add(key);
    // Sans numéro de ligne dans le message, la ligne est retrouvée par un mot sûr (déclaration, trail_, runtime.error).
    let line = it.line;
    if (!line) {
      const tok = (/(calc_on_order_fills|trail_points|trail_offset|trail_price|runtime\.error|default_qty_type)/.exec(it.src) || [])[1];
      if (tok) { const i = lines.findIndex((l) => l.includes(tok)); if (i >= 0) line = i + 1; }
    }
    const lt = line && lines[line - 1] != null ? lines[line - 1].trim().slice(0, 140) : '';
    out.push({ ligne: line, texteLigne: lt, quoi, correction: t[1], secondaire: !!it.secondary });
  }
  // Message général du lecteur ligne à ligne, sans code : pas de script complet, ou règle d'entrée non reconnue.
  const generic = /Pine import currently requires/.test(String(raw || ''));
  if (!out.length) {
    const code = lines.filter((l) => /^\s*(\/\/@version|strategy\s*\(|if\s|[A-Za-z_][\w]*\s*=|strategy\.)/.test(l)).length;
    if (generic && code < 4) {
      out.push({ ligne: null, texteLigne: '', quoi: EN ? 'This text holds no complete Pine script: the answer describes the strategy without giving all its code.' : 'Ce texte ne contient pas de script Pine complet : la réponse décrit la stratégie sans donner tout son code.',
        correction: EN ? 'Ask your AI for the complete file, from //@version=5 to its last line, and paste it here.' : 'Demandez à votre IA le fichier complet, de //@version=5 à sa dernière ligne, et collez-le ici.' });
    } else if (generic) {
      out.push({ ligne: null, texteLigne: '', quoi: EN ? 'The judge does not recognise how the entry rule is written.' : 'Le juge ne reconnaît pas la façon dont la règle d’entrée est écrite.',
        correction: EN ? 'Write the entry with an indicator from the accepted list (averages, RSI, MACD, Bollinger…) and ta.crossover or ta.crossunder.' : 'Écrivez l’entrée avec un indicateur de la liste acceptée (moyennes, RSI, MACD, Bollinger…) et ta.crossover ou ta.crossunder.' });
    } else {
      out.push({ ligne: null, texteLigne: '', quoi: ITEM_DEFAULT[lang][0], correction: ITEM_DEFAULT[lang][1] });
    }
  }
  if (detecterPineV4(pine)) {
    fixKinds.add('pine_v4');
    const v4LineIdx = lines.findIndex((l) => /^\s*\/\/@version\s*=\s*4\b/.test(l) || /^\s*study\s*\(/.test(l));
    const v4Line = v4LineIdx >= 0 ? v4LineIdx + 1 : null;
    out.unshift({
      ligne: v4Line,
      texteLigne: v4Line ? lines[v4Line - 1].trim().slice(0, 140) : '',
      quoi: EN ? 'Legacy Pine v4 syntax detected (//@version=4 or unprefixed calls such as ema(), rsi(), crossover()).' : 'Syntaxe Pine v4 ancienne détectée (//@version=4 ou appels sans préfixe comme ema(), rsi(), crossover()).',
      correction: EN ? 'Upgrade to //@version=5 and prefix indicators with ta. / math. / request.security() (1-click fix below).' : 'Passez en //@version=5 et préfixez les indicateurs avec ta. / math. / request.security() (correction en 1 clic ci-dessous).',
      secondaire: false,
    });
  }
  const principaux = out.filter((o) => !o.secondaire);
  const liste = (principaux.length ? principaux : out).slice(0, 6);
  const reste = out.length - liste.length;
  const fix = correctionMecanique(pine, fixKinds, EN);
  return { items: liste, reste, fix };
}

const V4_TA_FUNCS = new Set(['ema', 'sma', 'rma', 'wma', 'vwma', 'rsi', 'atr', 'tr', 'macd', 'crossover', 'crossunder', 'highest', 'lowest', 'stdev', 'stoch', 'cci', 'mfi', 'bb', 'dmi', 'supertrend', 'pivothigh', 'pivotlow', 'sar', 'vwap', 'change', 'roc', 'mom', 'valuewhen', 'barssince', 'cum']);
const V4_MATH_FUNCS = new Set(['abs', 'max', 'min', 'round', 'floor', 'ceil', 'sqrt', 'pow', 'log', 'sign']);

function rewriteV4Line(line) {
  let out = '';
  let i = 0;
  const n = line.length;
  // Ne pas réécrire une déclaration de fonction utilisateur « nom(...) => »
  const fnDefMatch = /^\s*([A-Za-z_]\w*)\s*\([^)]*\)\s*=>/.exec(line);
  const fnDefName = fnDefMatch ? fnDefMatch[1] : null;
  while (i < n) {
    const ch = line[i];
    if (ch === '/' && line[i + 1] === '/') {
      out += line.slice(i);
      break;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      while (j < n && line[j] !== q) {
        if (line[j] === '\\' && j + 1 < n) j += 2;
        else j++;
      }
      out += line.slice(i, Math.min(n, j + 1));
      i = Math.min(n, j + 1);
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < n && /\w/.test(line[j])) j++;
      const word = line.slice(i, j);
      const prev = i > 0 ? line[i - 1] : '';
      let k = j;
      while (k < n && (line[k] === ' ' || line[k] === '\t')) k++;
      const isCall = k < n && line[k] === '(';
      if (isCall && prev !== '.' && word !== fnDefName) {
        if (word === 'study') {
          out += 'indicator';
        } else if (word === 'security') {
          out += 'request.security';
        } else if (V4_TA_FUNCS.has(word)) {
          out += 'ta.' + word;
        } else if (V4_MATH_FUNCS.has(word)) {
          out += 'math.' + word;
        } else {
          out += word;
        }
      } else {
        out += word;
      }
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function migrerPineV4(src) {
  let s = String(src || '');
  const hasV4Header = /^\s*\/\/@version\s*=\s*4\b/m.test(s);
  const hasStudy = /^\s*study\s*\(/m.test(s);
  const lines = s.replace(/\r\n?/g, '\n').split('\n');
  let changed = false;
  const out = lines.map((line) => {
    if (/^\s*\/\/@version\s*=\s*4\b/.test(line)) {
      changed = true;
      return line.replace(/\/\/@version\s*=\s*4\b/, '//@version=5');
    }
    const rw = rewriteV4Line(line);
    if (rw !== line) changed = true;
    return rw;
  });
  if (!changed && !hasV4Header && !hasStudy) return s;
  return out.join('\n');
}

export function detecterPineV4(src) {
  const s = String(src || '');
  if (!s.trim()) return false;
  if (/^\s*\/\/@version\s*=\s*4\b/m.test(s) || /^\s*study\s*\(/m.test(s)) return true;
  return migrerPineV4(s) !== s;
}

function stripQtyArgFromCall(argsStr) {
  const idx = argsStr.search(/\bqty\s*=/);
  if (idx < 0) return null;
  let end = idx;
  let depth = 0;
  let quote = '';
  while (end < argsStr.length) {
    const c = argsStr[end];
    if (quote) {
      if (c === '\\') { end += 2; continue; }
      if (c === quote) quote = '';
    } else {
      if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') { if (depth === 0) break; depth--; }
      else if (c === ',' && depth === 0) break;
    }
    end++;
  }
  let before = argsStr.slice(0, idx);
  let after = argsStr.slice(end);
  if (after.startsWith(',')) {
    after = after.slice(1).replace(/^\s*/, '');
    return (before + after).replace(/,\s*$/, '').trim();
  }
  before = before.replace(/,\s*$/, '');
  return (before + after).trim();
}

function fixEntryQty(src) {
  let changed = false;
  let s = src.replace(/strategy\.entry\s*\(([^\n]+)\)/g, (full, args) => {
    if (!/\bqty\s*=/.test(args)) return full;
    // Cherche la dernière parenthèse fermante correspondant au strategy.entry sur la ligne
    const cleaned = stripQtyArgFromCall(args);
    if (cleaned === null || cleaned === args) return full;
    changed = true;
    return `strategy.entry(${cleaned})`;
  });
  if (!changed) return src;
  if (!/default_qty_type\s*=\s*strategy\.percent_of_equity/.test(s)) {
    if (/default_qty_type\s*=\s*strategy\.(fixed|cash)/.test(s)) {
      s = s.replace(/default_qty_type\s*=\s*strategy\.(fixed|cash)/, 'default_qty_type=strategy.percent_of_equity');
    } else {
      s = s.replace(/(strategy\s*\([^\n)]*)\)/, '$1, default_qty_type=strategy.percent_of_equity, default_qty_value=100)');
    }
  }
  if (!/default_qty_value\s*=/.test(s)) {
    s = s.replace(/default_qty_type\s*=\s*strategy\.percent_of_equity/, 'default_qty_type=strategy.percent_of_equity, default_qty_value=100');
  }
  return s;
}

function fixSignalReassigned(src) {
  let s = src.replace(/\r\n?/g, '\n');
  // 1) var [bool] X = false \n X := <EXPR>  ->  X = <EXPR>
  s = s.replace(/^([ \t]*)var\s+(?:bool\s+)?([A-Za-z_]\w*)\s*=\s*false[ \t]*\n\1\2\s*:=\s*([^\n]+)$/gm, '$1$2 = $3');
  // 2) [var] [bool] X = false \n if <COND> \n     X := true  ->  X = (<COND>)
  s = s.replace(/^([ \t]*)(?:var\s+)?(?:bool\s+)?([A-Za-z_]\w*)\s*=\s*false[ \t]*\n\1if[ \t]+([^\n]+?)[ \t]*\n\1[ \t]+\2\s*:=\s*true[ \t]*$/gm, '$1$2 = ($3)');
  // 3) [bool] X = <EXPR> \n if <COND> \n     X := false  ->  X = (<EXPR>) and not (<COND>)
  s = s.replace(/^([ \t]*)(?:bool\s+)?([A-Za-z_]\w*)\s*=\s*([^\n]+?)[ \t]*\n\1if[ \t]+([^\n]+?)[ \t]*\n\1[ \t]+\2\s*:=\s*false[ \t]*$/gm, '$1$2 = ($3) and not ($4)');
  // 4) [bool] X = <EXPR> \n X := X and <COND>  ->  X = (<EXPR>) and (<COND>)
  s = s.replace(/^([ \t]*)(?:bool\s+)?([A-Za-z_]\w*)\s*=\s*([^\n]+?)[ \t]*\n\1\2\s*:=\s*\2\s+and\s+([^\n]+?)[ \t]*$/gm, '$1$2 = ($3) and ($4)');
  return s;
}

// Corrections mécaniques : la nouvelle version est montrée avant d'être jugée. Elles ne touchent ni aux conditions ni
// aux niveaux : texte autour du code, migration Pine v4->v5, calc_on_order_fills=true, quantité fixe ou en cash,
// réaffectation simple de signal d'entrée.
export function correctionMecanique(pine, kinds, EN) {
  if (!pine || !kinds || !kinds.size) return null;
  let s = String(pine);
  const notes = [];
  // Lot juge-pont-versions (08/12/2026) : genre de chaque correction appliquée (même ordre que notes), pour que la page
  // distingue les corrections syntaxiques (texte, pine_v4) de celles qui changent le comportement du script.
  const appliques = [];
  const noter = (k, t) => { notes.push(t); appliques.push(k); };
  if (kinds.has('texte')) {
    const t = nettoyerTexte(s);
    if (t && t !== s) { s = t; noter('texte', EN ? 'text around the code removed' : 'texte autour du code retiré'); }
  }
  if (kinds.has('pine_v4')) {
    const t = migrerPineV4(s);
    if (t && t !== s) {
      s = t;
      noter('pine_v4', EN ? 'Pine v4 upgraded to v5 (//@version=5, ta./math./request. prefixes added)' : 'Pine v4 converti en v5 (//@version=5, préfixes ta./math./request. ajoutés)');
    }
  }
  if (kinds.has('calc')) {
    const t = s.replace(/,\s*calc_on_order_fills\s*=\s*true/g, '').replace(/calc_on_order_fills\s*=\s*true\s*,\s*/g, '');
    if (t !== s) { s = t; noter('calc', EN ? 'calc_on_order_fills=true removed (TradingView will then make its trades without re-running after each fill)' : 'calc_on_order_fills=true retiré (TradingView fera alors ses trades sans rejouer le script après chaque ordre)'); }
  }
  if (kinds.has('qty')) {
    const t = s.replace(/default_qty_type\s*=\s*strategy\.(fixed|cash)/, 'default_qty_type=strategy.percent_of_equity').replace(/(default_qty_type\s*=\s*strategy\.percent_of_equity[^\n]*?default_qty_value\s*=\s*)[0-9.]+/, '$1100');
    if (t !== s) {
      // Sans default_qty_value, TradingView prend 1 : on pose 100 % dans la déclaration.
      s = /default_qty_value\s*=/.test(t) ? t : t.replace(/default_qty_type\s*=\s*strategy\.percent_of_equity/, 'default_qty_type=strategy.percent_of_equity, default_qty_value=100');
      noter('qty', EN ? 'quantity set to 100% of equity (same signals, returns relative to equity)' : 'quantité mise à 100 % du capital (mêmes signaux, rendements rapportés au capital)');
    }
  }
  if (kinds.has('entry_qty')) {
    const t = fixEntryQty(s);
    if (t !== s) {
      s = t;
      noter('entry_qty', EN ? 'qty= removed from strategy.entry() and 100% of equity set in strategy()' : 'qty= retiré de strategy.entry() et taille fixée à 100 % du capital dans strategy()');
    }
  }
  if (kinds.has('signal_reassigned')) {
    const t = fixSignalReassigned(s);
    if (t !== s) {
      s = t;
      noter('signal_reassigned', EN ? 'reassigned entry signal rewritten as a single boolean assignment' : 'signal d’entrée réaffecté réécrit en une seule affectation booléenne');
    }
  }
  if (kinds.has('slippage')) {
    const t = s.replace(/\bslippage\s*=\s*\d+/g, 'slippage=1');
    if (t !== s) {
      s = t;
      noter('slippage', EN ? 'slippage set to 1 tick (count any extra slippage in commission_value)' : 'slippage ramené à 1 tick (comptez l’écart éventuel dans commission_value)');
    }
  }
  if (kinds.has('risk')) {
    const t = s.replace(/^([ \t]*)(strategy\.risk\.[A-Za-z_][\w]*\s*\([^\n]*\))/gm, '$1// [sa-judge] $2');
    if (t !== s) {
      s = t;
      noter('risk', EN ? 'strategy.risk.* line commented out (the judge measures max drawdown without halting the rule)' : 'ligne strategy.risk.* commentée (le juge mesure la baisse maximale sans couper la règle)');
    }
  }
  if (kinds.has('runtime_error')) {
    const t = s.replace(/^([ \t]*)(runtime\.error\s*\([^\n]*\))/gm, '$1// [sa-judge] $2');
    if (t !== s) {
      s = t;
      noter('runtime_error', EN ? 'runtime.error() call commented out for backtesting' : 'appel runtime.error() commenté pour le backtest');
    }
  }
  if (kinds.has('trail')) {
    let changed = false;
    const t = s.replace(/strategy\.exit\s*\(([^)\n]+)\)/g, (full, args) => {
      if (!/\btrail_(?:points|offset|price)\s*=/.test(args)) return full;
      let cleaned = args
        .replace(/,\s*trail_(?:points|offset|price)\s*=\s*[^,)]+/g, '')
        .replace(/\btrail_(?:points|offset|price)\s*=\s*[^,)]+\s*,\s*/g, '')
        .replace(/\btrail_(?:points|offset|price)\s*=\s*[^,)]+/g, '')
        .trim();
      if (!/\b(?:stop|limit|loss|profit)\s*=/.test(cleaned)) {
        cleaned = cleaned + (cleaned.endsWith(',') ? ' ' : ', ') + 'stop=strategy.position_avg_price * 0.96';
      }
      changed = true;
      return `strategy.exit(${cleaned})`;
    });
    if (changed && t !== s) {
      s = t;
      noter('trail', EN ? 'tick trailing stop replaced by an explicit 4% fixed stop for a first verdict (adjust in the editor)' : 'stop suiveur en ticks remplacé par un stop fixe à 4 % pour un premier verdict (ajustable dans l’éditeur)');
    }
  }
  if (!notes.length || s === pine) return null;
  const nonTexte = ['pine_v4', 'calc', 'qty', 'entry_qty', 'signal_reassigned', 'slippage', 'risk', 'runtime_error', 'trail'].some((k) => kinds.has(k));
  return { pine: s, notes, kinds: appliques, memeScript: notes.length === 1 && kinds.has('texte') && !nonTexte };
}

// Garde le code : à partir de la ligne //@version (ou de la première ligne strategy(), sans les balises ``` ni les
// lignes de prose qui suivent la dernière ligne de code.
export function nettoyerTexte(text) {
  let lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let start = lines.findIndex((l) => /^\s*\/\/@version/.test(l));
  if (start < 0) start = lines.findIndex((l) => /^\s*(indicator|strategy)\s*\(/.test(l));
  if (start < 0) return null;
  // Balises ``` et lignes de balisage (<parameter>, </invoke>…) d'une réponse d'IA : jamais du Pine.
  lines = lines.slice(start).filter((l) => !/^\s*```/.test(l) && !/^\s*<\/?[A-Za-z][^>]*>/.test(l));
  // Lignes de prose, hors indentation : une puce ou un titre Markdown, ou une phrase (une lettre en tête, pas un mot-clé
  // de Pine, ni « = » ni « ( » ni « [ », au moins 4 mots).
  const KW = /^(if|else|for|while|var|varip|switch|and|or|not|strategy|plot|plotshape|bgcolor|import|export|method|type|alert|alertcondition|indicator|library|float|int|bool|string|color|series|simple|const)\b/;
  const prose = (l) => /^(#{1,6}|[*>]|-|\d+\.)\s/.test(l) || (/^[A-Za-zÀ-ÿ]/.test(l) && !KW.test(l) && !/[=(\[]/.test(l) && l.trim().split(/\s+/).length >= 4);
  lines = lines.filter((l) => !prose(l));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join('\n');
}

export function empreinteCourte(h) { return String(h || '').slice(0, 12); }

// Détecte une unité de temps demandée dans un PINE_RUNTIME_ERROR (ex. « Apply this strategy to a 4-hour chart »).
export function detecterUniteErreur(raw, currentUnit) {
  const s = String(raw || '');
  if (!/PINE_RUNTIME_ERROR|runtime\.error/i.test(s)) return null;
  const low = s.toLowerCase();
  let target = null;
  if (/\b(1[\s-]?h(?:our)?|60[\s-]?min|hourly)\b/.test(low)) target = '1h';
  else if (/\b(4[\s-]?h(?:our)?|240[\s-]?min)\b/.test(low)) target = '4h';
  else if (/\b(1[\s-]?d(?:ay)?|daily|journalier)\b/.test(low)) target = '1d';
  else if (/higher than chart timeframe|sup[ée]rieure/i.test(low)) {
    if (currentUnit === '1d') target = '4h';
    else if (currentUnit === '4h') target = '1h';
  }
  return (target && target !== currentUnit) ? target : null;
}

// Titre du script (strategy("…")), sert à reconnaître une version suivante du même script dans le journal.
export function titreScript(pine) {
  const m = /strategy\s*\(\s*(?:title\s*=\s*)?["']([^"'\n]{1,120})["']/.exec(String(pine || ''));
  return m ? m[1].trim() : '';
}
