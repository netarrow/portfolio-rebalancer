import React, { useMemo } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import type { Transaction } from '../../types';
import { analyseAmountPortfolio, analysePercentPortfolio, ordersValue } from '../../utils/portfolioAllocationStatus';
import { BROKER_CASH_TOLERANCE, REBALANCE_DRIFT_POINTS } from '../../utils/operationsQueue';

const eur = (v: number) => `€${Math.round(v).toLocaleString('en-IE')}`;
const qty = (v: number) => v.toLocaleString('en-IE', { maximumFractionDigits: 4 });
/** Below this a portfolio reads as in line: nothing worth suggesting. */
const DRIFT_NOTICE_POINTS = 1;

const Orders: React.FC<{ orders: Transaction[]; labelOf: (ticker: string) => string }> = ({ orders, labelOf }) => (
    <ul className="home-orders">
        {[...orders].sort((a, b) => b.direction!.localeCompare(a.direction!) || b.amount * b.price - a.amount * a.price).map(o => (
            <li key={o.id}>
                <span className={`home-order-dir ${o.direction === 'Sell' ? 'is-sell' : 'is-buy'}`}>{o.direction}</span>
                <span className="home-order-name" title={o.ticker}>{qty(o.amount)} × {labelOf(o.ticker)}</span>
                <span className="home-order-value">{eur(o.amount * o.price)}</span>
            </li>
        ))}
    </ul>
);

const Row: React.FC<{ label: string; fill: number; mark: number; figures: React.ReactNode }> = ({ label, fill, mark, figures }) => (
    <li>
        <div className="home-bucket-top"><span className="home-ptotals-name" title={label}>{label}</span><span className="home-nowrap">{figures}</span></div>
        <div className="home-bar">
            <span style={{ width: `${Math.min(100, Math.max(0, fill))}%`, background: 'var(--color-primary)' }} />
            <i style={{ left: `${Math.min(100, mark)}%` }} />
        </div>
    </li>
);

/**
 * Every portfolio against its own targets, with the orders that bring it back:
 * buy only (with the cash it has, and with what it takes to be on target) or a
 * full rebalance. Same analysis as the Operations to-dos; read-only here.
 */
