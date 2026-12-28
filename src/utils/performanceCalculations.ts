import type { Transaction, PriceHistoryMap, TickerPriceHistory } from '../types';
import { CASH_TICKER_PREFIX, isIncomeDirection } from '../types';
import { priceAt } from './priceHistory';
import { cashTimeline, type BrokerCash } from './brokerCashHistory';

// Builds value-over-time series for assets, portfolios and net worth by
// combining the transaction log (holdings by date) with the local price
// history (close price by date, carry-forward).

export interface ValuePoint {
    date: string; // YYYY-MM-DD
    value: number;
}

type Timeline = Array<[string, number]>; // [date, cumulative quantity] ascending

/**
 * Which portfolios a computation is scoped to: one id, several (a parent/child
 * group), or `undefined` for the whole account. An empty array scopes to
 * nothing, which yields an empty series rather than the whole account.
 */
export type PortfolioScope = string | string[];

/** null = no scoping at all (every transaction counts). */
function scopeMatcher(scope?: PortfolioScope): ((portfolioId?: string) => boolean) | null {
    if (scope === undefined) return null;
    const ids = new Set(Array.isArray(scope) ? scope : [scope]);
    return (portfolioId?: string) => !!portfolioId && ids.has(portfolioId);
}

/** Cumulative quantity per ticker over time (Buy/Sell only). */
export function buildHoldingsTimeline(
    transactions: Transaction[],
    portfolioId?: PortfolioScope
): Map<string, Timeline> {
    const inScope = scopeMatcher(portfolioId);
    const grouped = new Map<string, Transaction[]>();
    for (const tx of transactions) {
        if (isIncomeDirection(tx.direction || 'Buy')) continue;
        if (inScope && !inScope(tx.portfolioId)) continue;
        const key = tx.ticker.toUpperCase();
        const list = grouped.get(key);
        if (list) list.push(tx); else grouped.set(key, [tx]);
    }

    const result = new Map<string, Timeline>();
    for (const [ticker, txs] of grouped) {
        txs.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
        const timeline: Timeline = [];
        let qty = 0;
        for (const tx of txs) {
            const amount = Number(tx.amount) || 0;
            qty += (tx.direction || 'Buy') === 'Buy' ? amount : -amount;
            const date = (tx.date || '').slice(0, 10);
            if (timeline.length > 0 && timeline[timeline.length - 1][0] === date) {
                timeline[timeline.length - 1][1] = qty;
            } else {
                timeline.push([date, qty]);
            }
        }
        result.set(ticker, timeline);
    }
    return result;
}

function valueAtOrBefore(timeline: Timeline, date: string): number {
    let lo = 0, hi = timeline.length - 1, ans = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (timeline[mid][0] <= date) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
    }
    return ans >= 0 ? timeline[ans][1] : 0;
}

export const qtyAt = valueAtOrBefore;

/** Last transaction price on or before `date` (fallback when no history exists). */
function buildTxPriceTimeline(transactions: Transaction[], ticker: string): Timeline {
    const timeline: Timeline = [];
    const txs = transactions
        .filter(t => t.ticker.toUpperCase() === ticker && !isIncomeDirection(t.direction || 'Buy'))
        .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    for (const tx of txs) {
        const date = (tx.date || '').slice(0, 10);
        const price = Number(tx.price) || 0;
        if (timeline.length > 0 && timeline[timeline.length - 1][0] === date) {
            timeline[timeline.length - 1][1] = price;
        } else {
            timeline.push([date, price]);
        }
    }
    return timeline;
}

/**
 * Portfolio (or whole-account when portfolioId is omitted) value over time:
 * for each axis date, Σ over tickers of qty(date) × price(date).
 * Price resolution per ticker: cash tickers are worth 1; otherwise the price
 * history with carry-forward; otherwise the last transaction price (assets
 * without any history yet, e.g. CPRAM before snapshots accumulate).
 */
