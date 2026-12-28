import React, { useMemo } from 'react';
import type { PortfolioSummary, PriceHistoryMap, Transaction } from '../../types';
import type { BrokerCash } from '../../utils/brokerCashHistory';
import { getNetWorthSeries, type ValuePoint } from '../../utils/performanceCalculations';
import './Home.css';

const DAY = 86_400_000;
const isoDay = (d: Date) => d.toLocaleDateString('sv-SE');
const eur = (v: number) => `€${v.toLocaleString('en-IE', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const signedEur = (v: number) => `${v >= 0 ? '+' : '−'}${eur(Math.abs(v))}`;
const pct = (v: number | null | undefined, digits = 1) => v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}%`;

/** The last point on or before `date`. */
const valueAt = (series: ValuePoint[], date: string): number | null => {
    let v: number | null = null;
    for (const p of series) { if (p.date > date) break; v = p.value; }
    return v;
};

/** A filled area of the series, scaled to its own min/max. */
const Sparkline: React.FC<{ series: ValuePoint[]; up: boolean }> = ({ series, up }) => {
    if (series.length < 2) return null;
    const W = 600, H = 120;
    const values = series.map(p => p.value);
    const min = Math.min(...values), max = Math.max(...values);
    const span = max - min || 1;
    const pts = series.map((p, i) => [(i / (series.length - 1)) * W, H - 8 - ((p.value - min) / span) * (H - 16)]);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const color = up ? 'var(--color-success)' : 'var(--color-danger)';
    return (
        <svg className="home-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Net worth over the last 12 months">
            <defs>
                <linearGradient id="home-spark-fill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity="0.28" />
                    <stop offset="100%" stopColor={color} stopOpacity="0" />
                </linearGradient>
            </defs>
            <path d={`${line} L${W},${H} L0,${H} Z`} fill="url(#home-spark-fill)" />
            <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
    );
};

export const Kpi: React.FC<{ label: string; value: string; sub?: string; tone?: 'up' | 'down' | 'accent' }> = ({ label, value, sub, tone }) => (
    <div className="home-kpi">
        <span className="home-label">{label}</span>
        <span className={`home-kpi-value ${tone ? `is-${tone}` : ''}`}>{value}</span>
        {sub && <span className="home-kpi-sub">{sub}</span>}
    </div>
);

interface Props {
    label: string;
    transactions: Transaction[];
    priceHistory: PriceHistoryMap;
    summary: PortfolioSummary;
    /** Broker cash counted in. */
    liquidity: number;
    /** Money-weighted annual return since the start. */
    xirr: number | null;
    now: Date;
    /** Cash per broker, for the past balances; without it only today's cash is known. */
    cash?: BrokerCash[];
    cashSub?: string;
    cashAccent?: boolean;
    /** Shows the 12-month sparkline, opening the full history on click. */
    onOpenHistory?: () => void;
    /** Extra KPIs, after the standard ones. */
    children?: React.ReactNode;
}

/** Total value, how it changed over 1M/YTD/1Y, and the headline KPIs. Shared by Home and Stats. */
const WealthHero: React.FC<Props> = ({ label, transactions, priceHistory, summary, liquidity, xirr, now, cash, cashSub, cashAccent, onOpenHistory, children }) => {
    const netWorth = summary.totalValue + liquidity;
    const unrealized = summary.totalValue - summary.totalCost;
    const unrealizedPct = summary.totalCost > 0 ? (unrealized / summary.totalCost) * 100 : 0;

    const yearAgo = isoDay(new Date(now.getTime() - 365 * DAY));
    const nwSeries = useMemo(
        () => getNetWorthSeries(transactions, priceHistory, { from: yearAgo, liquidity, cash }),
        [transactions, priceHistory, yearAgo, liquidity, cash],
    );
    const lastNw = nwSeries[nwSeries.length - 1]?.value ?? netWorth;
    const changeSince = (date: string) => {
        const v = valueAt(nwSeries, date);
        return v == null || v <= 0 ? null : { abs: lastNw - v, rel: ((lastNw - v) / v) * 100 };
    };
    const monthChange = changeSince(isoDay(new Date(now.getTime() - 30 * DAY)));
    const ytdStart = `${now.getFullYear()}-01-01`;
    const ytdChange = changeSince(ytdStart);
    const yearChange = changeSince(yearAgo);

    const trendUp = (yearChange?.abs ?? monthChange?.abs ?? 0) >= 0;

    return (
        <section className={`home-card home-hero${onOpenHistory ? '' : ' home-hero-solo'}`}>
            <div className="home-hero-main">
                <span className="home-label">{label}</span>
                <span className="home-big">{eur(netWorth)}</span>
                <div className="home-deltas">
                    {([['1M', monthChange], ['YTD', ytdChange], ['1Y', yearChange]] as const).map(([period, c]) => (
                        <span key={period} className={`home-delta ${c == null ? '' : c.abs >= 0 ? 'is-up' : 'is-down'}`}>
                            <b>{period}</b> {c == null ? '—' : `${signedEur(c.abs)} · ${pct(c.rel)}`}
                        </span>
                    ))}
                </div>
                <span className="home-footnote">Change in {label.toLowerCase()}, deposits and withdrawals included</span>
            </div>
            {onOpenHistory && (
                <button type="button" className="home-spark-wrap" onClick={onOpenHistory} title="Open Performance">
                    <Sparkline series={nwSeries} up={trendUp} />
                    <span className="home-spark-caption">Last 12 months →</span>
                </button>
            )}
            <div className="home-kpis">
                <Kpi label="Invested" value={eur(summary.totalValue)} sub={`${netWorth > 0 ? ((summary.totalValue / netWorth) * 100).toFixed(0) : 0}% of ${label.toLowerCase()}`} />
                <Kpi label="Cash" value={eur(liquidity)} sub={cashSub} tone={cashAccent ? 'accent' : undefined} />
                <Kpi label="Unrealized gain" value={signedEur(unrealized)} sub={pct(unrealizedPct)} tone={unrealized >= 0 ? 'up' : 'down'} />
                <Kpi label="Annualized" value={pct(xirr)} sub="money-weighted, since start" tone={xirr == null ? undefined : xirr >= 0 ? 'up' : 'down'} />
                {children}
            </div>
        </section>
    );
};

export default WealthHero;