const AllocationStatusCard: React.FC<{ now: Date; onOpen: () => void }> = ({ now, onOpen }) => {
    const {
        portfolios, scopedTransactions, scopedBrokers, effectiveAssetSettings, marketData, ynabGoals, ynabGoalAllocations, virtualBonds,
    } = usePortfolio();
    const items = useMemo(() => [...portfolios].sort((a, b) => a.order - b.order).map(portfolio => {
        const input = { portfolio, transactions: scopedTransactions, assetSettings: effectiveAssetSettings, marketData, brokers: scopedBrokers };
        return portfolio.targetMode === 'amount'
            ? { portfolio, percent: null, amount: analyseAmountPortfolio({ ...input, goals: ynabGoals, allocations: ynabGoalAllocations, virtualBonds, date: now.toLocaleDateString('sv-SE') }) }
            : { portfolio, percent: analysePercentPortfolio(input), amount: null };
    }).filter(i => i.percent || i.amount), [portfolios, scopedTransactions, scopedBrokers, effectiveAssetSettings, marketData, ynabGoals, ynabGoalAllocations, virtualBonds, now]);

    if (items.length === 0) return null;
    const labelOf = (ticker: string) => effectiveAssetSettings.find(a => a.ticker.toUpperCase() === ticker.toUpperCase())?.label || ticker;

    const investsNow = (deployable: number, orders: Transaction[]) => deployable >= BROKER_CASH_TOLERANCE && orders.length > 0;
    const cashNow = (deployable: number, orders: Transaction[], earmarked = 0) => (
        <>
            <dt>Buy only, cash now</dt>
            <dd>
                {investsNow(deployable, orders)
                    ? <>invest <b>{eur(ordersValue(orders))}</b> of {eur(deployable)} available<Orders orders={orders} labelOf={labelOf} /></>
                    : <span className="home-muted">{deployable >= 1
                        ? `${eur(deployable)} available: not enough for an order`
                        : earmarked >= 1
                            ? `${eur(earmarked)} allocated to it at the brokers, but none set as its cash to invest`
                            : 'no cash available for this portfolio'}</span>}
            </dd>
        </>
    );

    return (
        <section className="home-card">
            <div className="home-card-head">
                <h3>Allocation and rebalancing</h3>
                <button type="button" className="home-link-inline" onClick={onOpen}>Operations →</button>
            </div>
            <span className="home-muted">Each portfolio against its own targets, and the orders that bring it back · at the last known prices, nothing is recorded from here</span>
            <div className="home-alloc">
                {items.map(({ portfolio, percent, amount }) => {
                    if (percent) {
                        const inLine = percent.drift < DRIFT_NOTICE_POINTS;
                        const scale = Math.max(1, ...percent.rows.map(r => Math.max(r.current, r.target)));
                        const rows = [...percent.rows].sort((a, b) => Math.abs(b.current - b.target) - Math.abs(a.current - a.target));
                        const sells = ordersValue(percent.fullOrders, 'Sell');
                        return (
                            <details key={portfolio.id} className="home-alloc-item" open={!inLine || investsNow(percent.deployable, percent.cashOrders)}>
                                <summary>
                                    <span className="home-ptotals-name"><b>{portfolio.name}</b> <span className="home-muted">{eur(percent.total)}</span></span>
                                    <span className={`home-group-tag ${inLine ? 'is-ok' : percent.drift >= REBALANCE_DRIFT_POINTS ? 'is-bad' : 'is-warn'}`}>
                                        {inLine ? 'in line' : `${percent.drift.toFixed(1)} pts off`}
                                    </span>
                                </summary>
                                <ul className="home-buckets">
                                    {rows.map(r => {
                                        const off = r.current - r.target;
                                        return (
                                            <Row key={r.key} label={r.label} fill={(r.current / scale) * 100} mark={(r.target / scale) * 100} figures={<>
                                                <b>{r.current.toFixed(1)}%</b>
                                                <span className={`home-muted ${Math.abs(off) >= DRIFT_NOTICE_POINTS ? (off > 0 ? 'is-over' : 'is-under') : ''}`}> / {Number(r.target.toFixed(1))}% target</span>
                                            </>} />
                                        );
                                    })}
                                </ul>
                                {percent.cash >= 1 && <span className="home-muted">Plus {eur(percent.cash)} of cash ({((percent.cash / percent.total) * 100).toFixed(1)}%), counted in the weights</span>}
                                <dl className="home-group-options">
                                    {cashNow(percent.deployable, percent.cashOrders, percent.cash)}
                                    {!inLine && <>
                                        <dt>Buy only, to target</dt>
                                        <dd>
                                            {percent.buyOrders.length > 0
                                                ? <>it takes <b>{eur(ordersValue(percent.buyOrders))}</b>, nothing sold<Orders orders={percent.buyOrders} labelOf={labelOf} /></>
                                                : <span className="home-muted">nothing to buy</span>}
                                            {percent.unbuyable.length > 0 && <div className="home-muted">Cannot be bought (no price, or stopped by the group's rules): {percent.unbuyable.join(', ')}</div>}
                                            {percent.untargeted.length > 0 && <div className="home-muted">No target, only a full rebalance sells: {percent.untargeted.join(', ')}</div>}
                                        </dd>
                                        <dt>Full rebalance</dt>
                                        <dd>
                                            {percent.fullOrders.length > 0
                                                ? <>
                                                    sell <b>{eur(sells)}</b>, buy <b>{eur(ordersValue(percent.fullOrders, 'Buy'))}</b>
                                                    {percent.fullCost >= 1 && <span className="home-muted"> · about {eur(percent.fullCost)} of tax and fees on the sales</span>}
                                                    <Orders orders={percent.fullOrders} labelOf={labelOf} />
                                                </>
                                                : <span className="home-muted">no order: the gaps are smaller than one unit, or cannot be traded</span>}
                                        </dd>
                                    </>}
                                </dl>
                            </details>
                        );
                    }
                    if (!amount) return null;
                    const done = amount.plan.totalGap <= 0.5;
                    return (
                        <details key={portfolio.id} className="home-alloc-item" open={!done}>
                            <summary>
                                <span className="home-ptotals-name"><b>{portfolio.name}</b> <span className="home-muted">€ targets</span></span>
                                <span className={`home-group-tag ${done ? 'is-ok' : 'is-warn'}`}>{done ? 'funded' : `${Math.floor(amount.funded)}% funded`}</span>
                            </summary>
                            <ul className="home-buckets">
                                {amount.rows.map(r => (
                                    <Row key={r.key} label={r.label} fill={r.target > 0 ? (r.value / r.target) * 100 : 100} mark={100}
                                        figures={<><b>{eur(r.value)}</b><span className="home-muted"> / {eur(r.target)} target</span></>} />
                                ))}
                            </ul>
                            {!done && (
                                <dl className="home-group-options">
                                    {cashNow(amount.deployable, amount.cashOrders)}
                                    <dt>Buy only, to target</dt>
                                    <dd>
                                        {amount.buyOrders.length > 0
                                            ? <>it takes <b>{eur(ordersValue(amount.buyOrders))}</b><Orders orders={amount.buyOrders} labelOf={labelOf} /></>
                                            : <span className="home-muted">{eur(amount.plan.totalGap)} missing: less than one lot, or no price</span>}
                                    </dd>
                                    <dt>Full rebalance</dt>
                                    <dd><span className="home-muted">does not apply: € targets are only bought, never sold</span></dd>
                                </dl>
                            )}
                        </details>
                    );
                })}
            </div>
        </section>
    );
};

export default AllocationStatusCard;