export function getPortfolioValueSeries(
    transactions: Transaction[],
    priceHistory: PriceHistoryMap,
    opts: { portfolioId?: PortfolioScope; from?: string; to?: string } = {}
): ValuePoint[] {
    const holdings = buildHoldingsTimeline(transactions, opts.portfolioId);
    if (holdings.size === 0) return [];

    // Date axis: union of history dates and transaction dates of involved tickers
    const dates = new Set<string>();
    let firstTxDate: string | null = null;
    for (const [ticker, timeline] of holdings) {
        if (timeline.length > 0) {
            const first = timeline[0][0];
            if (firstTxDate === null || first < firstTxDate) firstTxDate = first;
            for (const [date] of timeline) dates.add(date);
        }
        const history = priceHistory[ticker];
        if (history) for (const [date] of history.points) dates.add(date);
    }
    if (firstTxDate === null) return [];

    const from = opts.from && opts.from > firstTxDate ? opts.from : firstTxDate;
    const to = opts.to ?? '9999-12-31';
    const axis = Array.from(dates).filter(d => d >= from && d <= to).sort();

    const txPriceCache = new Map<string, Timeline>();
    const series: ValuePoint[] = [];
    for (const date of axis) {
        let total = 0;
        for (const [ticker, timeline] of holdings) {
            const qty = valueAtOrBefore(timeline, date);
            if (qty <= 0) continue;
            let price: number | null;
            if (ticker.startsWith(CASH_TICKER_PREFIX)) {
                price = 1;
            } else {
                price = priceAt(priceHistory[ticker], date);
                if (price === null) {
                    let txPrices = txPriceCache.get(ticker);
                    if (!txPrices) {
                        txPrices = buildTxPriceTimeline(transactions, ticker);
                        txPriceCache.set(ticker, txPrices);
                    }
                    price = valueAtOrBefore(txPrices, date);
                }
            }
            total += qty * price;
        }
        series.push({ date, value: total });
    }
    return series;
}

/**
 * Net external cash flow per date (Buy cost minus Sell proceeds, scoped by
 * portfolioId). A Buy injects external cash into the scope's value (the
 * money used to pay for it isn't part of the value series), a Sell removes
 * it (proceeds leave the scope). Coupons/dividends count as negative flows
 * too: cash generated by the scope that leaves it — so TWR-style returns
 * credit distributions as performance instead of ignoring them (a bond's
 * clean-price series alone would understate its total return and Sharpe).
 */
export function getCashFlowsByDate(
    transactions: Transaction[],
    portfolioId?: PortfolioScope,
    opts: { includeDistributions?: boolean } = {}
): Map<string, number> {
    const includeDistributions = opts.includeDistributions ?? true;
    const inScope = scopeMatcher(portfolioId);
    const flows = new Map<string, number>();
    for (const tx of transactions) {
        if (inScope && !inScope(tx.portfolioId)) continue;
        if (!includeDistributions && isIncomeDirection(tx.direction || 'Buy')) continue;
        const date = (tx.date || '').slice(0, 10);
        const cost = (Number(tx.amount) || 0) * (Number(tx.price) || 0);
        const sign = (tx.direction || 'Buy') === 'Buy' ? 1 : -1;
        flows.set(date, (flows.get(date) || 0) + sign * cost);
    }
    return flows;
}

/**
 * Per-unit distribution flows for a single asset: each coupon/dividend of
 * `ticker` divided by the units held on that date, as a negative flow (cash
 * leaving the scope). Combined with the close-price series this makes
 * asset-scope returns total-return instead of price-only.
 */
export function getAssetDistributionFlows(
    transactions: Transaction[],
    ticker: string
): Map<string, number> {
    const key = ticker.toUpperCase();
    const holdings = buildHoldingsTimeline(transactions).get(key);
    const flows = new Map<string, number>();
    if (!holdings) return flows;
    for (const tx of transactions) {
        if (!isIncomeDirection(tx.direction || 'Buy')) continue;
        if (tx.ticker.toUpperCase() !== key) continue;
        const date = (tx.date || '').slice(0, 10);
        const amount = (Number(tx.amount) || 0) * (Number(tx.price) || 0);
        const qty = qtyAt(holdings, date);
        if (amount <= 0 || qty <= 0) continue;
        flows.set(date, (flows.get(date) || 0) - amount / qty);
    }
    return flows;
}

/**
 * Windowed flow lookup: net flow in the (fromExclusive, toInclusive] date
 * window. Exact-date lookups would silently drop flows dated between two axis
 * points (e.g. a coupon paid on a Saturday, when the price history has no
 * point), so returns are always computed against the aggregated window.
 */
