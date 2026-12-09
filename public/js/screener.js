/**
 * Screener: every tracked security ranked by quality score.
 *
 * This view exists because of the warehouse. Scoring 80 companies from four
 * years of statements would be ~300 upstream calls against the live API, far
 * past what a page load can do and past what the upstream would tolerate.
 * Against the mart it is a single local query, so ranking, filtering and
 * re-sorting are instant.
 */

import { el, svg, render } from './dom.js';
import { showTooltip, hideTooltip, tooltipBody } from './charts.js';
import { DASH, compactCurrency, percent, ratio } from './format.js';

const COLUMNS = [
  { key: 'symbol', label: 'Symbol', kind: 'symbol', align: 'left' },
  { key: 'name', label: 'Name', kind: 'text', align: 'left' },
  { key: 'sector', label: 'Sector', kind: 'text', align: 'left' },
  { key: 'scoring_basis', label: 'Basis', kind: 'basis', align: 'left' },
  { key: 'overall_score', label: 'Score', kind: 'score' },
  { key: 'grade', label: 'Grade', kind: 'text' },
  // The overall without its valuation pillar: the business apart from its
  // price. Read against the Value column, which is the price apart from it.
  { key: 'business_score', label: 'Business', kind: 'pillar' },
  { key: 'pillar_dividend', label: 'Income', kind: 'pillar' },
  { key: 'pillar_balance_sheet', label: 'Balance', kind: 'pillar' },
  { key: 'pillar_growth', label: 'Growth', kind: 'pillar' },
  { key: 'pillar_profitability', label: 'Profit', kind: 'pillar' },
  { key: 'pillar_valuation', label: 'Value', kind: 'pillar' },
  { key: 'valuation_multiple', label: 'P/E · P/FFO', kind: 'multiple' },
  { key: 'payout_pct', label: 'Payout', kind: 'percent' },
  { key: 'net_debt_to_ebitda', label: 'Net debt/EBITDA', kind: 'multiple' },
  { key: 'revenue_cagr_pct', label: 'Rev CAGR', kind: 'percent' },
  { key: 'market_cap', label: 'Market cap', kind: 'currency' },
];

/** REIT rows are priced on P/FFO, standard rows on P/E. One column, right metric. */
const valuationMultiple = (row) => (row.is_reit ? row.price_to_ffo : row.trailing_pe);

const cellValue = (row, column) =>
  column.key === 'valuation_multiple' ? valuationMultiple(row) : row[column.key];

function scoreTone(score) {
  if (!Number.isFinite(score)) return 'var(--text-muted)';
  if (score >= 70) return 'var(--up)';
  if (score >= 45) return 'var(--warning)';
  return 'var(--down)';
}

function formatCell(value, kind) {
  if (value == null || value === '') return DASH;
  switch (kind) {
    case 'currency':
      return compactCurrency(value, 'USD');
    case 'percent':
      return percent(value, { digits: 1 });
    case 'multiple':
      return `${ratio(value, { digits: 1 })}×`;
    case 'score':
    case 'pillar':
      return String(Math.round(value));
    default:
      return String(value);
  }
}

/* ------------------------------------------------- business against valuation */

/**
 * Where "strong", "weak", "cheap" and "dear" begin.
 *
 * Screening lines, not findings. They sit on the same 0-100 scale the pillars
 * are coloured on, and the bands between them are left unnamed on purpose: a
 * business scoring 55 is neither, and a preset that claimed it would be
 * sorting noise.
 */
const STRONG = 70;
const WEAK = 45;
const CHEAP = 60;
const DEAR = 40;

const QUADRANTS = [
  ['all', 'All', null, () => true],
  [
    'strong-cheap',
    'Strong and cheap',
    `Business ${STRONG} or better, valuation ${CHEAP} or better. The corner worth reading first, and the one most likely to hold a company the market is right about.`,
    (b, v) => b >= STRONG && v >= CHEAP,
  ],
  [
    'strong-dear',
    'Strong but dear',
    `Business ${STRONG} or better, valuation under ${DEAR}. Good companies at prices that already say so.`,
    (b, v) => b >= STRONG && v < DEAR,
  ],
  [
    'weak-cheap',
    'Weak but cheap',
    `Business under ${WEAK}, valuation ${CHEAP} or better. Cheap for a reason more often than not.`,
    (b, v) => b < WEAK && v >= CHEAP,
  ],
];

