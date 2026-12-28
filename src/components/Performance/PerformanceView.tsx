import React, { useEffect, useMemo, useState } from 'react';
import Chart from 'react-apexcharts';
import { usePortfolio } from '../../context/PortfolioContext';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { useEcbDepositRates } from '../../hooks/useEcbDepositRates';
import { getPortfolioValueSeries, getNetWorthSeries, getAssetPriceSeries, getCashFlowsByDate, getAssetDistributionFlows, getReturnSeries, computeTWR, computeXIRR, computeReturnStats, computeDrawdownAnalysis, type PortfolioScope } from '../../utils/performanceCalculations';
import { buildPortfolioTree } from '../../utils/portfolioGroups';
import { brokerCashOf } from '../../utils/brokerCashHistory';
import { analyzePurchases, groupPurchasesByDay } from '../../utils/purchaseTiming';
import ValueHistoryChart from './ValueHistoryChart';
import PurchaseTimingPanel from './PurchaseTimingPanel';
import AssetScopeToggles from '../Layout/AssetScopeToggles';
import '../Dashboard/Dashboard.css';

type RangeKey = '1M' | '6M' | '1Y' | 'MAX';

const RETURN_MODE_HELP: Record<'twr' | 'mwr' | 'xirr', string> = {
    twr: 'Time-Weighted Return: excludes the effect of cash deposits/withdrawals; coupons/dividends are counted as return (as if reinvested in the scope)',
    mwr: 'Money-Weighted Return: net gain (deposits/withdrawals stripped out) over capital deployed — on MAX it matches the Dashboard\'s Total Appreciation. Ignores when the money went in, and coupons/dividends',
    xirr: 'XIRR: annual internal rate of return on the dated flows — buys paid in, sells received, coupons/dividends received on their pay date (with Total return on), final value received. Weighs each euro by how long it was invested',
};

/** Scope key for transactions recorded without a broker. */
const UNASSIGNED_BROKER = '__none__';

const RANGE_MONTHS: Record<Exclude<RangeKey, 'MAX'>, number> = { '1M': 1, '6M': 6, '1Y': 12 };

function rangeFrom(range: RangeKey): string | undefined {
    if (range === 'MAX') return undefined;
    const d = new Date();
    d.setMonth(d.getMonth() - RANGE_MONTHS[range]);
    return d.toISOString().slice(0, 10);
}

