import React, { useEffect, useMemo, useState } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import type { PriceSource, Transaction } from '../../types';
import { isToolGoal } from '../../utils/toolGoals';
import { fetchBondProposals } from '../../services/bondProposals';
import { bondSearchWindow, defaultBondSearch, filterBonds } from '../../utils/bondSearch';
import { buildCashInvestOrders } from '../../utils/operationsQueue';
import {
    buildInvestmentPlan, type CapexPlan, type InvestmentPlanOverrides, type InvestmentPlanWarning, type NoBoostReason, type PlanWire,
} from '../../utils/investmentPlan';
import BondPickerModal, { type BondChoice } from './BondPickerModal';
import type { InvestmentPlanData } from './useInvestmentPlan';
import './InvestmentPlan.css';

/** A bond bought for a capex: the order id tells it apart once reviewed. */
export interface PlannedBondBuy {
    orderId: string;
    goalId: string;
    portfolioId: string;
    /** € of nominal: what it pays back, and what leaves the YNAB category. */
    nominal: number;
    isin: string;
    label: string;
    maturityDate: string;
    source: PriceSource;
}

export interface InvestmentPlanResult {
    orders: Transaction[];
    bonds: PlannedBondBuy[];
    wires: PlanWire[];
    capex: CapexPlan[];
}

interface Props {
    data: InvestmentPlanData;
    /** To-dos that make the figures old (prices, liquidity), to run first. */
    stale: string[];
    onReview: (result: InvestmentPlanResult) => void;
    onClose: () => void;
}