function buildFlowWindow(cashFlows: Map<string, number>): (fromExclusive: string, toInclusive: string) => number {
    const dates = Array.from(cashFlows.keys()).sort();
    const prefix: number[] = [];
    let run = 0;
    for (const d of dates) { run += cashFlows.get(d)!; prefix.push(run); }
    const cumAt = (date: string): number => {
        let lo = 0, hi = dates.length - 1, ans = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (dates[mid] <= date) { ans = mid; lo = mid + 1; }
            else hi = mid - 1;
        }
        return ans >= 0 ? prefix[ans] : 0;
    };
    return (fromExclusive, toInclusive) => cumAt(toInclusive) - cumAt(fromExclusive);
}

/**
 * Time-Weighted Return (%) over a value series, given external cash flows by
 * date. Links daily returns with the window's flows removed from the
 * numerator, so contributions/withdrawals don't distort the result (unlike a
 * simple first-vs-last % change, which is money-weighted). Distributions,
 * being negative flows, are credited as return on their pay date.
 */
export function computeTWR(series: ValuePoint[], cashFlows: Map<string, number>): number {
    if (series.length < 2) return 0;
    const flowIn = buildFlowWindow(cashFlows);
    let factor = 1;
    for (let i = 1; i < series.length; i++) {
        const prev = series[i - 1].value;
        if (prev <= 0) continue;
        const cf = flowIn(series[i - 1].date, series[i].date);
        factor *= (series[i].value - cf) / prev;
    }
    return (factor - 1) * 100;
}

export interface ReturnStats {
    twrPct: number;
    annualizedReturnPct: number;
    annualizedVolatilityPct: number | null; // null with too few points
    sharpe: number | null;                  // null when volatility is 0/unknown
    /**
     * Sharpe against the *historical* risk-free rate (`riskFreeSeries`, e.g.
     * the ECB deposit facility rate): each return period is compared with the
     * rate in force over those very days. Null without a series or volatility.
     */
    sharpeHistorical: number | null;
    /** Time-weighted average of that rate (%/yr) over the days actually invested. */
    avgRiskFreePct: number | null;
    maxDrawdownPct: number;                 // ≤ 0
    maxDrawdownDate: string | null;
    /** Distance (%) from the high-water mark right now; ≤ 0, 0 at a new high. */
    currentDrawdownPct: number;
    /** Date of the current high-water mark. */
    peakDate: string | null;
    /** Days spent below that mark. */
    underwaterDays: number;
    years: number;
}

/**
 * Flow-adjusted period return factors (the same daily factors TWR links):
 * factor[i] applies over (dates[i-1], dates[i]] with external flows removed,
 * so deposits/withdrawals don't show up as gains or losses. Exposed so other
 * consumers (e.g. the Monte Carlo bootstrap) can reuse the exact return
 * stream Performance is built on.
 */
export function computeFlowAdjustedFactors(
    series: ValuePoint[],
    cashFlows: Map<string, number>
): { factors: number[]; dates: string[]; starts: string[] } {
    const factors: number[] = [];
    const dates: string[] = [];
    // starts[i] is the opening date of the period factor[i] covers — not
    // always dates[i-1]: stretches with nothing invested are skipped.
    const starts: string[] = [];
    if (series.length < 2) return { factors, dates, starts };
    const flowIn = buildFlowWindow(cashFlows);
    for (let i = 1; i < series.length; i++) {
        const prev = series[i - 1].value;
        if (prev <= 0) continue;
        const cf = flowIn(series[i - 1].date, series[i].date);
        factors.push((series[i].value - cf) / prev);
        dates.push(series[i].date);
        starts.push(series[i - 1].date);
    }
    return { factors, dates, starts };
}

/**
 * Monthly log-returns aggregated from flow-adjusted factors: factors are
 * grouped by calendar month ('YYYY-MM') and their logs summed. The first and
 * last month are dropped as partial (they'd understate that month's move).
 * Non-positive factors (total loss) abort the month — it is skipped.
 */
export function aggregateMonthlyLogReturns(factors: number[], dates: string[]): number[] {
    if (factors.length === 0) return [];
    const byMonth = new Map<string, number>();
    const skipMonths = new Set<string>();
    for (let i = 0; i < factors.length; i++) {
        const month = dates[i].slice(0, 7);
        if (factors[i] <= 0) { skipMonths.add(month); continue; }
        byMonth.set(month, (byMonth.get(month) || 0) + Math.log(factors[i]));
    }
    const months = Array.from(byMonth.keys()).sort();
    // Drop partial edge months only when there's enough left to matter.
    const trimmed = months.length > 3 ? months.slice(1, -1) : months;
    return trimmed.filter(m => !skipMonths.has(m)).map(m => byMonth.get(m)!);
}

