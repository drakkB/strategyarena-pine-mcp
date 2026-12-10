// Lot mcp-dossier-preview (23/11/2026) : tradesToCsv, sorti de juge_export.js à l'identique, pour que la page du juge
// (bouton CSV, bouton « aperçu gratuit ») et le rejeu serveur du MCP (backend/judge_dossier_replay.mjs) écrivent les
// MÊMES octets. Aucun accès au navigateur ici (node l'importe). Ne pas recopier ailleurs : l'importer.
// Format : la « List of trades » de TradingView (en-tête 15 colonnes, 2 lignes par trade, dates UTC).
// Montants : capital de référence 10 000, 100 % du capital par trade, composé trade après trade (comme le dossier).
const CAPITAL = 10000;

function num(v, d) {
  if (typeof v !== 'number' || !isFinite(v)) return '';
  const s = v.toFixed(d);
  return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}
function utc(ms) { return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z'; }
function esc(v) { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

// rows : [{ t: trade du moteur (entry_index, exit_index relatifs à la fenêtre), part: 'train' | 'sealed' }], dans l'ordre.
// ts : horodatages (ms UTC, ouverture) de toutes les bougies passées au juge ; offset : début de la fenêtre dans ts.
export function tradesToCsv(rows, ts, offset, ccy) {
  const c = ccy ? ' ' + ccy : '';
  const head = ['Trade #', 'Type', 'Date and time', 'Signal', 'Price' + c, 'Position size (qty)', 'Position size (value)',
    'Net P&L' + c, 'Net P&L %', 'Favorable excursion' + c, 'Favorable excursion %', 'Adverse excursion' + c,
    'Adverse excursion %', 'Cumulative P&L' + c, 'Cumulative P&L %'];
  const lines = [head.join(',')];
  let equity = CAPITAL;
  rows.forEach(({ t, part }, i) => {
    const side = t.side === 'short' ? 'short' : 'long';
    const pct = Number(t.pnl_pct);
    const value = equity, qty = value / t.entry_price, profit = equity * pct / 100;
    equity += profit;
    // Lot juge-pine-vm (28/11/2026) : excursions favorable et défavorable quand le moteur les donne (mfe_pct, mae_pct en %
    // du prix d'entrée, nouveau moteur) ; montants rapportés à la valeur de la position. Sans elles (ancien moteur, rejeu
    // serveur du MCP) : colonnes vides, mêmes octets qu'avant.
    const fav = t.mfe_pct, adv = t.mae_pct;
    const exc = (typeof fav === 'number' && isFinite(fav) && typeof adv === 'number' && isFinite(adv))
      ? [num(value * fav / 100, 2), num(fav, 4), num(value * adv / 100, 2), num(adv, 4)] : ['', '', '', ''];
    const common = [num(qty, 8), num(value, 2), num(profit, 2), num(pct, 4), ...exc, num(equity - CAPITAL, 2), num((equity / CAPITAL - 1) * 100, 4)];
    const n = String(i + 1);
    lines.push([n, 'Entry ' + side, utc(ts[offset + t.entry_index]), part === 'train' ? 'Entry (train)' : 'Entry (sealed)', num(t.entry_price, 8), ...common].map(esc).join(','));
    lines.push([n, 'Exit ' + side, utc(ts[offset + t.exit_index]), String(t.reason || 'exit').slice(0, 60), num(t.exit_price, 8), ...common].map(esc).join(','));
  });
  return lines.join('\r\n') + '\r\n';
}