const inQuadrant = (row, key) => {
  const test = QUADRANTS.find(([k]) => k === key)?.[3] ?? QUADRANTS[0][3];
  if (key === 'all' || !key) return true;
  return Number.isFinite(row.business_score) && Number.isFinite(row.pillar_valuation)
    ? test(row.business_score, row.pillar_valuation)
    : false;
};

/**
 * Every company as a point: how good the business is against how much of it
 * the price buys.
 *
 * One series, so no legend; the two axes are the whole encoding. The table
 * below is the same rows, which is the view for anyone who cannot use this one.
 * Both scores are whole numbers, so companies stack on the same spot; the
 * points are translucent so a stack reads darker rather than as one company.
 */
/**
 * Whether the reader has the plot open. Kept here rather than read off the
 * element, because every sort and filter rebuilds the card, and a plot that
 * closed itself each time a column was clicked would be unusable.
 */
let plotOpen = false;

function quadrantChart(rows, active, handlers) {
  const W = 720;
  const H = 320;
  const pad = { left: 44, right: 16, top: 14, bottom: 40 };
  const x = (v) => pad.left + (v / 100) * (W - pad.left - pad.right);
  const y = (b) => H - pad.bottom - (b / 100) * (H - pad.top - pad.bottom);

  const points = rows.filter((r) => Number.isFinite(r.business_score) && Number.isFinite(r.pillar_valuation));
  if (!points.length) return null;

  const axisText = { fill: 'var(--text-muted)', fontSize: '11px' };
  const guide = (x1, y1, x2, y2) =>
    svg('line', { x1, y1, x2, y2, stroke: 'var(--axis)', 'stroke-width': 1, 'stroke-dasharray': '3 4' });
  const corner = (text, px, py, anchor) =>
    svg('text', { x: px, y: py, 'text-anchor': anchor, style: { fill: 'var(--text-secondary)', fontSize: '11px', fontWeight: '600' }, text });

  const dot = (row) => {
    const on = inQuadrant(row, active);
    return svg('circle', {
      cx: x(row.pillar_valuation),
      cy: y(row.business_score),
      r: 3.5,
      fill: on ? 'var(--series-1)' : 'var(--axis)',
      'fill-opacity': on ? 0.5 : 0.3,
      style: { cursor: 'pointer' },
      tabindex: -1,
      onmousemove: (event) =>
        showTooltip(
          event.clientX,
          event.clientY,
          tooltipBody(`${row.symbol} · ${row.name ?? ''}`, [
            { label: 'Business', value: String(Math.round(row.business_score)) },
            { label: 'Valuation', value: String(Math.round(row.pillar_valuation)) },
            { label: 'Overall', value: row.overall_score == null ? DASH : `${Math.round(row.overall_score)} · ${row.grade ?? ''}` },
          ]),
        ),
      onmouseleave: hideTooltip,
      onclick: () => {
        hideTooltip();
        handlers.onSelectSymbol(row.symbol);
      },
    });
  };

  // Highlighted points last, so a company in the chosen corner is never
  // hidden under one that is not.
  const ordered = [...points].sort((a, b) => Number(inQuadrant(a, active)) - Number(inQuadrant(b, active)));

  return el(
    'details',
    {
      class: 'quadrant',
      // Closed until asked for. The table is the screener; the plot is a
      // second way to read it.
      open: plotOpen,
      ontoggle: (event) => {
        plotOpen = event.target.open;
      },
    },
    el('summary', { text: 'Business against valuation' }),
    svg(
      'svg',
      {
        viewBox: `0 0 ${W} ${H}`,
        role: 'img',
        'aria-label': `${points.length} companies plotted by business score against valuation score. The table below lists the same companies.`,
        class: 'quadrant-plot',
      },
      // Frame and the lines the presets are drawn on.
      svg('rect', { x: x(0), y: y(100), width: x(100) - x(0), height: y(0) - y(100), fill: 'none', stroke: 'var(--gridline)' }),
      guide(x(CHEAP), y(0), x(CHEAP), y(100)),
      guide(x(DEAR), y(0), x(DEAR), y(100)),
      guide(x(0), y(STRONG), x(100), y(STRONG)),
      guide(x(0), y(WEAK), x(100), y(WEAK)),
      ...[0, 25, 50, 75, 100].flatMap((tick) => [
        svg('text', { x: x(tick), y: H - pad.bottom + 15, 'text-anchor': 'middle', style: axisText, text: tick }),
        svg('text', { x: pad.left - 8, y: y(tick) + 4, 'text-anchor': 'end', style: axisText, text: tick }),
      ]),
      svg('text', { x: x(50), y: H - 6, 'text-anchor': 'middle', style: axisText, text: 'Valuation score  (dearer ←  → cheaper)' }),
      svg('text', {
        x: 12,
        y: y(50),
        'text-anchor': 'middle',
        transform: `rotate(-90 12 ${y(50)})`,
        style: axisText,
        text: 'Business score',
      }),
      ...ordered.map(dot),
      corner('Strong and cheap', x(100) - 6, y(100) + 14, 'end'),
      corner('Strong but dear', x(0) + 6, y(100) + 14, 'start'),
      corner('Weak but cheap', x(100) - 6, y(0) - 6, 'end'),
    ),
  );
}