/** One point of the underwater curve: distance (%) from the running peak. */
export interface DrawdownPoint {
    date: string;
    /** ≤ 0; exactly 0 on a new high-water mark. */
    ddPct: number;
}

export interface DrawdownAnalysis {
    /** Underwater curve over the whole series, first point included (0%). */
    curve: DrawdownPoint[];
    /** Distance (%) of the last point from its high-water mark. ≤ 0. */
    currentDrawdownPct: number;
    /** Date the current high-water mark was set (null on an empty stream). */
    peakDate: string | null;
    /** Days since that peak; 0 when the last point *is* the peak. */
    underwaterDays: number;
    /** Longest stretch (days) spent below a peak before getting back to it. */
    longestUnderwaterDays: number;
    /** Gain (%) still needed to climb back to the peak. ≥ 0. */
    recoveryNeededPct: number;
    /** Largest peak-to-trough loss (%), ≤ 0. */
    maxDrawdownPct: number;
    /** Trough date of the largest drawdown. */
    maxDrawdownDate: string | null;
    /** Date of the peak the largest drawdown fell from. */
    maxDrawdownPeakDate: string | null;
    /** Date that drawdown was fully recovered; null while still under water. */
    maxDrawdownRecoveryDate: string | null;
}

const MS_PER_DAY = 86400000;

function daysBetween(from: string, to: string): number {
    const diff = Date.parse(to) - Date.parse(from);
    return Number.isFinite(diff) ? Math.max(0, Math.round(diff / MS_PER_DAY)) : 0;
}

/**
 * Walks the flow-adjusted return index and measures every distance from the
 * running high-water mark. Because the index is built from the same factors
 * TWR links (external flows removed), money paid in or taken out never moves
 * the peak nor opens a drawdown: only actual gains and losses do.
 */
function walkDrawdown(factors: number[], dates: string[], startDate: string): DrawdownAnalysis {
    const empty: DrawdownAnalysis = {
        curve: [], currentDrawdownPct: 0, peakDate: null, underwaterDays: 0,
        longestUnderwaterDays: 0, recoveryNeededPct: 0, maxDrawdownPct: 0,
        maxDrawdownDate: null, maxDrawdownPeakDate: null, maxDrawdownRecoveryDate: null,
    };
    if (factors.length === 0) return empty;

    const curve: DrawdownPoint[] = [{ date: startDate, ddPct: 0 }];
    let index = 1, peak = 1;
    let peakDate = startDate;
    let maxDD = 0, maxDDDate: string | null = null, maxDDPeakDate: string | null = null;
    let maxDDRecoveryDate: string | null = null;
    // Set while the max drawdown found so far is still under water, so a later
    // return to that peak can stamp the recovery date.
    let awaitingRecovery = false;
    let longestUnderwaterDays = 0;

    for (let i = 0; i < factors.length; i++) {
        index *= factors[i];
        const date = dates[i];
        if (index >= peak) {
            longestUnderwaterDays = Math.max(longestUnderwaterDays, daysBetween(peakDate, date));
            if (awaitingRecovery) { maxDDRecoveryDate = date; awaitingRecovery = false; }
            peak = index;
            peakDate = date;
        }
        const dd = index / peak - 1;
        if (dd < maxDD) {
            maxDD = dd;
            maxDDDate = date;
            maxDDPeakDate = peakDate;
            maxDDRecoveryDate = null;
            awaitingRecovery = true;
        }
        curve.push({ date, ddPct: dd * 100 });
    }

    const lastDate = dates[dates.length - 1];
    const currentDD = index / peak - 1;
    return {
        curve,
        currentDrawdownPct: currentDD * 100,
        peakDate,
        underwaterDays: daysBetween(peakDate, lastDate),
        longestUnderwaterDays: Math.max(longestUnderwaterDays, daysBetween(peakDate, lastDate)),
        recoveryNeededPct: (peak / index - 1) * 100,
        maxDrawdownPct: maxDD * 100,
        maxDrawdownDate: maxDDDate,
        maxDrawdownPeakDate: maxDDPeakDate,
        maxDrawdownRecoveryDate: maxDDRecoveryDate,
    };
}

