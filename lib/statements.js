/**
 * Completing live statements from stored ones.
 *
 * The live statement feed has started answering some requests with whole lines
 * left out: revenue, EPS, EBITDA and the share count come back as empty series
 * while everything around them arrives intact. Nothing errors, so the page
 * renders, and the score quietly grades on what is left, which for an
 * operating company means no margin, no growth and no P/E-based history.
 *
 * The warehouse holds the same periods from the nightly extract, so a line the
 * live feed omitted is taken from there. Only gaps are filled. A figure the
 * live feed did supply is never overwritten, because where the two differ the
 * live one is the newer reading.
 *
 * Deliberately not used by the pipeline. The extract must record what the
 * source said, including what it left out; filling it from the warehouse there
 * would launder old figures back into the landing zone as though freshly
 * reported.
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** The lines whose absence leaves the scorer with nothing to work on. */
const CORE_LINES = ['totalRevenue', 'dilutedEPS', 'ebitda', 'dilutedAverageShares'];

/** Is any period missing a line worth going to the warehouse for? */
export function hasGaps(rows = []) {
  return rows.some((row) => CORE_LINES.some((key) => !isNum(row[key])));
}

/**
 * Lines that follow from others by definition, for a company the warehouse
 * does not hold. Revenue less cost of revenue is gross profit, so the two that
 * arrived give the one that did not. EBITDA is EBIT with depreciation and
 * amortisation added back.
 */
function derive(row) {
  const out = { ...row };
  const derived = [];
  if (!isNum(out.totalRevenue) && isNum(out.grossProfit) && isNum(out.costOfRevenue)) {
    out.totalRevenue = out.grossProfit + out.costOfRevenue;
    derived.push('totalRevenue');
  }
  const da = isNum(out.reconciledDepreciation) ? out.reconciledDepreciation : out.depreciationAndAmortization;
  if (!isNum(out.ebitda) && isNum(out.ebit) && isNum(da)) {
    out.ebitda = out.ebit + da;
    derived.push('ebitda');
  }
  return { row: out, derived };
}

/**
 * @param {Array} live    statement rows from the live feed, `{ date, ...lines }`
 * @param {Array} stored  the same shape from the warehouse
 * @returns {{ rows: Array, filled: string[], derived: string[] }} the completed
 *   rows, and which lines were taken from the warehouse or derived, so the
 *   caller can say so rather than pass them off as live.
 */
export function fillStatementGaps(live = [], stored = []) {
  const byDate = new Map(stored.map((row) => [row.date, row]));
  const filled = new Set();
  const derivedLines = new Set();

  const rows = live.map((row) => {
    const out = { ...row };
    const match = byDate.get(row.date);
    if (match) {
      for (const [key, value] of Object.entries(match)) {
        if (key === 'date' || !isNum(value) || isNum(out[key])) continue;
        out[key] = value;
        filled.add(key);
      }
    }
    const completed = derive(out);
    for (const key of completed.derived) derivedLines.add(key);
    return completed.row;
  });

  return { rows, filled: [...filled], derived: [...derivedLines] };
}
