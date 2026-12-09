/**
 * Tests for completing live statements from stored ones.
 *
 * The failure this guards against is silent: the live feed drops revenue, the
 * page still renders, and the score is graded on what is left.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { fillStatementGaps, hasGaps } from '../lib/statements.js';

const live = [
  { date: '2024-12-31', netIncome: 90, ebit: 120, reconciledDepreciation: 30, grossProfit: 400, costOfRevenue: 500 },
  { date: '2025-12-31', netIncome: 100, ebit: 130, reconciledDepreciation: 30, grossProfit: 420, costOfRevenue: 580 },
];
const stored = [
  { date: '2024-12-31', totalRevenue: 900, dilutedEPS: 1.8, ebitda: 151, dilutedAverageShares: 50, netIncome: 88 },
];

describe('fillStatementGaps', () => {
  test('a line the live feed omitted is taken from the stored period', () => {
    const { rows, filled } = fillStatementGaps(live, stored);
    assert.equal(rows[0].totalRevenue, 900);
    assert.equal(rows[0].dilutedEPS, 1.8);
    assert.ok(filled.includes('totalRevenue') && filled.includes('dilutedEPS'));
  });

  test('a figure the live feed supplied is never overwritten', () => {
    const { rows, filled } = fillStatementGaps(live, stored);
    assert.equal(rows[0].netIncome, 90, 'live is the newer reading');
    assert.ok(!filled.includes('netIncome'));
  });

  test('a period the warehouse does not hold is completed by definition where it can be', () => {
    const { rows, derived } = fillStatementGaps(live, stored);
    assert.equal(rows[1].totalRevenue, 1000); // gross profit + cost of revenue
    assert.equal(rows[1].ebitda, 160); // EBIT + D&A
    assert.equal(rows[1].dilutedEPS, undefined, 'nothing here implies a share count');
    assert.deepEqual(derived.sort(), ['ebitda', 'totalRevenue']);
  });

  test('a stored figure is preferred to a derived one', () => {
    const { rows } = fillStatementGaps(live, stored);
    assert.equal(rows[0].ebitda, 151);
  });

  test('complete statements are left alone', () => {
    const complete = [{ date: '2025-12-31', totalRevenue: 1, dilutedEPS: 1, ebitda: 1, dilutedAverageShares: 1 }];
    assert.equal(hasGaps(complete), false);
    assert.equal(hasGaps(live), true);
    assert.deepEqual(fillStatementGaps(complete, stored), { rows: complete, filled: [], derived: [] });
  });
});