/**
 * Drawdown view of a value series: how far the flow-adjusted return index sits
 * below its high-water mark, now and over time. Deposits and withdrawals are
 * stripped exactly as in TWR — new money invested doesn't set a new peak, and
 * disinvesting doesn't dig a drawdown — so the numbers answer "how much have I
 * lost from my best moment", not "how much has my balance changed".
 *
 * `recoveryNeededEur` converts the missing gain into euro at today's capital:
 * what the scope must earn *from here* to be back at the mark (comparing raw
 * euro against the peak would be meaningless once the capital base changed).
 */
export function computeDrawdownAnalysis(
    series: ValuePoint[],
    cashFlows: Map<string, number>
): (DrawdownAnalysis & { recoveryNeededEur: number | null }) | null {
    if (series.length < 2) return null;
    const { factors, dates } = computeFlowAdjustedFactors(series, cashFlows);
    if (factors.length === 0) return null;
    const analysis = walkDrawdown(factors, dates, series[0].date);
    const lastValue = series[series.length - 1].value;
    return {
        ...analysis,
        recoveryNeededEur: lastValue > 0 ? lastValue * (analysis.recoveryNeededPct / 100) : null,
    };
}

/**
 * Cumulative time-weighted return (%) by date, 0 on the first one: the curve
 * whose last point is computeTWR. Buys and sells don't move it, only gains and
 * losses do.
 */
export function getReturnSeries(series: ValuePoint[], cashFlows: Map<string, number>): ValuePoint[] {
    if (series.length === 0) return [];
    const { factors, dates } = computeFlowAdjustedFactors(series, cashFlows);
    const out: ValuePoint[] = [{ date: series[0].date, value: 0 }];
    let index = 1;
    factors.forEach((f, i) => {
        index *= f;
        out.push({ date: dates[i], value: (index - 1) * 100 });
    });
    return out;
}

/** One step of a rate history: `ratePct` (%/yr) applies from `date` until the next point. */
export interface RatePoint {
    date: string;
    ratePct: number;
}

/**
 * Log-growth of one euro left at the risk-free rate over (from, to]: the rate
 * history is a step function, and each stretch compounds as
 * (1 + r)^(days/365.25) — so a constant r% over a year grows by exactly r%.
 * Dates before the first point use the first known rate. `rates` must be
 * sorted by date.
 */
export function riskFreeLogGrowth(rates: RatePoint[], from: string, to: string): number {
    if (rates.length === 0) return 0;
    const start = Date.parse(from), end = Date.parse(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;

    // Last change at or before `from` (binary search); 0 when `from` predates the series.
    let lo = 0, hi = rates.length - 1, idx = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (rates[mid].date <= from) { idx = mid; lo = mid + 1; } else { hi = mid - 1; }
    }

    let log = 0, cursor = start;
    for (let i = idx; i < rates.length && cursor < end; i++) {
        const next = i + 1 < rates.length ? Date.parse(rates[i + 1].date) : Infinity;
        const segEnd = Math.min(end, next);
        if (segEnd <= cursor) continue;
        const r = rates[i].ratePct / 100;
        if (r > -1) log += Math.log1p(r) * ((segEnd - cursor) / MS_PER_DAY / 365.25);
        cursor = segEnd;
    }
    return log;
}

/**
 * Return/risk metrics on the flow-adjusted return stream (same daily factors
 * TWR links, so deposits/withdrawals don't show up as gains or losses):
 * annualized return and volatility, Sharpe (vs `riskFreePct`, default 0) and
 * max drawdown measured on the TWR index — NOT on the raw value series, where
 * a withdrawal would read as a crash.
 */