const PerformanceView: React.FC = () => {
    // Scoped: respects the family/illiquid asset-scope toggles
    const { scopedTransactions: transactions, priceHistory, portfolios, scopedBrokers: brokers, assetSettings, refreshHistory, ynabConfig, ynabAccountMappings, brokerCashHistory, brokerCashSources, refreshBrokerCashHistory } = usePortfolio();

    // Scope: 'networth' | 'g:<parentId>' | 'p:<portfolioId>' | 'b:<brokerId>' | 'a:<ticker>'
    const [scope, setScope] = useState('networth');
    // Asset scope only: the value of my position in it (units held × price,
    // buys/sells as flows → TWR/MWR) or the bare unit price of the instrument.
    const [assetView, setAssetView] = useState<'position' | 'unit'>('position');
    const [range, setRange] = useState<RangeKey>('1Y');
    const [includeLiquidity, setIncludeLiquidity] = useState(true);
    // Chart in euro or as cumulative return. Until picked, only the scopes that
    // include their cash open in euro: elsewhere a buy would read as a gain.
    const [pickedChartMode, setPickedChartMode] = useState<'value' | 'return' | null>(null);
    const [returnMode, setReturnMode] = useState<'twr' | 'mwr' | 'xirr'>('twr');
    // Total return (coupons/dividends credited on pay date) vs price-only.
    const [includeDistributions, setIncludeDistributions] = useState(true);
    // Underwater (distance-from-peak) chart under the value chart.
    const [showUnderwater, setShowUnderwater] = useState(false);
    // Buys marked on the value chart, coloured by how far below the high they were made.
    const [showPurchases, setShowPurchases] = useState(true);
    // Annual risk-free rate (%) used for Sharpe; persisted locally.
    const [riskFreeRate, setRiskFreeRate] = useLocalStorage<number>('portfolio_risk_free_rate', 0);
    // Historical ECB deposit facility rate, for the Sharpe that follows the
    // rates actually in force over the track record.
    const ecb = useEcbDepositRates();

    // Read the brokers' past cash from YNAB when a linked one has none, or it is
    // from another day. Once per visit: a failure must not retry in a loop.
    useEffect(() => {
        if (!ynabConfig?.apiKey) return;
        const today = new Date().toISOString().slice(0, 10);
        // Every linked broker, also those the scope chips hide right now.
        const stale = Object.keys(ynabAccountMappings).some(id => brokerCashHistory[id]?.fetchedAt.slice(0, 10) !== today);
        if (stale) void refreshBrokerCashHistory();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const hasHistory = Object.keys(priceHistory).length > 0;

    // Parent/child groups, so a group can be measured as the single portfolio
    // it effectively is. Every calculation below is already scope-aware
    // (`PortfolioScope` takes a list of ids), so a group is just the list of
    // its members — no separate code path, and no double counting: the select
    // is single-choice, a group or a member, never both.
    const groups = useMemo(() => buildPortfolioTree(portfolios).groups, [portfolios]);

    /** The portfolios the current scope covers, or undefined for the whole account. */
    const scopeIds = useMemo((): PortfolioScope | undefined => {
        if (scope.startsWith('p:')) return scope.slice(2);
        if (scope.startsWith('g:')) {
            const group = groups.find(g => g.parent.id === scope.slice(2));
            // A group that no longer exists (re-parented while selected) would
            // otherwise silently widen to the whole account.
            return group ? group.members.map(m => m.id) : [];
        }
        return undefined;
    }, [scope, groups]);

    const scopeLabel = useMemo(() => {
        if (scope === 'networth') return 'Net Worth';
        if (scope.startsWith('b:')) {
            const id = scope.slice(2);
            return id === UNASSIGNED_BROKER ? 'No broker' : brokers.find(b => b.id === id)?.name || 'Broker';
        }
        if (scope.startsWith('g:')) {
            const group = groups.find(g => g.parent.id === scope.slice(2));
            return group ? `${group.parent.name} (group)` : 'Group';
        }
        if (scope.startsWith('p:')) {
            return portfolios.find(p => p.id === scope.slice(2))?.name || 'Portfolio';
        }
        return scope.slice(2);
    }, [scope, groups, portfolios, brokers]);

    const isAssetScope = scope.startsWith('a:');
    // Unit-price view of a single instrument: no holdings, no flows of mine,
    // so TWR/MWR and the euro risk figures don't apply.
    const isUnitPrice = isAssetScope && assetView === 'unit';

    // Brokers that hold at least one transaction in the current asset scope,
    // plus a bucket for transactions recorded without a broker.
    const brokerOptions = useMemo(() => {
        const used = new Set(transactions.map(t => t.brokerId || UNASSIGNED_BROKER));
        const options = brokers.filter(b => used.has(b.id)).map(b => ({ id: b.id, name: b.name }));
        if (used.has(UNASSIGNED_BROKER)) options.push({ id: UNASSIGNED_BROKER, name: 'No broker' });
        return options;
    }, [brokers, transactions]);

    // Transactions the selected scope is made of. Portfolio/group scopes keep
    // the whole list and narrow it through `scopeIds`; broker and asset scopes
    // narrow the list itself, so every downstream calculation (value series,
    // flows, TWR, MWR, drawdown) runs on exactly that slice.
    const scopeTx = useMemo(() => {
        if (scope.startsWith('b:')) {
            const id = scope.slice(2);
            return transactions.filter(t => (t.brokerId || UNASSIGNED_BROKER) === id);
        }
        if (isAssetScope) {
            const ticker = scope.slice(2).toUpperCase();
            return transactions.filter(t => t.ticker.toUpperCase() === ticker);
        }
        return transactions;
    }, [scope, isAssetScope, transactions]);

    // Cash of the scope that the value chart counts (see brokerCashOf), and how
    // much of the brokers' liquidity on the Net Worth card it leaves out.
    const { scopeCash, uncountedCash } = useMemo(() => {
        const inScope = scope === 'networth' ? brokers
            : scope.startsWith('b:') ? brokers.filter(b => b.id === scope.slice(2)) : [];
        const scopeCash = brokerCashOf(inScope, brokerCashSources);
        const counted = scopeCash.reduce((s, c) => s + c.current, 0);
        return { scopeCash, uncountedCash: inScope.reduce((s, b) => s + (b.currentLiquidity || 0), 0) - counted };
    }, [scope, brokers, brokerCashSources]);
    const hasCash = scopeCash.some(c => c.current !== 0 || !!c.movements?.length);
    const estimatedCash = scopeCash.filter(c => c.current !== 0 && !c.movements?.length).length;

    const tickersWithHistory = useMemo(
        () => new Set(Object.keys(priceHistory)),
        [priceHistory]
    );

    const assetOptions = useMemo(() => {
        const tickers = new Set<string>();
        for (const t of Object.keys(priceHistory)) tickers.add(t);
        for (const s of assetSettings) tickers.add(s.ticker.toUpperCase());
        return Array.from(tickers).sort().map(ticker => ({
            ticker,
            label: assetSettings.find(s => s.ticker.toUpperCase() === ticker)?.label || ticker,
        }));
    }, [priceHistory, assetSettings]);

    const from = rangeFrom(range);

    // Series without the liquidity overlay: returns (TWR/MWR) are computed on
    // this one, because a constant cash overlay has no history and would dampen
    // every percentage toward zero.
    const baseSeries = useMemo(() => {
        if (isUnitPrice) {
            return getAssetPriceSeries(scope.slice(2), priceHistory, { from });
        }
        return getPortfolioValueSeries(scopeTx, priceHistory, { portfolioId: scopeIds, from });
    }, [scope, isUnitPrice, scopeIds, from, scopeTx, priceHistory]);

    // Value series: net worth and brokers optionally include their cash.
    const series = useMemo(() => (
        includeLiquidity && hasCash
            ? getNetWorthSeries(scopeTx, priceHistory, { from, cash: scopeCash })
            : baseSeries
    ), [includeLiquidity, hasCash, scopeCash, baseSeries, scopeTx, priceHistory, from]);

    const assetHistory = isAssetScope ? priceHistory[scope.slice(2).toUpperCase()] : undefined;
    const assetSource = isAssetScope
        ? assetSettings.find(s => s.ticker.toUpperCase() === scope.slice(2).toUpperCase())?.source
        : undefined;

    // Tickers held in the selected scope but with no price history yet (their
    // value falls back to the last transaction price → a flat line).
    // A Set rather than a predicate closure: the scope is consulted inside two
    // hot loops, and memoizing the data keeps the React Compiler able to track it.
    // null = no scoping at all, every transaction counts.
    const scopeIdSet = useMemo(() => (
        scopeIds === undefined ? null : new Set(Array.isArray(scopeIds) ? scopeIds : [scopeIds])
    ), [scopeIds]);

    const missingHistoryTickers = useMemo(() => {
        if (isAssetScope) return [];
        const tickers = new Set<string>();
        for (const tx of scopeTx) {
            if (scopeIdSet && !(tx.portfolioId && scopeIdSet.has(tx.portfolioId))) continue;
            const t = tx.ticker.toUpperCase();
            if (!t.startsWith('_') && !tickersWithHistory.has(t)) tickers.add(t);
        }
        return Array.from(tickers).sort();
    }, [isAssetScope, scopeIdSet, scopeTx, tickersWithHistory]);

    // Tickers in scope whose history is the clean price (corso secco): their
    // series value excludes accrued interest, while the Dashboard values them
    // at the tel-quel live price — totals can differ by the accrued part.
    const cleanBasisTickers = useMemo(() => {
        if (isAssetScope) return [];
        const tickers = new Set<string>();
        for (const tx of scopeTx) {
            if (scopeIdSet && !(tx.portfolioId && scopeIdSet.has(tx.portfolioId))) continue;
            const t = tx.ticker.toUpperCase();
            if (priceHistory[t]?.priceBasis === 'clean') tickers.add(t);
        }
        return Array.from(tickers).sort();
    }, [isAssetScope, scopeIdSet, scopeTx, priceHistory]);

    // Every buy of the scope within the charted dates, measured against the high
    // the instrument itself had reached (see purchaseTiming.ts).
    const purchases = useMemo(() => {
        if (series.length === 0) return [];
        const start = from ?? '';
        return analyzePurchases(
            scopeTx.filter(tx => (tx.date || '').slice(0, 10) >= start && (!scopeIdSet || (!!tx.portfolioId && scopeIdSet.has(tx.portfolioId)))),
            priceHistory
        );
    }, [series.length, from, scopeTx, scopeIdSet, priceHistory]);
    const purchaseDays = useMemo(() => groupPurchasesByDay(purchases), [purchases]);
    const assetLabel = (ticker: string) => assetSettings.find(s => s.ticker.toUpperCase() === ticker)?.label || ticker;

    const firstValue = series[0]?.value ?? 0;
    const lastValue = series[series.length - 1]?.value ?? 0;
    const delta = lastValue - firstValue;
    const deltaPct = firstValue > 0 ? (delta / firstValue) * 100 : 0;

    const twrPct = useMemo(() => {
        if (isUnitPrice) return null;
        const cashFlows = getCashFlowsByDate(scopeTx, scopeIds, { includeDistributions });
        return computeTWR(baseSeries, cashFlows);
    }, [baseSeries, scopeIds, isUnitPrice, scopeTx, includeDistributions]);

    // Risk metrics on the flow-adjusted return stream: deposits/withdrawals
    // are stripped from daily returns, so a disinvestment doesn't read as a
    // drawdown, while coupons/dividends are credited as return (unless the
    // total-return toggle is off → price-only). The unit-price view of an
    // asset uses per-unit distribution flows on top of the close-price series.
    const cashFlows = useMemo(() => (
        isUnitPrice
            ? (includeDistributions
                ? getAssetDistributionFlows(transactions, scope.slice(2))
                : new Map<string, number>())
            : getCashFlowsByDate(scopeTx, scopeIds, { includeDistributions })
    ), [scope, scopeIds, isUnitPrice, transactions, scopeTx, includeDistributions]);

    const chartMode = isUnitPrice ? 'value' : pickedChartMode ?? (scope === 'networth' ? 'value' : 'return');
    const returnSeries = useMemo(() => getReturnSeries(baseSeries, cashFlows), [baseSeries, cashFlows]);

    const returnStats = useMemo(
        () => computeReturnStats(baseSeries, cashFlows, { riskFreePct: riskFreeRate, riskFreeSeries: ecb.rates }),
        [baseSeries, cashFlows, riskFreeRate, ecb.rates]
    );

    // Distance from the high-water mark, measured on the same flow-adjusted
    // index: money paid in never sets a new peak and money taken out never digs
    // a drawdown, so these numbers answer "how far am I from my best moment"
    // rather than "how much has my balance changed".
    const drawdown = useMemo(
        () => computeDrawdownAnalysis(baseSeries, cashFlows),
        [baseSeries, cashFlows]
    );

    // Underwater curve: 0% on every new high, negative in between. Same axis
    // as the value chart, so the two read together.
    const underwaterOptions = {
        chart: {
            id: 'underwater-chart',
            background: 'transparent',
            toolbar: { show: false },
            animations: { enabled: false },
            zoom: { enabled: false, allowMouseWheelZoom: false },
            selection: { enabled: false }
        },
        theme: { mode: 'dark' as const },
        colors: ['#ef4444'],
        fill: {
            type: 'gradient',
            gradient: { shadeIntensity: 0.6, opacityFrom: 0.4, opacityTo: 0.03 }
        },
        dataLabels: { enabled: false },
        stroke: { curve: 'straight' as const, width: 2 },
        xaxis: { type: 'datetime' as const, labels: { style: { colors: '#9ca3af' } } },
        yaxis: {
            max: 0,
            labels: { formatter: (val: number) => `${val.toFixed(1)}%`, style: { colors: '#9ca3af' } }
        },
        tooltip: {
            theme: 'dark',
            x: { format: 'dd MMM yyyy' },
            y: { formatter: (val: number) => `${val.toFixed(2)}% from peak` }
        }
    };

    const underwaterSeries = [{
        name: 'From peak',
        data: (drawdown?.curve ?? []).map(p => ({ x: p.date, y: Math.round(p.ddPct * 100) / 100 }))
    }];

    const fmtEur = (v: number) => `€${v.toLocaleString(undefined, { maximumFractionDigits: isUnitPrice ? 2 : 0 })}`;
    // 0.005% below the mark still rounds to 0.00%: call that a new high.
    const atNewHigh = !!drawdown && drawdown.currentDrawdownPct > -0.005;

    // Money-Weighted Return: net gain (value change minus net contributions)
    // over capital deployed (initial value + buys in range). On MAX this matches
    // the Dashboard's "Total Appreciation" (unrealized + realized over total
    // capital invested); distributions are tracked separately in the Dashboard.
    const mwr = useMemo(() => {
        if (isUnitPrice || baseSeries.length === 0) return null;
        const first = baseSeries[0];
        const last = baseSeries[baseSeries.length - 1];
        let netFlows = 0;
        let buys = 0;
        for (const tx of scopeTx) {
            if (scopeIdSet && !(tx.portfolioId && scopeIdSet.has(tx.portfolioId))) continue;
            const direction = tx.direction || 'Buy';
            if (direction !== 'Buy' && direction !== 'Sell') continue;
            const date = (tx.date || '').slice(0, 10);
            if (date <= first.date || date > last.date) continue;
            const cost = (Number(tx.amount) || 0) * (Number(tx.price) || 0);
            if (direction === 'Buy') { netFlows += cost; buys += cost; }
            else netFlows -= cost;
        }
        const gain = last.value - first.value - netFlows;
        const capital = first.value + buys;
        return { gain, pct: capital > 0 ? (gain / capital) * 100 : 0 };
    }, [baseSeries, isUnitPrice, scopeIdSet, scopeTx]);

    // XIRR: annualized money-weighted return on the dated flows — starting
    // value paid in, buys paid in, sells (and coupons/dividends with total
    // return on) received, final value received. Unlike the MWR above it
    // weighs each euro by how long it was invested.
    const xirrPct = useMemo(
        () => (isUnitPrice ? null : computeXIRR(baseSeries, cashFlows)),
        [isUnitPrice, baseSeries, cashFlows]
    );
    const rangeYears = series.length > 1
        ? (Date.parse(series[series.length - 1].date) - Date.parse(series[0].date)) / (365 * 86400000)
        : 0;

    // What the "Change over range" figure shows: the selected return when it
    // can be computed, the plain first-vs-last change otherwise.
    const fmtSigned = (v: number, digits = 2) => `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
    const fmtSignedEur = (v: number) => `${v >= 0 ? '+' : ''}€${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
    const change: { value: number; text: string } = (() => {
        if (!isUnitPrice) {
            if (returnMode === 'twr' && twrPct !== null) return { value: twrPct, text: fmtSigned(twrPct) };
            if (returnMode === 'mwr' && mwr !== null) return { value: mwr.gain, text: `${fmtSignedEur(mwr.gain)} (${fmtSigned(mwr.pct)})` };
            if (returnMode === 'xirr' && xirrPct !== null) return { value: xirrPct, text: `${fmtSigned(xirrPct)} p.a.` };
        }
        return { value: delta, text: `${fmtSignedEur(delta)}${firstValue > 0 ? ` (${fmtSigned(deltaPct)})` : ''}` };
    })();

    if (!hasHistory) {
        return (
            <div className="dashboard-container">
                <h2 className="section-title">Performance</h2>
                <div style={{
                    background: 'var(--bg-card)', borderRadius: 'var(--radius-md)',
                    padding: '3rem 2rem', textAlign: 'center', color: 'var(--text-secondary)'
                }}>
                    <p style={{ marginBottom: '1rem', fontSize: '1.05rem' }}>
                        No price history yet.
                    </p>
                    <p style={{ marginBottom: '1.5rem', fontSize: '0.9rem' }}>
                        Backfill daily prices from a year before each asset's first purchase to unlock
                        performance charts. Regular price updates will then keep it growing day by day.
                    </p>
                    <button
                        onClick={() => refreshHistory()}
                        style={{
                            padding: '0.75rem 1.5rem', background: 'var(--color-primary)', color: 'white',
                            border: 'none', borderRadius: 'var(--radius-md)', cursor: 'pointer', fontWeight: 600
                        }}
                    >
                        ⟳ Update History
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="dashboard-container">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                    <h2 className="section-title" style={{ margin: 0 }}>Performance</h2>
                    <AssetScopeToggles />
                </div>
                <button
                    onClick={() => { void refreshHistory(); void refreshBrokerCashHistory(); }}
                    style={{
                        padding: '0.4rem 0.9rem', background: 'var(--bg-card)',
                        border: '1px solid var(--color-primary)', color: 'var(--color-primary)',
                        borderRadius: 'var(--radius-md)', cursor: 'pointer', fontWeight: 600, fontSize: '0.85rem'
                    }}
                >
                    ⟳ Update History
                </button>
            </div>

            {/* Controls */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'center', marginBottom: '1.25rem' }}>
                <select
                    value={scope}
                    onChange={e => setScope(e.target.value)}
                    style={{
                        padding: '0.5rem 0.75rem', background: 'var(--bg-card)', color: 'var(--text-primary)',
                        border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)', minWidth: '220px'
                    }}
                >
                    <option value="networth">Net Worth (all portfolios)</option>
                    {groups.length > 0 && (
                        <optgroup label="Groups (parent + children)">
                            {groups.map(g => (
                                <option key={g.parent.id} value={`g:${g.parent.id}`}>
                                    {g.parent.name} ({g.members.length} portfolios)
                                </option>
                            ))}
                        </optgroup>
                    )}
                    <optgroup label="Portfolios">
                        {portfolios.map(p => (
                            <option key={p.id} value={`p:${p.id}`}>{p.name}</option>
                        ))}
                    </optgroup>
                    {brokerOptions.length > 0 && (
                        <optgroup label="Brokers">
                            {brokerOptions.map(b => (
                                <option key={b.id} value={`b:${b.id}`}>{b.name}</option>
                            ))}
                        </optgroup>
                    )}
                    <optgroup label="Assets">
                        {assetOptions.map(a => (
                            <option key={a.ticker} value={`a:${a.ticker}`}>{a.label}</option>
                        ))}
                    </optgroup>
                </select>

                <div style={{ display: 'flex', gap: '0.25rem' }}>
                    {(['1M', '6M', '1Y', 'MAX'] as RangeKey[]).map(r => (
                        <button
                            key={r}
                            onClick={() => setRange(r)}
                            style={{
                                padding: '0.4rem 0.8rem',
                                background: range === r ? 'var(--color-primary)' : 'var(--bg-card)',
                                color: range === r ? 'white' : 'var(--text-secondary)',
                                border: '1px solid var(--border-color)',
                                borderRadius: 'var(--radius-md)', cursor: 'pointer', fontWeight: 600, fontSize: '0.85rem'
                            }}
                        >
                            {r}
                        </button>
                    ))}
                </div>

                {isAssetScope && (
                    <div style={{ display: 'flex', gap: '0.25rem' }}>
                        {([
                            ['position', 'My position', 'Value of the units you hold (quantity × price): buys and sells are cash flows, so TWR and MWR measure your own return on this asset'],
                            ['unit', 'Unit price', 'Price of one unit of the instrument, regardless of what you hold'],
                        ] as const).map(([key, label, title]) => (
                            <button
                                key={key}
                                onClick={() => setAssetView(key)}
                                title={title}
                                style={{
                                    padding: '0.4rem 0.8rem',
                                    background: assetView === key ? 'var(--color-primary)' : 'var(--bg-card)',
                                    color: assetView === key ? 'white' : 'var(--text-secondary)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-md)', cursor: 'pointer', fontWeight: 600, fontSize: '0.85rem'
                                }}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                )}

                {!isUnitPrice && (
                    <div style={{ display: 'flex', gap: '0.25rem' }}>
                        {([
                            ['value', 'Value', 'Euro value over time: without its cash, a scope goes up when you buy and down when you sell'],
                            ['return', 'Return', 'Cumulative time-weighted return: only gains and losses move it, buys and sells do not'],
                        ] as const).map(([key, label, title]) => (
                            <button
                                key={key}
                                onClick={() => setPickedChartMode(key)}
                                title={title}
                                style={{
                                    padding: '0.4rem 0.8rem',
                                    background: chartMode === key ? 'var(--color-primary)' : 'var(--bg-card)',
                                    color: chartMode === key ? 'white' : 'var(--text-secondary)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-md)', cursor: 'pointer', fontWeight: 600, fontSize: '0.85rem'
                                }}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                )}

                {hasCash && (
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.85rem', cursor: 'pointer' }}>
                        <input
                            type="checkbox"
                            checked={includeLiquidity}
                            onChange={e => setIncludeLiquidity(e.target.checked)}
                        />
                        <span title="Cash of the brokers linked to a YNAB account, with its real balance of each day. Accounts of a capex goal and brokers not linked are left out. Estimated = today's cash carried back: the account has not been read, or holds securities too">
                            Include liquidity{estimatedCash > 0 ? ` (${estimatedCash} broker${estimatedCash > 1 ? 's' : ''} estimated)` : ''}
                            {Math.abs(uncountedCash) >= 1 ? ` · ${fmtEur(uncountedCash)} left out (goal or not linked)` : ''}
                        </span>
                    </label>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.85rem', cursor: 'pointer' }}>
                    <input
                        type="checkbox"
                        checked={includeDistributions}
                        onChange={e => setIncludeDistributions(e.target.checked)}
                    />
                    <span title="When on, coupons/dividends are credited as return on their pay date (total return). When off, only price movements count (price return).">
                        Total return (incl. coupons/dividends)
                    </span>
                </label>

                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: 'var(--text-secondary)', fontSize: '0.85rem', cursor: 'pointer' }}>
                    <input
                        type="checkbox"
                        checked={showPurchases}
                        onChange={e => setShowPurchases(e.target.checked)}
                    />
                    <span title="Marks every buy on the chart, coloured by how far below its 12-month high the asset was on that day">
                        Show purchases
                    </span>
                </label>

                {!isUnitPrice && (
                    <label
                        style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}
                        title="Annual risk-free rate subtracted from the return in the Sharpe ratio (e.g. the yield of a short-term govt bond or overnight deposit). Saved locally."
                    >
                        Risk-free rate
                        <input
                            type="number"
                            step="0.1"
                            value={Number.isFinite(riskFreeRate) ? riskFreeRate : 0}
                            onChange={e => setRiskFreeRate(e.target.value === '' ? 0 : Number(e.target.value))}
                            style={{
                                width: '4.5rem', padding: '0.35rem 0.5rem', background: 'var(--bg-card)',
                                color: 'var(--text-primary)', border: '1px solid var(--border-color)',
                                borderRadius: 'var(--radius-md)', textAlign: 'right'
                            }}
                        />
                        %
                    </label>
                )}

                {!isUnitPrice && (
                    <span
                        style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}
                        title={`ECB deposit facility rate history, read from the ECB Data Portal and used for the "Sharpe (ECB rates)" figure.${ecb.syncedAt ? ` Last synced ${new Date(ecb.syncedAt).toLocaleString()}.` : ''}${ecb.error ? ` Last sync failed: ${ecb.error}` : ''}`}
                    >
                        ECB deposit rate
                        <b style={{ color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>
                            {ecb.current ? `${ecb.current.ratePct.toFixed(2)}%` : '—'}
                        </b>
                        <button
                            type="button"
                            onClick={() => { void ecb.refresh(); }}
                            disabled={ecb.loading}
                            style={{
                                padding: '0.3rem 0.6rem', background: 'var(--bg-card)', color: 'var(--text-primary)',
                                border: '1px solid var(--border-color)', borderRadius: 'var(--radius-md)',
                                cursor: ecb.loading ? 'wait' : 'pointer', fontSize: '0.8rem'
                            }}
                        >
                            {ecb.loading ? 'Syncing…' : 'Sync'}
                        </button>
                        {ecb.error && !ecb.loading && (
                            <span style={{ color: 'var(--color-danger)', fontSize: '0.75rem' }}>
                                {ecb.rates.length > 0 ? 'sync failed, using saved rates' : 'sync failed'}
                            </span>
                        )}
                    </span>
                )}
            </div>

            {/* Summary */}
            {series.length > 0 && (
                <div style={{ display: 'flex', gap: '2rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
                    <div>
                        <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Latest ({series[series.length - 1].date})</div>
                        <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: '1.3rem' }}>
                            €{lastValue.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                        </div>
                    </div>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Change over range</div>
                            {!isUnitPrice && (
                                <div style={{ display: 'flex', gap: '0.15rem' }}>
                                    {(['twr', 'mwr', 'xirr'] as const).map(m => (
                                        <button
                                            key={m}
                                            onClick={() => setReturnMode(m)}
                                            title={RETURN_MODE_HELP[m]}
                                            style={{
                                                padding: '0.05rem 0.4rem',
                                                background: returnMode === m ? 'var(--color-primary)' : 'var(--bg-card)',
                                                color: returnMode === m ? 'white' : 'var(--text-secondary)',
                                                border: '1px solid var(--border-color)',
                                                borderRadius: '999px', cursor: 'pointer', fontWeight: 600, fontSize: '0.65rem',
                                                textTransform: 'uppercase'
                                            }}
                                        >
                                            {m}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                        <div style={{
                            color: change.value >= 0 ? 'var(--color-success)' : 'var(--color-danger)',
                            fontWeight: 700, fontSize: '1.3rem'
                        }}>
                            {change.text}
                        </div>
                        {!isUnitPrice && returnMode === 'xirr' && xirrPct !== null && rangeYears < 1 && (
                            <div
                                style={{ color: 'var(--text-muted)', fontSize: '0.7rem', marginTop: '0.1rem' }}
                                title="XIRR is always an annual rate: over a range shorter than a year a small gain compounds into a large yearly figure"
                            >
                                annualized over {Math.max(1, Math.round(rangeYears * 365))} days
                            </div>
                        )}
                    </div>
                    {returnStats && (
                        <>
                            <div title="Compound annual growth rate of the flow-adjusted (TWR) return stream — deposits and withdrawals excluded">
                                <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Return (ann.)</div>
                                <div style={{ color: returnStats.annualizedReturnPct >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 700, fontSize: '1.3rem' }}>
                                    {returnStats.annualizedReturnPct >= 0 ? '+' : ''}{returnStats.annualizedReturnPct.toFixed(2)}%
                                </div>
                            </div>
                            {returnStats.annualizedVolatilityPct !== null && (
                                <div title="Annualized standard deviation of flow-adjusted returns">
                                    <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Volatility (ann.)</div>
                                    <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: '1.3rem' }}>
                                        {returnStats.annualizedVolatilityPct.toFixed(2)}%
                                    </div>
                                </div>
                            )}
                            {returnStats.sharpe !== null && (
                                <div title={`Annualized excess return (over the ${riskFreeRate}% risk-free rate) divided by annualized volatility`}>
                                    <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Sharpe (rf {riskFreeRate}%)</div>
                                    <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: '1.3rem' }}>
                                        {returnStats.sharpe.toFixed(2)}
                                    </div>
                                </div>
                            )}
                            {returnStats.sharpeHistorical !== null && (
                                <div title="Sharpe against the historical ECB deposit facility rate: each period of the track record is compared with the rate in force over those days, and only the days actually invested count">
                                    <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                                        Sharpe (ECB rates{returnStats.avgRiskFreePct !== null ? `, avg ${returnStats.avgRiskFreePct.toFixed(2)}%` : ''})
                                    </div>
                                    <div style={{ color: 'var(--text-primary)', fontWeight: 700, fontSize: '1.3rem' }}>
                                        {returnStats.sharpeHistorical.toFixed(2)}
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
            )}

            {/* Distance from the high-water mark: gains/losses only, flows removed */}
            {drawdown && (
                <div style={{ background: 'var(--bg-card)', borderRadius: 'var(--radius-md)', padding: '0.9rem 1.1rem', marginBottom: '0.75rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', marginBottom: '0.7rem' }}>
                        <div
                            style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}
                            title="Measured on the flow-adjusted return index, the same one behind TWR: money paid in never sets a new peak and money taken out never digs a drawdown, so only real gains and losses move these numbers."
                        >
                            Distance from peak — {range === 'MAX' ? 'peak over all history' : `peak within the last ${range}`}
                        </div>
                        <button
                            onClick={() => setShowUnderwater(v => !v)}
                            style={{
                                padding: '0.2rem 0.7rem',
                                background: showUnderwater ? 'var(--color-primary)' : 'transparent',
                                color: showUnderwater ? 'white' : 'var(--text-secondary)',
                                border: '1px solid var(--border-color)', borderRadius: '999px',
                                cursor: 'pointer', fontWeight: 600, fontSize: '0.7rem'
                            }}
                            title="Show the underwater curve: how far below the running peak the scope sat on every date"
                        >
                            {showUnderwater ? '▾' : '▸'} Underwater chart
                        </button>
                    </div>

                    <div style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap' }}>
                        <div title="How far the scope sits below its best moment, deposits and withdrawals excluded.">
                            <div style={ddLabelStyle}>From peak</div>
                            <div style={{ ...ddValueStyle, color: atNewHigh ? 'var(--color-success)' : 'var(--color-danger)' }}>
                                {atNewHigh ? 'At new high' : `${drawdown.currentDrawdownPct.toFixed(2)}%`}
                            </div>
                            <div style={ddSubStyle}>
                                {drawdown.peakDate ? `peak on ${drawdown.peakDate}` : ''}
                            </div>
                        </div>

                        <div title={isUnitPrice
                            ? 'Gain still needed to get back to the peak, and what it is worth on one unit at today\'s price.'
                            : 'Gain still needed to get back to the peak, and what it is worth on the invested value of today (liquidity excluded) — comparing raw euro against an old peak would be meaningless once the capital changed.'}>
                            <div style={ddLabelStyle}>To recover</div>
                            <div style={{ ...ddValueStyle, color: atNewHigh ? 'var(--text-primary)' : 'var(--color-warning)' }}>
                                {atNewHigh ? '—' : `+${drawdown.recoveryNeededPct.toFixed(2)}%`}
                            </div>
                            <div style={ddSubStyle}>
                                {!atNewHigh && drawdown.recoveryNeededEur !== null
                                    ? `${fmtEur(drawdown.recoveryNeededEur)} to go${isUnitPrice ? ' per unit' : ''}`
                                    : 'nothing to recover'}
                            </div>
                        </div>

                        <div title="Days spent below the current high-water mark, and the longest such stretch in the range.">
                            <div style={ddLabelStyle}>Under water</div>
                            <div style={{ ...ddValueStyle, color: drawdown.underwaterDays > 0 ? 'var(--text-primary)' : 'var(--color-success)' }}>
                                {drawdown.underwaterDays} {drawdown.underwaterDays === 1 ? 'day' : 'days'}
                            </div>
                            <div style={ddSubStyle}>longest {drawdown.longestUnderwaterDays}d</div>
                        </div>

                        <div title="Largest peak-to-trough loss in the range, on the same flow-adjusted index.">
                            <div style={ddLabelStyle}>Max drawdown</div>
                            <div style={{ ...ddValueStyle, color: drawdown.maxDrawdownPct < 0 ? 'var(--color-danger)' : 'var(--text-primary)' }}>
                                {drawdown.maxDrawdownPct.toFixed(2)}%
                            </div>
                            <div style={ddSubStyle}>
                                {drawdown.maxDrawdownDate
                                    ? `${drawdown.maxDrawdownPeakDate} → ${drawdown.maxDrawdownDate} · ${drawdown.maxDrawdownRecoveryDate ? `recovered ${drawdown.maxDrawdownRecoveryDate}` : 'not recovered'}`
                                    : 'never below a peak'}
                            </div>
                        </div>
                    </div>

                    {showUnderwater && (
                        <div style={{ marginTop: '0.75rem' }}>
                            <Chart options={underwaterOptions} series={underwaterSeries} type="area" height={180} />
                        </div>
                    )}
                </div>
            )}

            {/* Caveat badges */}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                {isAssetScope && assetHistory?.priceBasis === 'clean' && (
                    <span style={badgeStyle} title="Bond history from Borsa Italiana is the clean price (corso secco), without accrued interest">
                        corso secco
                    </span>
                )}
                {isAssetScope && assetHistory?.granularity === 'M' && (
                    <span style={badgeStyle} title="This source publishes one NAV point per month">monthly NAV</span>
                )}
                {isAssetScope && assetSource === 'CPRAM' && (
                    <span style={badgeStyle} title="No historical source for CPRAM — points accumulate from regular price updates only">
                        snapshots only{assetHistory?.points?.[0] ? ` since ${assetHistory.points[0][0]}` : ''}
                    </span>
                )}
                {!isAssetScope && cleanBasisTickers.length > 0 && (
                    <span style={badgeStyle} title={`Bond history is the clean price (corso secco), without accrued interest: ${cleanBasisTickers.join(', ')} — the Dashboard uses the tel-quel live price, so totals can differ by the accrued part`}>
                        {cleanBasisTickers.length} bond{cleanBasisTickers.length > 1 ? 's' : ''} at corso secco
                    </span>
                )}
                {!isAssetScope && missingHistoryTickers.length > 0 && (
                    <span style={badgeStyle} title={`No price history for: ${missingHistoryTickers.join(', ')} — their value uses the last transaction price`}>
                        {missingHistoryTickers.length} asset{missingHistoryTickers.length > 1 ? 's' : ''} without history
                    </span>
                )}
            </div>

            {series.length === 0 ? (
                <div style={{
                    background: 'var(--bg-card)', borderRadius: 'var(--radius-md)',
                    padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)'
                }}>
                    {isAssetScope && !isUnitPrice && scopeTx.length === 0
                        ? 'You hold no transactions in this asset — switch to Unit price to see the instrument itself.'
                        : 'No data points in the selected range.'}
                </div>
            ) : (
                <div style={{ background: 'var(--bg-card)', borderRadius: 'var(--radius-md)', padding: '1rem' }}>
                    <ValueHistoryChart name={scopeLabel} series={chartMode === 'return' ? returnSeries : series} unit={chartMode === 'return' ? 'pct' : 'eur'} height={420} digits={isUnitPrice ? 2 : chartMode === 'return' ? 1 : 0} purchases={showPurchases ? purchaseDays : undefined} />
                    {showPurchases && purchases.length > 0 && <PurchaseTimingPanel purchases={purchases} assetLabel={assetLabel} />}
                </div>
            )}
        </div>
    );
};

const ddLabelStyle: React.CSSProperties = {
    color: 'var(--text-muted)',
    fontSize: '0.75rem',
};

const ddValueStyle: React.CSSProperties = {
    fontWeight: 700,
    fontSize: '1.3rem',
    fontVariantNumeric: 'tabular-nums',
};

const ddSubStyle: React.CSSProperties = {
    color: 'var(--text-muted)',
    fontSize: '0.7rem',
    marginTop: '0.1rem',
};

const badgeStyle: React.CSSProperties = {
    background: 'rgba(245, 158, 11, 0.15)',
    color: '#f59e0b',
    borderRadius: '999px',
    padding: '0.2rem 0.7rem',
    fontSize: '0.75rem',
    fontWeight: 600,
};

export default PerformanceView;