const eur = (v: number) => `€${v.toLocaleString('en-IE', { maximumFractionDigits: 0 })}`;
const num = (raw: string | undefined): number | undefined => {
    if (raw === undefined || raw.trim() === '') return undefined;
    const n = Number(raw.replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : undefined;
};

const NO_BOOST: Record<NoBoostReason, string> = {
    'nearer-first': 'a capex due earlier comes first',
    'too-far': 'too much missing to a €1,000 lot',
    'too-small': 'too small a capex to top up to a lot',
    'over-target': 'a whole lot would pass its target',
    'too-much-of-the-money': 'a whole lot would take too much of the money',
    'no-money': 'no money left to complete a lot',
};

/**
 * One plan for the cash to invest: protection, capex, growth. Every
 * figure can be corrected and the rest adapts; the orders are reviewed next,
 * and nothing is recorded before that.
 */
const InvestmentPlanModal: React.FC<Props> = ({ data, stale, onReview, onClose }) => {
    const { portfolios, brokers, scopedBrokers, scopedTransactions, effectiveAssetSettings, marketData, ynabGoals } = usePortfolio();
    // Goals created in the tool have no category: no YNAB step for them.
    const inYnab = (c: CapexPlan) => !ynabGoals.some(g => g.id === c.goalId && isToolGoal(g));
    const [total, setTotal] = useState<string>();
    const [protection, setProtection] = useState<string>();
    const [capexText, setCapexText] = useState<Record<string, string>>({});
    const [bondPick, setBondPick] = useState<Record<string, BondChoice | null>>({});
    const [proposed, setProposed] = useState<Record<string, BondChoice | null>>({});
    /** Capex whose bond form is open. */
    const [picking, setPicking] = useState<string | null>(null);
    const [wiresOn, setWiresOn] = useState(true);
    const [copied, setCopied] = useState(false);

    const plan = useMemo(() => {
        const overrides: InvestmentPlanOverrides = {
            total: num(total), protection: num(protection),
            capex: Object.fromEntries(Object.entries(capexText).flatMap(([id, t]) => num(t) === undefined ? [] : [[id, num(t)!]])),
        };
        // A bond sent to another portfolio or broker changes the transfers too.
        const capex = data.input.capex.map(c => {
            const pick = bondPick[c.goalId];
            return { ...c, ...(pick?.portfolioId ? { portfolioId: pick.portfolioId } : {}), ...(pick?.brokerId ? { brokerId: pick.brokerId } : {}) };
        });
        return buildInvestmentPlan({ ...data.input, capex, overrides });
    }, [data.input, total, protection, capexText, bondPick]);

    const nameOf = (id?: string) => portfolios.find(p => p.id === id)?.name ?? 'no portfolio';
    const brokerName = (id?: string) => brokers.find(b => b.id === id)?.name ?? 'no broker';

    // ── Bonds: one search per capex, on its date ──
    const searchKey = plan.capex.filter(c => c.toSearch > 0).map(c => `${c.goalId}|${c.date}`).join(',');
    useEffect(() => {
        let cancelled = false;
        searchKey.split(',').filter(Boolean).forEach(k => {
            const [goalId, date] = k.split('|');
            const search = defaultBondSearch(date);
            void fetchBondProposals({ ...bondSearchWindow(search)!, universe: 'IT' })
                .then(list => {
                    if (cancelled) return;
                    // Only a bond that pays back 100 in euro is proposed unasked.
                    const best = filterBonds(list, search)[0];
                    setProposed(prev => ({
                        ...prev, [goalId]: best && best.fit !== 2 ? {
                            isin: best.bond.isin.toUpperCase(), name: best.bond.name, maturityDate: best.bond.maturityDate.slice(0, 10),
                            price: best.bond.price!, yield: best.bond.yield, source: 'MOT',
                        } : null,
                    }));
                });
        });
        return () => { cancelled = true; };
    }, [searchKey]);
    // Picked by hand (null = do not buy now), else the best one found.
    const pickedOf = (goalId: string): BondChoice | null | undefined => bondPick[goalId] !== undefined ? bondPick[goalId] : proposed[goalId];

    // ── Orders of the protection and growth lines ──
    const lineOrders = useMemo(() => plan.lines
        .filter(l => (l.level === 'protection' || l.level === 'growth') && l.portfolioId)
        .map(line => {
            const portfolio = portfolios.find(p => p.id === line.portfolioId);
            const broker = scopedBrokers.find(b => b.id === line.brokerId);
            const orders = portfolio && broker && portfolio.targetMode !== 'amount'
                ? buildCashInvestOrders({ portfolio, amount: line.amount, broker, transactions: scopedTransactions, assetSettings: effectiveAssetSettings, marketData, brokers: scopedBrokers })
                    // Virtual-bond slots are not something to send an order for.
                    .filter(o => o.direction === 'Buy' && !o.ticker.startsWith('_'))
                : [];
            return { line, orders };
        }), [plan.lines, portfolios, scopedBrokers, scopedTransactions, effectiveAssetSettings, marketData]);

    const assetName = (t: string) => effectiveAssetSettings.find(a => a.ticker.toUpperCase() === t.toUpperCase())?.label || t;
    const buys = plan.capex.filter(c => c.toSearch > 0 && c.portfolioId && pickedOf(c.goalId));
    const orderCount = lineOrders.reduce((s, x) => s + x.orders.length, 0) + buys.length;

    const review = () => {
        const today = new Date().toLocaleDateString('sv-SE');
        const bonds: PlannedBondBuy[] = [];
        const bondOrders = buys.map((c): Transaction => {
            const bond = pickedOf(c.goalId)!;
            const id = crypto.randomUUID();
            bonds.push({ orderId: id, goalId: c.goalId, portfolioId: c.portfolioId!, nominal: c.toSearch, isin: bond.isin, label: bond.name, maturityDate: bond.maturityDate, source: bond.source });
            // Quoted per 100 of nominal.
            return { id, ticker: bond.isin, amount: c.toSearch / 100, price: bond.price, date: today, direction: 'Buy', portfolioId: c.portfolioId, brokerId: c.brokerId };
        });
        onReview({ orders: [...lineOrders.flatMap(x => x.orders), ...bondOrders], bonds, wires: wiresOn ? plan.wires : [], capex: plan.capex });
    };

    const copyYnab = async () => {
        await navigator.clipboard.writeText(plan.capex.filter(inYnab).map(ynabSteps).join('\n'));
        setCopied(true);
    };

    const warningText = (w: InvestmentPlanWarning): string => {
        switch (w.kind) {
            case 'no-protection-target': return 'No emergency fund target from Expense Planning: protection counts as covered.';
            case 'no-protection-portfolio': return 'No portfolio has the emergency role: that money stays in cash.';
            case 'fund-portfolios-differ': return `Emergency fund set differently in Expense Planning and in the pyramid roles: ${w.portfolioIds.map(nameOf).join(', ')}.`;
            case 'no-growth-portfolio': return `No portfolio has the growth role: ${eur(w.amount)} is left out (Portfolios → Security Buffer target).`;
            case 'ratio-differs': return `${nameOf(w.parentId)}: your ratio keeps ${w.configured.toFixed(0)}% in the children, the Security Buffer suggests ${w.suggested.toFixed(0)}%. Yours is used.`;
        }
    };

    const suspendedPac = [...new Set(plan.pacs.filter(p => p.status === 'suspended').map(p => p.name))];
    const growth = lineOrders.filter(x => x.line.level === 'growth');
    const prot = lineOrders.filter(x => x.line.level === 'protection');
    const ordersText = (orders: Transaction[]) => orders.length > 0
        ? orders.map(o => `${o.amount} × ${assetName(o.ticker)}`).join(', ')
        : 'no order possible with this amount: it stays in cash';

    const pickingFor = plan.capex.find(c => c.goalId === picking);

    return (
        <>
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-content ipm" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Investment plan">
                <div className="ipm-head">
                    <h3>Investment plan</h3>
                    <label className="ipm-total">To invest €
                        <input inputMode="decimal" aria-label="Amount to invest" value={total ?? String(Math.floor(data.plan.available))} onChange={e => setTotal(e.target.value)} />
                    </label>
                </div>
                <p className="ipm-hint">Change any amount: what follows adapts. Buys only, and nothing is recorded until you confirm the orders. PAC are not counted: your monthly income pays them.</p>
                {stale.length > 0 && <p className="ipm-warn">⚠ First, for reliable figures: {stale.join(', ')}.</p>}
                {[...data.warnings, ...plan.warnings].map((w, i) => <p key={i} className="ipm-warn">⚠ {warningText(w)}</p>)}

                <section className="ipm-level">
                    <h4>1 · Protection <span>{eur(plan.totals.protection)}</span></h4>
                    {data.plan.totals.protection <= 0 ? <p className="ipm-sub">Emergency fund covered.</p> : (
                        <>
                            <label className="ipm-row">
                                <span className="ipm-name">Emergency fund</span>
                                <input inputMode="decimal" aria-label="Amount for the emergency fund" value={protection ?? String(Math.round(plan.totals.protection))} onChange={e => setProtection(e.target.value)} />
                            </label>
                            {prot.map(x => <p key={x.line.portfolioId} className="ipm-sub">{eur(x.line.amount)} in {nameOf(x.line.portfolioId)}, on {brokerName(x.line.brokerId)}: {ordersText(x.orders)}</p>)}
                            {plan.protectionGapLeft > 0 && <p className="ipm-warn">Still {eur(plan.protectionGapLeft)} below its target after this.{suspendedPac.length > 0 && ` Until it is covered, send there the PAC money too: ${suspendedPac.join(', ')}.`}</p>}
                        </>
                    )}
                </section>

                {plan.capex.length > 0 && (
                    <section className="ipm-level">
                        <h4>2 · Capex <span>{eur(plan.totals.security)}</span></h4>
                        {plan.capex.map(c => {
                            const bond = pickedOf(c.goalId);
                            return (
                                <div key={c.goalId} className="ipm-capex">
                                    <label className="ipm-row">
                                        <span className="ipm-name">{c.name} <small>· {c.date}</small></span>
                                        <input inputMode="decimal" aria-label={`Amount for ${c.name}`} value={capexText[c.goalId] ?? String(Math.round(c.amount))} onChange={e => setCapexText(prev => ({ ...prev, [c.goalId]: e.target.value }))} />
                                    </label>
                                    <p className="ipm-sub">
                                        {c.boost > 0 && `${eur(c.boost)} added to reach a multiple of €1,000. `}
                                        {c.quota - c.amount > 0.5 && `It would need ${eur(c.quota)} by now. `}
                                        {c.form === 'cash' ? 'Due soon: it stays in cash.'
                                            : c.bondAmount > 0 ? `${eur(c.bondAmount)} of bonds, new money and YNAB cash together${c.keptCash > 0 ? `; ${eur(c.keptCash)} stays in cash` : ''}.`
                                                : `Stays in cash${c.noBoost ? `: ${NO_BOOST[c.noBoost]}` : ''}.`}
                                        {c.bondAmount > c.toSearch && ` ${eur(c.bondAmount - c.toSearch)} is already planned on a virtual bond.`}
                                    </p>
                                    {c.toSearch > 0 && (
                                        <div className="ipm-row">
                                            <span className="ipm-name">
                                                {bond ? <>{bond.name} <small>· {bond.isin} · {bond.maturityDate} · {bond.price.toFixed(2)}{bond.yield != null ? ` · ${bond.yield.toFixed(2)}%` : ''}{c.portfolioId ? ` · in ${nameOf(c.portfolioId)}, on ${brokerName(c.brokerId)}` : ''}</small></>
                                                    : bond === undefined ? <small>Looking for bonds…</small>
                                                        : bondPick[c.goalId] === null ? <small>No bond now: the money stays in cash.</small>
                                                            : <small>No Italian bond to suggest, 1–6 months before: widen the search.</small>}
                                            </span>
                                            <button type="button" className="btn btn-sm" aria-label={`Choose the bond for ${c.name}`} onClick={() => setPicking(c.goalId)}>{bond ? 'Change…' : 'Choose…'}</button>
                                        </div>
                                    )}
                                    {c.toSearch > 0 && bond && !c.portfolioId && <p className="ipm-warn">No portfolio has the goal role: choose where the bond goes.</p>}
                                    {bond && c.toSearch > 0 && bond.maturityDate > c.date && <p className="ipm-warn">⚠ It matures after the capex.</p>}
                                    {inYnab(c) && <p className="ipm-ynab">{ynabSteps(c)}</p>}
                                </div>
                            );
                        })}
                        {plan.capex.some(inYnab) && <button type="button" className="btn btn-sm" onClick={() => void copyYnab()}>{copied ? 'Copied' : 'Copy the YNAB steps'}</button>}
                    </section>
                )}

                <section className="ipm-level">
                    <h4>3 · Growth <span>{eur(plan.totals.growth)}</span></h4>
                    {growth.length === 0 ? <p className="ipm-sub">Nothing left for growth.</p> : growth.map(x => (
                        <div key={x.line.portfolioId}>
                            <div className="ipm-row"><span className="ipm-name">{nameOf(x.line.portfolioId)} <small>· on {brokerName(x.line.brokerId)}</small></span><span>{eur(x.line.amount)}</span></div>
                            <p className="ipm-sub">{ordersText(x.orders)}</p>
                        </div>
                    ))}
                </section>

                {plan.wires.length > 0 && (
                    <section className="ipm-level">
                        <h4>Transfers first</h4>
                        {plan.wires.map(w => <div key={`${w.from}>${w.to}`} className="ipm-row"><span className="ipm-name">{brokerName(w.from)} → {brokerName(w.to)}</span><span>{eur(w.amount)}</span></div>)}
                        <label className="ipm-sub"><input type="checkbox" checked={wiresOn} onChange={e => setWiresOn(e.target.checked)} /> Update the brokers' cash with these transfers when I confirm</label>
                    </section>
                )}

                <div className="ipm-actions">
                    <button type="button" className="btn" onClick={onClose}>Cancel</button>
                    <button type="button" className="btn btn-primary" disabled={orderCount === 0} onClick={review}>{orderCount === 0 ? 'Nothing to buy now' : `Review ${orderCount} order${orderCount === 1 ? '' : 's'}…`}</button>
                </div>
            </div>
        </div>
        {pickingFor && (
            <BondPickerModal
                capexName={pickingFor.name}
                capexDate={pickingFor.date.slice(0, 10)}
                nominal={pickingFor.toSearch}
                current={pickedOf(pickingFor.goalId) ?? undefined}
                portfolioId={pickingFor.portfolioId}
                brokerId={pickingFor.brokerId}
                portfolios={portfolios}
                brokers={scopedBrokers.filter(b => !b.illiquid)}
                onPick={choice => { setBondPick(prev => ({ ...prev, [pickingFor.goalId]: choice })); setPicking(null); }}
                onSkip={() => { setBondPick(prev => ({ ...prev, [pickingFor.goalId]: null })); setPicking(null); }}
                onClose={() => setPicking(null)}
            />
        )}
        </>
    );
};

/** What to do on the YNAB category, in one line. */
const ynabSteps = (c: CapexPlan): string => {
    const y = c.ynab;
    const steps = [
        c.amount > 0.5 ? `assign ${eur(c.amount)}` : '',
        c.toSearch > 0 ? `after buying, move ${eur(c.toSearch)} out and set the target from ${eur(y.before)} to ${eur(y.target)}` : `target ${eur(y.target)}`,
        y.toSave > 0.5 && new Date(y.date) <= new Date() ? `${eur(y.toSave)} still missing, its date has passed`
            : y.toSave > 0.5 ? `${eur(y.monthly)} a month until ${y.date}` : 'nothing left to save',
    ].filter(Boolean);
    return `YNAB · ${c.name}: ${steps.join('; ')}.${c.toSearch > 0 ? ` Keep the [PRB] line in the note at the whole target${y.noteFirst ? ': write it first, it is missing' : ''}.` : ''}`;
};

export default InvestmentPlanModal;