export function computeReturnStats(
    series: ValuePoint[],
    cashFlows: Map<string, number>,
    opts: { riskFreePct?: number; riskFreeSeries?: RatePoint[]; minReturns?: number } = {}
): ReturnStats | null {
    if (series.length < 2) return null;
    const { factors, dates, starts } = computeFlowAdjustedFactors(series, cashFlows);
    if (factors.length === 0) return null;

    const msPerYear = 365.25 * 86400000;
    const years = Math.max(
        (Date.parse(series[series.length - 1].date) - Date.parse(series[0].date)) / msPerYear,
        1 / 365.25
    );

    const drawdown = walkDrawdown(factors, dates, series[0].date);

    const totalFactor = factors.reduce((a, b) => a * b, 1);
    const twrPct = (totalFactor - 1) * 100;
    const annualizedReturnPct = totalFactor > 0
        ? (Math.pow(totalFactor, 1 / years) - 1) * 100
        : -100;

    // Annualized volatility from log-returns; the axis is irregular (business
    // days, monthly NAVs, gaps), so periods-per-year is estimated from the
    // actual observation density instead of assuming 252.
    const minReturns = opts.minReturns ?? 5;
    const logrets = factors.filter(f => f > 0).map(f => Math.log(f));
    let annualizedVolatilityPct: number | null = null;
    if (logrets.length >= minReturns) {
        const mean = logrets.reduce((a, b) => a + b, 0) / logrets.length;
        const variance = logrets.reduce((a, r) => a + (r - mean) * (r - mean), 0) / (logrets.length - 1);
        const periodsPerYear = logrets.length / years;
        annualizedVolatilityPct = Math.sqrt(variance) * Math.sqrt(periodsPerYear) * 100;
    }

    const riskFree = opts.riskFreePct ?? 0;
    // 1e-6 %: below floating-point noise a Sharpe ratio is meaningless
    const sharpe = annualizedVolatilityPct !== null && annualizedVolatilityPct > 1e-6
        ? (annualizedReturnPct - riskFree) / annualizedVolatilityPct
        : null;

    // Historical Sharpe: every period is set against what the risk-free rate
    // paid over those same days. The rate only accrues while something was
    // invested (periods with no capital have no factor), so a year sat out in
    // cash is not charged against the return, and money put to work in a 4%
    // world is judged against 4%, not against today's rate.
    let sharpeHistorical: number | null = null;
    let avgRiskFreePct: number | null = null;
    const rfSeries = opts.riskFreeSeries;
    if (rfSeries && rfSeries.length > 0) {
        let rfLogTotal = 0, investedDays = 0;
        const excess: number[] = [];
        for (let i = 0; i < factors.length; i++) {
            if (factors[i] <= 0) continue;
            const rfLog = riskFreeLogGrowth(rfSeries, starts[i], dates[i]);
            rfLogTotal += rfLog;
            investedDays += daysBetween(starts[i], dates[i]);
            excess.push(Math.log(factors[i]) - rfLog);
        }
        if (investedDays > 0) {
            avgRiskFreePct = Math.expm1(rfLogTotal / (investedDays / 365.25)) * 100;
        }
        if (excess.length >= minReturns && totalFactor > 0) {
            const mean = excess.reduce((a, b) => a + b, 0) / excess.length;
            const variance = excess.reduce((a, r) => a + (r - mean) * (r - mean), 0) / (excess.length - 1);
            const excessVolPct = Math.sqrt(variance) * Math.sqrt(excess.length / years) * 100;
            // Same annualization basis as annualizedReturnPct (calendar span).
            const rfAnnualizedPct = Math.expm1(rfLogTotal / years) * 100;
            if (excessVolPct > 1e-6) {
                sharpeHistorical = (annualizedReturnPct - rfAnnualizedPct) / excessVolPct;
            }
        }
    }

    return {
        twrPct,
        annualizedReturnPct,
        annualizedVolatilityPct,
        sharpe,
        sharpeHistorical,
        avgRiskFreePct,
        maxDrawdownPct: drawdown.maxDrawdownPct,
        maxDrawdownDate: drawdown.maxDrawdownDate,
        currentDrawdownPct: drawdown.currentDrawdownPct,
        peakDate: drawdown.peakDate,
        underwaterDays: drawdown.underwaterDays,
        years,
    };
}

/** Close-price series for a single ticker within an optional range. */
export function getAssetPriceSeries(
    ticker: string,
    priceHistory: PriceHistoryMap,
    opts: { from?: string; to?: string } = {}
): ValuePoint[] {
    const history = priceHistory[ticker.toUpperCase()];
    if (!history) return [];
    const from = opts.from ?? '0000-01-01';
    const to = opts.to ?? '9999-12-31';
    return history.points
        .filter(([date]) => date >= from && date <= to)
        .map(([date, price]) => ({ date, value: price }));
}

