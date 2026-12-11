// Juge en ligne : lecture d'un fichier de bougies CSV (time, open, high, low, close, volume) fourni par l'utilisateur, dans le navigateur.
// Rien n'est envoyé au serveur. Format attendu : time,open,high,low,close[,Volume][,colonnes d'indicateurs],
// temps en secondes, millisecondes ou microsecondes Unix, ou en ISO 8601 (avec ou sans décalage horaire). Fichiers data.binance.vision :
// spot sans en-tête (temps en microsecondes depuis 2025), futures avec l'en-tête open_time,open,high,low,close,volume,… Tolère « ; », la virgule décimale et un autre ordre de colonnes.
// Module sans dépendance au DOM : testé tel quel sous Node (work-D/tests_csv/).

// Règle du juge (judge.rs, MIN_WINDOW_BARS / MAX_WINDOW_BARS de proof_bridge.rs) : fenêtre de 300 à 20 000 barres.
export const MIN_BARS = 300;
export const MAX_BARS = 20000;
// Budget de calcul (navigateur, mobiles) : comme le jeu BTCUSDT servi, au plus 26 280 barres sous le jour (3 ans de 1h).
export const MAX_BARS_INTRADAY = 26280;

const NAMES = {
  time: ['time', 'date', 'datetime', 'date/time', 'timestamp', 'open time', 'opentime', 'open_time', 'heure', 'temps'],
  open: ['open', 'o', 'ouverture', 'ouv'],
  high: ['high', 'h', 'haut', 'plus haut', 'max'],
  low: ['low', 'l', 'bas', 'plus bas', 'min'],
  close: ['close', 'c', 'clôture', 'cloture', 'fermeture', 'dernier'],
};

function splitLine(line, sep) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

function countOutsideQuotes(line, ch) {
  let n = 0, q = false;
  for (const c of line) { if (c === '"') q = !q; else if (!q && c === ch) n++; }
  return n;
}

export function detectSeparator(line) {
  const semi = countOutsideQuotes(line, ';'), tab = countOutsideQuotes(line, '\t'), comma = countOutsideQuotes(line, ',');
  if (semi >= 4 && semi >= tab) return ';';
  if (tab >= 4) return '\t';
  if (comma >= 4) return ',';
  return semi > comma ? ';' : (tab > comma ? '\t' : ',');
}

