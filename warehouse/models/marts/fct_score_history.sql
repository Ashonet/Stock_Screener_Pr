-- One row per symbol per scoring date, with the move since the previous score.
--
-- This is the clearest answer to "why a warehouse instead of calling the API?"
-- A live API can tell you what a company looks like now. It cannot tell you what
-- changed, because nobody stored yesterday.
select
    symbol,
    score_date,
    scoring_basis,
    overall_score,
    grade,
    coverage_pct,
    pillar_dividend,
    pillar_balance_sheet,
    pillar_growth,
    pillar_profitability,
    pillar_valuation,
    business_score,
    score_version,

    -- A change of scoring method moves every score at once for a reason that
    -- has nothing to do with any company. The move across that boundary is
    -- left null rather than reported.
    score_version is distinct from lag(score_version) over (partition by symbol order by score_date)
        and lag(score_date) over (partition by symbol order by score_date) is not null as method_changed,

    lag(overall_score) over (partition by symbol order by score_date) as previous_score,
    lag(grade)         over (partition by symbol order by score_date) as previous_grade,
    lag(score_date)    over (partition by symbol order by score_date) as previous_score_date,

    case when score_version = lag(score_version) over (partition by symbol order by score_date)
         then overall_score - lag(overall_score) over (partition by symbol order by score_date)
    end as score_change,
    score_version = lag(score_version) over (partition by symbol order by score_date)
        and grade is distinct from lag(grade) over (partition by symbol order by score_date) as grade_changed,

    row_number() over (partition by symbol order by score_date desc) = 1 as is_latest
from {{ ref('stg_score_history') }}
-- The market-cap floor. Applied before the window functions above, which is
-- what we want: they all partition by symbol, so dropping a symbol entirely
-- leaves every other symbol's history untouched.
where symbol not in ({{ below_market_cap_floor() }})