/**
 * Annualized realized volatility (%) from a ticker's close-price history.
 * Std-dev of consecutive log-returns, annualized by granularity
 * (√252 for 'D', √12 for 'M'). Returns null when there aren't enough points
 * (no downloaded volatility and too little history → caller falls back to the
 * asset-class estimate).
 */
export function computeRealizedVolatility(
    history: TickerPriceHistory | undefined,
    opts: { minPoints?: number; lookbackYears?: number } = {}
): number | null {
    const minPoints = opts.minPoints ?? 8;
    const lookbackYears = opts.lookbackYears ?? 2;
    if (!history || !history.points || history.points.length < minPoints + 1) return null;

    // Keep only the recent window so the estimate reflects current volatility.
    let points = history.points;
    const lastDate = points[points.length - 1][0];
    const cutoff = new Date(lastDate);
    cutoff.setFullYear(cutoff.getFullYear() - lookbackYears);
    const cutoffISO = cutoff.toISOString().slice(0, 10);
    const windowed = points.filter(([date]) => date >= cutoffISO);
    // Use the window only if it still has enough data; otherwise fall back to all points.
    if (windowed.length >= minPoints + 1) points = windowed;

    // Consecutive log-returns over positive prices.
    const returns: number[] = [];
    for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1][1];
        const curr = points[i][1];
        if (prev > 0 && curr > 0) returns.push(Math.log(curr / prev));
    }
    if (returns.length < minPoints) return null;

    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, r) => a + (r - mean) * (r - mean), 0) / (returns.length - 1);
    const stdDev = Math.sqrt(variance);

    const periodsPerYear = history.granularity === 'M' ? 12 : 252;
    return stdDev * Math.sqrt(periodsPerYear) * 100;
}

/**
 * Uninvested-proceeds timeline: cash received from sells/coupons that has not
 * yet been consumed by later buys, per date (floored at 0 — buys beyond the
 * bucket are funded by external deposits, which are not tracked). Used to make
 * the liquidity overlay time-varying, so a sell followed by a re-buy days
 * later doesn't paint a fake crash in the value chart.
 */