const INDEX_LABEL = { sp500: 'S&P 500', nasdaq: 'Nasdaq', russell2000: 'Russell 2000' };

/**
 * What share of the chosen index can actually be screened.
 *
 * Only the deep tier carries financial statements, and a company without
 * statements has no score and nothing to rank on. So an index is screened on
 * the part of it that has been extracted in full, which is not the whole thing.
 *
 * Saying so is the difference between a filtered list and a misleading one.
 * Someone who asks for the Nasdaq and gets a fraction of it will otherwise take
 * those rows for the Nasdaq: the ranking within them is real, while the
 * universe they were drawn from is not what the label says.
 *
 * The wording deliberately names no index as the deep one. It used to read
 * "only the S&P 500 is extracted in full", which was true when it was written
 * and became false the moment the Nasdaq was extracted too, while the numbers
 * beside it kept updating. A sentence that explains the gap has to be derived
 * from the same source as the gap, or it turns into a confident lie.
 */
function coverageNote(coverage) {
  if (!coverage || coverage.members == null) return null;
  const label = INDEX_LABEL[coverage.index] ?? coverage.index;
  const complete = coverage.scored >= coverage.members;
  if (complete) return null;

  return el('p', {
    class: 'banner-inline',
    style: { marginBottom: '14px' },
    text: coverage.scored
      ? `Screening ${coverage.scored.toLocaleString()} of the ${coverage.members.toLocaleString()} companies in the ${label}. Scoring needs financial statements, and the other ${(coverage.members - coverage.scored).toLocaleString()} carry prices without them.`
      : `None of the ${coverage.members.toLocaleString()} companies in the ${label} can be scored yet. Scoring needs financial statements, and these carry prices without them.`,
  });
}

