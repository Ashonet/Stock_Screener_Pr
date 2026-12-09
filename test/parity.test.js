/**
 * The SQL scorer and the JavaScript scorer must agree.
 *
 * The model exists twice on purpose: mart_quality_score grades the whole
 * universe in one query for the screener, and lib/score.js grades one company
 * for the detail view and every company again for the recomputed history. Two
 * implementations kept in step by hand drift, and they drift silently, because
 * each is internally consistent and nothing compares them.
 *
 * The first run of this comparison found six such drifts, among them a
 * loss-maker with debt scoring a perfect leverage figure in one and nothing in
 * the other, and an unbroken dividend record counted one year short. A company
 * read 39 on the screener and 55 on its own page.
 *
 * Needs a built warehouse, which a fresh clone and the unit-test job do not
 * have, so it skips rather than fails without one. Run it after `npm run
 * warehouse`. PARITY_STEP=1 checks every company instead of a sample.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DB = process.env.WAREHOUSE_PATH || fileURLToPath(new URL('../warehouse/warehouse.duckdb', import.meta.url));
const STEP = Math.max(1, Number(process.env.PARITY_STEP) || 10);

test('SQL and JavaScript score every sampled company identically', { skip: !existsSync(DB) && 'no warehouse built' }, async () => {
  const warehouse = await import('../lib/warehouse.js');
  const { buildScore } = await import('../lib/score.js');
  const { multipleSeries, valuationContext } = await import('../lib/valuation.js');

  const rows = await warehouse.screener();
  assert.ok(rows.length > 0, 'the score mart is empty');
  const sample = rows.filter((_, i) => i % STEP === 0);

  const disagreements = [];
  for (const row of sample) {
    const symbol = row.symbol;
    const [bundle, inputs] = await Promise.all([warehouse.securityBundle(symbol), warehouse.valuationInputs(symbol)]);

    // Built exactly as the detail route builds it, so this is the score a
    // reader would see on the company's own page.
    const current = inputs.peers.find((p) => p.symbol === symbol)?.multiple ?? null;
    const valuation = valuationContext({
      series: multipleSeries(inputs.prices, inputs.earnings),
      current,
      self: {
        symbol,
        multiple: current,
        industry: inputs.self?.industry ?? null,
        sector: inputs.self?.sector ?? null,
        isReit: Boolean(inputs.self?.is_reit),
      },
      peers: inputs.peers,
    });

    const score = buildScore({
      summary: bundle.summary,
      financials: bundle.financials,
      dividendPayments: bundle.dividendPayments,
      valuation,
    });

    const sql = [
      row.pillar_dividend, row.pillar_balance_sheet, row.pillar_growth, row.pillar_profitability, row.pillar_valuation,
      row.overall_score, row.business_score, row.grade,
    ].map((v) => v ?? null);
    const js = [...score.pillars.map((p) => p.score), score.overall, score.business, score.grade].map((v) => v ?? null);

    if (sql.some((v, i) => v !== js[i])) {
      disagreements.push(`${symbol} (${row.scoring_basis})  sql ${sql.join('/')}  js ${js.join('/')}`);
    }
  }

  warehouse.reopen(); // release the file so a rebuild is not blocked by this run
  assert.deepEqual(
    disagreements,
    [],
    `${disagreements.length} of ${sample.length} companies score differently (dividend/balance/growth/profitability/valuation/overall/business/grade)`,
  );
});