export function getUninvestedProceedsTimeline(
    transactions: Transaction[],
    portfolioId?: PortfolioScope
): Timeline {
    const inScope = scopeMatcher(portfolioId);
    const byDate = new Map<string, number>(); // +proceeds/income, -buy cost
    for (const tx of transactions) {
        if (inScope && !inScope(tx.portfolioId)) continue;
        const date = (tx.date || '').slice(0, 10);
        const cost = (Number(tx.amount) || 0) * (Number(tx.price) || 0);
        const sign = (tx.direction || 'Buy') === 'Buy' ? -1 : 1; // Sell/Dividend/Coupon add cash
        byDate.set(date, (byDate.get(date) || 0) + sign * cost);
    }
    const timeline: Timeline = [];
    let bucket = 0;
    for (const [date, delta] of Array.from(byDate.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
        bucket = Math.max(0, bucket + delta);
        timeline.push([date, bucket]);
    }
    return timeline;
}

/**
 * Net worth = all portfolios/transactions combined, plus an optional liquidity
 * overlay. Liquidity has no history of its own, so it is anchored to today's
 * broker cash and varied backwards using the uninvested-proceeds timeline:
 * right after a sell the proceeds stay in the series as cash instead of
 * vanishing until the next buy.
 *
 * With `cash`, brokers whose movements are known (linked to YNAB) use their
 * real balance of each day instead, so a buy only turns cash into securities;
 * the others keep the estimate above. `liquidity` is then ignored.
 */
export function getNetWorthSeries(
    transactions: Transaction[],
    priceHistory: PriceHistoryMap,
    opts: { from?: string; to?: string; liquidity?: number; cash?: BrokerCash[] } = {}
): ValuePoint[] {
    const base = getPortfolioValueSeries(transactions, priceHistory, { from: opts.from, to: opts.to });
    if (opts.cash) {
        const today = new Date().toISOString().slice(0, 10);
        const known = opts.cash.flatMap(c => {
            const timeline = cashTimeline(c, transactions, today);
            return timeline ? [{ brokerId: c.brokerId, current: c.current, timeline }] : [];
        });
        const knownIds = new Set(known.map(k => k.brokerId));
        // Brokers left out of `cash` must not feed the estimate with their sales.
        const estimatedIds = new Set(opts.cash.map(c => c.brokerId).filter(id => !knownIds.has(id)));
        const estimated = overlayLiquidity(
            base,
            transactions.filter(t => !t.brokerId || estimatedIds.has(t.brokerId)),
            opts.cash.reduce((s, c) => s + (estimatedIds.has(c.brokerId) ? c.current : 0), 0),
        );
        return estimated.map((p, i) => ({
            date: p.date,
            value: known.reduce((sum, k) => {
                // The last point is today's net worth, whatever day prices stop at.
                if (i === estimated.length - 1 && opts.to === undefined) return sum + k.current;
                // Before the first movement the balance is unknown: the opening one is kept.
                return sum + (p.date < k.timeline[0][0] ? k.timeline[0][1] : valueAtOrBefore(k.timeline, p.date));
            }, p.value),
        }));
    }
    return overlayLiquidity(base, transactions, opts.liquidity ?? 0);
}

function overlayLiquidity(base: ValuePoint[], transactions: Transaction[], liquidity: number): ValuePoint[] {
    if (liquidity === 0) return base;
    const proceeds = getUninvestedProceedsTimeline(transactions);
    const bucketEnd = proceeds.length > 0 ? proceeds[proceeds.length - 1][1] : 0;
    return base.map(p => {
        const bucketAt = valueAtOrBefore(proceeds, p.date);
        // Today's liquidity already contains today's uninvested proceeds:
        // shift the anchor so the overlay ends exactly at `liquidity`.
        const overlay = Math.max(0, liquidity - bucketEnd + bucketAt);
        return { date: p.date, value: p.value + overlay };
    });
}

/**
 * XIRR (%, annualized) of a value series seen from the investor: the starting
 * value is paid in on the first date, every external flow in between is paid
 * in (buys) or received (sells, and coupons/dividends when they are in
 * `cashFlows`), and the final value is received on the last date. Solves
 * NPV(r) = 0 on actual/365 day counts.
 *
 * `cashFlows` uses the same sign as getCashFlowsByDate (money into the scope
 * positive), so each flow is negated to become the investor's. Flows dated on
 * the first date are already inside the starting value and are skipped.
 * Returns null when there is nothing to solve (no capital, or no rate makes
 * the flows break even).
 */
export function computeXIRR(series: ValuePoint[], cashFlows: Map<string, number>): number | null {
    if (series.length < 2) return null;
    const first = series[0];
    const last = series[series.length - 1];
    const t0 = Date.parse(first.date);

    const flows: Array<{ years: number; amount: number }> = [];
    const yearsAt = (date: string) => (Date.parse(date) - t0) / (365 * MS_PER_DAY);
    if (first.value > 0) flows.push({ years: 0, amount: -first.value });
    for (const [date, flow] of cashFlows) {
        if (date <= first.date || date > last.date || flow === 0) continue;
        flows.push({ years: yearsAt(date), amount: -flow });
    }
    if (last.value > 0) flows.push({ years: yearsAt(last.date), amount: last.value });

    // A rate exists only when money goes both ways.
    if (!flows.some(f => f.amount < 0) || !flows.some(f => f.amount > 0)) return null;
    if (yearsAt(last.date) <= 0) return null;

    const npv = (r: number) => flows.reduce((sum, f) => sum + f.amount * Math.pow(1 + r, -f.years), 0);

    // Bracket the root, then bisect: slower than Newton but it cannot diverge
    // on the odd flow patterns (sell-everything, big late buys) real logs have.
    let lo = -0.9999;
    let hi = 1;
    let npvLo = npv(lo);
    let npvHi = npv(hi);
    while (npvLo * npvHi > 0 && hi < 1e6) {
        hi *= 4;
        npvHi = npv(hi);
    }
    if (!Number.isFinite(npvLo) || !Number.isFinite(npvHi) || npvLo * npvHi > 0) return null;

    for (let i = 0; i < 200 && hi - lo > 1e-10; i++) {
        const mid = (lo + hi) / 2;
        const npvMid = npv(mid);
        if (npvMid === 0) return mid * 100;
        if (npvLo * npvMid < 0) { hi = mid; npvHi = npvMid; }
        else { lo = mid; npvLo = npvMid; }
    }
    return ((lo + hi) / 2) * 100;
}