export function renderScreener({ node, data, state, handlers }) {
  if (!data) {
    render(
      node,
      el('div', { class: 'card-head' }, el('h3', { class: 'card-title', text: 'Screener' })),
      el('p', { class: 'empty', text: 'Loading the warehouse…' }),
    );
    return;
  }

  if (data.error) {
    render(
      node,
      el('div', { class: 'card-head' }, el('h3', { class: 'card-title', text: 'Screener' })),
      el('p', { class: 'error-note', text: data.error }),
      el('p', {
        class: 'card-sub',
        text: 'Build it with:  node pipeline/extract.js --full  &&  npm run warehouse',
      }),
    );
    return;
  }

  const quadrant = state.quadrant ?? 'all';
  const rows = data.rows.filter((row) => inQuadrant(row, quadrant)).sort((a, b) => {
    const column = COLUMNS.find((c) => c.key === state.sortKey) ?? COLUMNS[4];
    const av = cellValue(a, column);
    const bv = cellValue(b, column);
    // Nulls always sort last, whichever direction the column is going.
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    const cmp = typeof av === 'string' ? av.localeCompare(bv) : av - bv;
    return state.sortDir === 'asc' ? cmp : -cmp;
  });

  const header = el(
    'tr',
    {},
    ...COLUMNS.map((column) =>
      el(
        'th',
        {
          scope: 'col',
          class: 'sortable',
          style: column.align === 'left' ? { textAlign: 'left' } : null,
          'aria-sort': state.sortKey === column.key ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none',
          onclick: () => handlers.onSort(column.key),
        },
        el('span', { text: column.label }),
        state.sortKey === column.key
          ? el('span', { class: 'sort-caret', 'aria-hidden': 'true', text: state.sortDir === 'asc' ? ' ▲' : ' ▼' })
          : null,
      ),
    ),
  );

  const body = el(
    'tbody',
    {},
    ...rows.map((row) =>
      el(
        'tr',
        {},
        ...COLUMNS.map((column) => {
          const value = cellValue(row, column);
          const text = formatCell(value, column.kind);

          if (column.kind === 'symbol') {
            return el(
              'th',
              { scope: 'row' },
              el('button', {
                class: 'symbol-link',
                type: 'button',
                text: row.symbol,
                onclick: () => handlers.onSelectSymbol(row.symbol),
              }),
            );
          }
          if (column.kind === 'basis') {
            return el('td', { style: { textAlign: 'left' } }, el('span', { class: 'tag', text: row.scoring_basis }));
          }
          if (column.kind === 'score' || column.kind === 'pillar') {
            return el('td', {
              text,
              style: { color: scoreTone(value), fontWeight: column.kind === 'score' ? '700' : '600' },
            });
          }
          return el('td', { text, style: column.align === 'left' ? { textAlign: 'left' } : null });
        }),
      ),
    ),
  );

  render(
    node,
    el(
      'div',
      { class: 'card-head' },
      el('h3', { class: 'card-title', text: 'Screener' }),
      el('span', {
        class: 'card-sub',
        style: { marginBottom: 0 },
        text: `${rows.length} of ${data.total} securities · scored from the warehouse`,
      }),
    ),
    el(
      'div',
      { class: 'filter-row', style: { marginBottom: '14px' } },
      el(
        'div',
        { class: 'filter-group' },
        el('span', { class: 'filter-label', text: 'Index' }),
        el(
          'div',
          { class: 'segmented' },
          ...[
            ['all', 'All'],
            ['sp500', 'S&P 500'],
            ['nasdaq', 'Nasdaq'],
            ['russell2000', 'Russell 2000'],
          ].map(([value, label]) =>
            el('button', {
              type: 'button',
              text: label,
              'aria-pressed': String(state.index === value),
              onclick: () => handlers.onFilter({ index: value }),
            }),
          ),
        ),
      ),
      el(
        'div',
        { class: 'filter-group' },
        el('span', { class: 'filter-label', text: 'Basis' }),
        el(
          'div',
          { class: 'segmented' },
          ...[
            ['all', 'All'],
            ['standard', 'Operating'],
            ['reit', 'REITs'],
          ].map(([value, label]) =>
            el('button', {
              type: 'button',
              text: label,
              'aria-pressed': String(state.basis === value),
              onclick: () => handlers.onFilter({ basis: value }),
            }),
          ),
        ),
      ),
      el(
        'div',
        { class: 'filter-group' },
        el('span', { class: 'filter-label', text: 'Sector' }),
        el(
          'select',
          {
            class: 'picker',
            style: { maxWidth: '220px' },
            'aria-label': 'Filter by sector',
            onchange: (event) => handlers.onFilter({ sector: event.target.value }),
          },
          el('option', { value: 'all', selected: state.sector === 'all', text: 'All sectors' }),
          ...data.sectors.map((sector) =>
            el('option', { value: sector, selected: state.sector === sector, text: sector }),
          ),
        ),
      ),
    ),
    el(
      'div',
      { class: 'filter-row', style: { marginBottom: '14px' } },
      el(
        'div',
        { class: 'filter-group' },
        el('span', { class: 'filter-label', text: 'Quality and price' }),
        el(
          'div',
          { class: 'segmented' },
          ...QUADRANTS.map(([key, label, title]) =>
            el('button', {
              type: 'button',
              text: label,
              title,
              'aria-pressed': String(quadrant === key),
              onclick: () => handlers.onQuadrant(key),
            }),
          ),
        ),
      ),
    ),
    coverageNote(data.coverage),
    quadrantChart(data.rows, quadrant, handlers),
    el('div', { class: 'table-scroll screener-scroll' }, el('table', { class: 'data screener' }, el('thead', {}, header), body)),
    el('p', {
      class: 'card-sub',
      style: { marginTop: '12px', marginBottom: 0 },
      text:
        'REIT rows are priced on P/FFO and operating companies on P/E, the column shows whichever applies. ' +
        'Scores are screening heuristics, not investment advice.',
    }),
  );
}