const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
// Nombre écrit « 1234.5 », « 1234,5 », « 1 234,5 », « 1.234,5 » ou « 1,234.5 ». Rend { v, txt } (txt = forme normalisée, pour les décimales), ou null.
export function parseNumber(raw) {
  let s = String(raw ?? '').trim().replace(/^"|"$/g, '').replace(/[\s  ']/g, '');
  if (!s) return null;
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc >= 0 && ld >= 0) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (lc >= 0) s = (s.match(/,/g).length === 1) ? s.replace(',', '.') : s.replace(/,/g, '');
  if (!NUM_RE.test(s)) return null;
  const v = Number(s);
  return Number.isFinite(v) ? { v, txt: s } : null;
}

// Unité d'un temps numérique lue à son ordre de grandeur : |n| < 1e11 secondes, < 1e14 millisecondes,
// < 1e17 microsecondes (fichiers spot de data.binance.vision depuis le 1er janvier 2025), au-delà illisible.
// Même règle que backend/survival_audit_csv.py (epoch_number_to_ms).
export function epochNumberToMs(n) {
  if (!Number.isFinite(n)) return null;
  const a = Math.abs(n);
  if (a < 1e11) return Math.round(n * 1000);
  if (a < 1e14) return Math.round(n);
  if (a < 1e17) return Math.round(n / 1000);
  return null;
}

// Temps : secondes Unix, millisecondes, microsecondes, ou ISO 8601. Rend { ms, noZone } ou null.
export function parseTime(raw) {
  const s = String(raw ?? '').trim().replace(/^"|"$/g, '');
  if (!s) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const ms = epochNumberToMs(Number(s));
    return ms === null ? null : { ms, noZone: false };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (!m) return null;
  const [, y, mo, d, hh = '00', mi = '00', ss = '00', frac = '', zone] = m;
  let iso = `${y}-${mo}-${d}T${hh}:${mi}:${ss}${frac}`;
  let z = zone ? zone.toUpperCase() : 'Z';
  if (/^[+-]\d{4}$/.test(z)) z = z.slice(0, 3) + ':' + z.slice(3);
  iso += z;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return { ms, noZone: !zone && m[4] !== undefined };
}

// Unité de temps d'un pas en millisecondes, au format du moteur (timeframe_minutes : m, h, d, w, mo).
export function unitLabel(stepMs) {
  const MIN = 60000, H = 60 * MIN, D = 24 * H, W = 7 * D;
  if (!(stepMs > 0)) return null;
  if (stepMs >= 28 * D && stepMs <= 31 * D) return '1mo';
  if (stepMs % W === 0) return (stepMs / W) + 'w';
  if (stepMs % D === 0) return (stepMs / D) + 'd';
  if (stepMs % H === 0) return (stepMs / H) + 'h';
  if (stepMs % MIN === 0) return (stepMs / MIN) + 'm';
  return null;
}

function gcd(a, b) { while (b) { [a, b] = [b, a % b]; } return a; }
function decimalsOf(txt) {
  if (/e/i.test(txt)) return -1;
  const i = txt.indexOf('.');
  return i < 0 ? 0 : txt.length - i - 1;
}

// Pas de cotation estimé : nombre de décimales des prix (certains exports retirent les zéros finaux, on garde le plus grand nombre
// de décimales présent sur au moins 0,5 % des prix), puis le plus grand pas commun (0,25, 0,5, 5…) à ce nombre de décimales.
export function estimateTick(priceTexts) {
  const hist = new Map();
  for (const t of priceTexts) { const d = decimalsOf(t); if (d >= 0) hist.set(d, (hist.get(d) || 0) + 1); }
  if (!hist.size) return { tick: null, decimals: null };
  const floor = Math.max(1, Math.ceil(priceTexts.length * 0.005));
  let dec = 0;
  for (const [d, n] of hist) if (n >= floor && d > dec) dec = d;
  dec = Math.min(dec, 12);
  const scale = 10 ** dec;
  let g = 0, used = 0;
  for (const t of priceTexts) {
    const k = Number(t) * scale, r = Math.round(k);
    if (!Number.isSafeInteger(r) || Math.abs(k - r) > 1e-6 * Math.max(1, Math.abs(k))) continue;
    g = gcd(g, Math.abs(r)); used++;
    if (g === 1) break;
  }
  const step = (used && g > 0) ? g : 1;
  // Arrondi à 12 décimales pour écrire 0.25 et non 0.25000000000000006.
  const tick = Number((step / scale).toFixed(Math.min(12, dec + 2)));
  return { tick, decimals: dec };
}

const ISO_DAY = (ms) => new Date(ms).toISOString().slice(0, 10);
const ISO_MIN = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

// Lit le texte d'un CSV. `now` (ms) sert à retirer une dernière bougie pas encore terminée.
// Rend { ok, errors[], warnings[], flat, ts, n, unit, stepMs, tick, decimals, firstMs, lastMs, columns, sep }.
// Messages : objets { code, fr, en } ; ok = false si une erreur empêche de juger.
export function parseTradingViewCsv(text, opts = {}) {
  const now = opts.now ?? Date.now();
  const errors = [], warnings = [];
  const err = (code, fr, en) => errors.push({ code, fr, en });
  const warn = (code, fr, en) => warnings.push({ code, fr, en });
  const fail = () => ({ ok: false, errors, warnings });

  const lines = String(text || '').replace(/^﻿/, '').split(/\r\n|\n|\r/).map((l) => l.trim()).filter((l) => l.length);
  if (lines.length < 2) { err('empty', 'Le fichier est vide ou ne contient qu’une ligne.', 'The file is empty or holds a single line.'); return fail(); }
  const sep = detectSeparator(lines[0]);
  let head = splitLine(lines[0], sep).map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase());
  let start = 1;
  const col = {};
  const hasHeader = !parseTime(head[0]) || !head.slice(1, 5).every((c) => parseNumber(c));
  if (hasHeader) {
    for (const [key, names] of Object.entries(NAMES)) {
      const i = head.findIndex((h) => names.includes(h));
      if (i >= 0) col[key] = i;
    }
    const vi = head.findIndex((h) => h === 'volume' || h === 'vol' || h.startsWith('volume'));
    if (vi >= 0) col.volume = vi;
    const missing = ['time', 'open', 'high', 'low', 'close'].filter((k) => col[k] === undefined);
    if (missing.length) {
      err('columns', `Colonnes introuvables : ${missing.join(', ')}. Il faut un en-tête time,open,high,low,close (fichier de bougies CSV : time, open, high, low, close, volume). En-tête lu : ${head.slice(0, 8).join(sep === '\t' ? ' | ' : sep)}`,
        `Columns not found: ${missing.join(', ')}. A time,open,high,low,close header is needed (candle CSV file: time, open, high, low, close, volume). Header read: ${head.slice(0, 8).join(sep === '\t' ? ' | ' : sep)}`);
      return fail();
    }
  } else {
    start = 0;
    Object.assign(col, { time: 0, open: 1, high: 2, low: 3, close: 4 });
    if (head.length > 5) col.volume = 5;
    warn('no_header', 'Pas d’en-tête : colonnes lues dans l’ordre time, open, high, low, close' + (head.length > 5 ? ', volume.' : '.'), 'No header: columns read in the order time, open, high, low, close' + (head.length > 5 ? ', volume.' : '.'));
  }
  const ordered = col.time < col.open && col.open < col.high && col.high < col.low && col.low < col.close;
  if (!ordered) warn('column_order', 'Colonnes dans un ordre inhabituel : lues par leur nom.', 'Columns in an unusual order: read by name.');
  if (col.volume === undefined) warn('no_volume', 'Pas de colonne Volume : le volume vaut 0 pour le juge (un script qui lit volume ne verra rien).', 'No Volume column: volume is 0 for the judge (a script that reads volume will see nothing).');

  const rows = [], priceTexts = [];
  let bad = 0, firstBad = null, noZone = 0, volBad = 0;
  for (let li = start; li < lines.length; li++) {
    const cells = splitLine(lines[li], sep);
    const t = parseTime(cells[col.time]);
    const o = parseNumber(cells[col.open]), h = parseNumber(cells[col.high]), l = parseNumber(cells[col.low]), c = parseNumber(cells[col.close]);
    if (!t || !o || !h || !l || !c) { bad++; if (firstBad === null) firstBad = li + 1; continue; }
    let v = 0;
    if (col.volume !== undefined) {
      const pv = parseNumber(cells[col.volume]);
      if (pv && pv.v >= 0) v = pv.v; else volBad++;
    }
    if (t.noZone) noZone++;
    rows.push({ t: t.ms, o: o.v, h: h.v, l: l.v, c: c.v, v, line: li + 1, txt: [o.txt, h.txt, l.txt, c.txt] });
  }
  if (bad) warn('not_numeric', `${bad} ligne(s) illisible(s) ignorée(s) (temps ou prix non numérique), la première à la ligne ${firstBad}.`, `${bad} unreadable line(s) skipped (time or price not numeric), the first at line ${firstBad}.`);
  if (volBad) warn('volume_bad', `${volBad} volume(s) vide(s) ou illisible(s), comptés 0.`, `${volBad} empty or unreadable volume(s), counted as 0.`);
  if (noZone) warn('no_zone', 'Heures sans fuseau : lues en UTC.', 'Times without a time zone: read as UTC.');
  if (!rows.length) { err('no_rows', 'Aucune ligne de bougie lisible.', 'No readable candle line.'); return fail(); }

  // Lot juge-v71-durcissement (08/12/2026) : ordre strict des dates. Un fichier entièrement du plus récent au plus ancien est
  // remis dans l'ordre (même contenu) ; un retour en arrière ailleurs ou deux bougies à la même date : refus clair. Avant : tri
  // et doublons retirés en silence (le moteur lit une bougie d'avance sur des dates en double ou dans le désordre).
  let back = 0, fwd = 0, dup = 0, firstBack = null, firstDup = null;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].t < rows[i - 1].t) { back++; if (firstBack === null) firstBack = rows[i].line; }
    else if (rows[i].t > rows[i - 1].t) fwd++;
    else { dup++; if (firstDup === null) firstDup = rows[i].line; }
  }
  if (back && fwd) {
    err('unsorted', `Bougies dans le désordre : ${back} retour(s) en arrière dans les dates, le premier à la ligne ${firstBack}. Le juge exige des dates strictement croissantes : triez le fichier par date, puis rechargez-le.`,
      `Candles out of order: ${back} step(s) back in time, the first at line ${firstBack}. The judge needs strictly increasing dates: sort the file by date, then load it again.`);
    return fail();
  }
  if (back) {
    rows.reverse();
    warn('reversed', 'Bougies du plus récent au plus ancien : remises dans l’ordre des dates.', 'Candles from newest to oldest: put back in date order.');
  }
  if (dup) {
    err('duplicates', `${dup} bougie(s) à une date déjà présente, la première à la ligne ${firstDup}. Le juge exige une seule bougie par date : retirez les doublons, puis rechargez le fichier.`,
      `${dup} candle(s) at a date already present, the first at line ${firstDup}. The judge needs one candle per date: remove the duplicates, then load the file again.`);
    return fail();
  }
  const uniq = rows;
  // Prix incohérents : high < low ou prix <= 0 retirés ; open/close hors de [low, high] signalés.
  const clean = [];
  let hl = 0, firstHl = null, nonPos = 0, outside = 0;
  for (const r of uniq) {
    if (!(r.o > 0 && r.h > 0 && r.l > 0 && r.c > 0)) { nonPos++; continue; }
    if (r.h < r.l) { hl++; if (firstHl === null) firstHl = r.line; continue; }
    if (r.o > r.h || r.o < r.l || r.c > r.h || r.c < r.l) outside++;
    clean.push(r);
  }
  if (hl) warn('high_below_low', `${hl} bougie(s) avec high < low retirée(s) (la première à la ligne ${firstHl}) : ces lignes sont fausses, le juge ne les devine pas.`, `${hl} candle(s) with high < low removed (the first at line ${firstHl}): these lines are wrong, the judge does not guess them.`);
  if (nonPos) warn('non_positive', `${nonPos} bougie(s) avec un prix nul ou négatif retirée(s).`, `${nonPos} candle(s) with a zero or negative price removed.`);
  if (outside) warn('outside_range', `${outside} bougie(s) avec open ou close hors de [low, high], gardées telles quelles.`, `${outside} candle(s) with open or close outside [low, high], kept as they are.`);
  if (clean.length < 2) { err('too_short', `Il faut au moins ${MIN_BARS} bougies ; ce fichier en a ${clean.length} d’utilisables.`, `At least ${MIN_BARS} candles are needed; this file has ${clean.length} usable.`); return fail(); }

  // Unité : le pas le plus fréquent.
  const counts = new Map();
  for (let i = 1; i < clean.length; i++) { const d = clean[i].t - clean[i - 1].t; counts.set(d, (counts.get(d) || 0) + 1); }
  let stepMs = 0, best = 0;
  for (const [d, n] of counts) if (n > best || (n === best && d < stepMs)) { best = n; stepMs = d; }
  // Mois : pas de 28 à 31 jours.
  const DAY = 86400000;
  let monthly = 0;
  for (const [d, n] of counts) if (d >= 28 * DAY && d <= 31 * DAY) monthly += n;
  if (monthly > (clean.length - 1) / 2) stepMs = 30 * DAY;
  const unit = unitLabel(stepMs);
  if (!unit) { err('unit', `Unité de temps non reconnue (pas le plus fréquent : ${stepMs / 1000} s). Le juge accepte les minutes, heures, jours, semaines et mois.`, `Time unit not recognised (most frequent step: ${stepMs / 1000} s). The judge accepts minutes, hours, days, weeks and months.`); return fail(); }

  // Dernière bougie pas terminée (un export peut inclure la bougie en cours) : retirée.
  if (unit !== '1mo' && clean[clean.length - 1].t + stepMs > now) {
    const last = clean.pop();
    warn('unfinished', `La dernière bougie (${ISO_MIN(last.t)} UTC) n’est pas terminée : retirée.`, `The last candle (${ISO_MIN(last.t)} UTC) is not finished: removed.`);
  }

  // Trous et pas irréguliers (avertissements : un marché fermé le week-end en a normalement).
  if (unit !== '1mo') {
    let gaps = 0, weekendOnly = true, biggest = 0, firstGap = null, irregular = 0;
    for (let i = 1; i < clean.length; i++) {
      const d = clean[i].t - clean[i - 1].t;
      if (d > stepMs) {
        gaps++; if (d > biggest) biggest = d; if (firstGap === null) firstGap = clean[i - 1].t;
        const wd = new Date(clean[i - 1].t).getUTCDay();
        if (!(d <= 3 * DAY + stepMs && (wd === 5 || wd === 6 || wd === 0))) weekendOnly = false;
      } else if (d < stepMs) irregular++;
    }
    if (gaps) {
      const dur = (ms, d) => ms >= DAY ? `${(ms / DAY).toFixed(ms % DAY ? 1 : 0)} ${d}` : (ms >= 3600000 ? `${(ms / 3600000).toFixed(ms % 3600000 ? 1 : 0)} h` : `${Math.round(ms / 60000)} min`);
      const big = dur(biggest, 'j').replace('.', ','), bigEn = dur(biggest, 'd');
      warn('gaps', `${gaps} trou(s) dans les dates (écart supérieur à une bougie ${unit}), le plus long de ${big}, le premier après le ${ISO_MIN(firstGap)} UTC.${weekendOnly ? ' Tous tombent sur un week-end : normal pour un marché fermé le samedi et le dimanche.' : ' Le juge enchaîne les bougies présentes, comme TradingView.'}`,
        `${gaps} gap(s) in the dates (more than one ${unit} candle apart), the longest ${bigEn}, the first after ${ISO_MIN(firstGap)} UTC.${weekendOnly ? ' All fall on weekends: normal for a market closed on Saturday and Sunday.' : ' The judge chains the candles present, as TradingView does.'}`);
    }
    if (irregular) warn('irregular', `${irregular} écart(s) plus court(s) qu’une bougie ${unit} : unité de temps mélangée ?`, `${irregular} step(s) shorter than one ${unit} candle: mixed timeframes?`);
  }

  let used = clean;
  const minutes = unit.endsWith('mo') ? 43200 : (unit.endsWith('w') ? 10080 * parseInt(unit, 10) : (unit.endsWith('d') ? 1440 * parseInt(unit, 10) : (unit.endsWith('h') ? 60 * parseInt(unit, 10) : parseInt(unit, 10))));
  const cap = minutes < 1440 ? MAX_BARS_INTRADAY : MAX_BARS;
  if (used.length > cap) {
    warn('trimmed', `${used.length} bougies : le juge garde les ${cap} dernières (${minutes < 1440 ? 'budget de calcul du navigateur sous le jour' : 'maximum du juge'}).`, `${used.length} candles: the judge keeps the last ${cap} (${minutes < 1440 ? 'browser computation budget below one day' : 'judge maximum'}).`);
    used = used.slice(used.length - cap);
  }
  if (used.length < MIN_BARS) {
    err('too_short', `Il faut au moins ${MIN_BARS} bougies (règle du juge : fenêtre de ${MIN_BARS} à ${MAX_BARS} barres, dont les 20 % finaux scellés) ; ce fichier en a ${used.length} d’utilisables. Reprenez une période plus longue depuis votre source, puis réessayez.`,
      `At least ${MIN_BARS} candles are needed (judge rule: a window of ${MIN_BARS} to ${MAX_BARS} bars, the last 20% sealed); this file has ${used.length} usable. Take a longer period from your source, then try again.`);
    return fail();
  }
  for (const r of used) for (const t of r.txt) priceTexts.push(t);
  const { tick, decimals } = estimateTick(priceTexts);
  const n = used.length, flat = new Float64Array(n * 5), ts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = used[i];
    ts[i] = r.t; flat[i * 5] = r.o; flat[i * 5 + 1] = r.h; flat[i * 5 + 2] = r.l; flat[i * 5 + 3] = r.c; flat[i * 5 + 4] = r.v;
  }
  return { ok: true, errors, warnings, flat, ts, n, unit, stepMs, tick, decimals, firstMs: ts[0], lastMs: ts[n - 1], sep, columns: col, firstDay: ISO_DAY(ts[0]), lastDay: ISO_DAY(ts[n - 1]) };
}
