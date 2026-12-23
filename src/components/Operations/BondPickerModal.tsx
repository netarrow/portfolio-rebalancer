import React, { useEffect, useMemo, useState } from 'react';
import { fetchBondMaturities, fetchBondProposals } from '../../services/bondProposals';
import type { BondProposal, Broker, Portfolio, PriceSource } from '../../types';
import { bondSearchWindow, defaultBondSearch, filterBonds, type BondSearch } from '../../utils/bondSearch';
import './InvestmentPlan.css';

/** The bond to buy for a capex, as picked or typed. */
export interface BondChoice {
    isin: string;
    name: string;
    maturityDate: string;
    /** € per 100 of nominal. */
    price: number;
    yield?: number;
    source: PriceSource;
    /** Set when changed by hand: else the plan's own. */
    portfolioId?: string;
    brokerId?: string;
    /** The search it came from, to reopen the form as it was. */
    search?: BondSearch;
}

interface Props {
    capexName: string;
    capexDate: string;
    /** € of nominal to buy. */
    nominal: number;
    current?: BondChoice;
    portfolioId?: string;
    brokerId?: string;
    portfolios: Portfolio[];
    brokers: Broker[];
    onPick: (choice: BondChoice) => void;
    /** Leave the money in cash for now. */
    onSkip: () => void;
    onClose: () => void;
}

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const eur = (v: number) => `€${v.toLocaleString('en-IE', { maximumFractionDigits: 2 })}`;
const num = (t: string): number | undefined => {
    const n = Number(t.replace(',', '.'));
    return t.trim() !== '' && Number.isFinite(n) ? n : undefined;
};

/** Search the bond monitors, or type a bond in, for one capex of the plan. */
const BondPickerModal: React.FC<Props> = ({ capexName, capexDate, nominal, current, portfolioId, brokerId, portfolios, brokers, onPick, onSkip, onClose }) => {
    const [search, setSearch] = useState<BondSearch>(() => current?.search ?? defaultBondSearch(capexDate));
    const [minYield, setMinYield] = useState(search.minYield === undefined ? '' : String(search.minYield));
    const patch = (p: Partial<BondSearch>) => setSearch(prev => ({ ...prev, ...p }));

    const [isin, setIsin] = useState(current?.isin ?? '');
    const [name, setName] = useState(current?.name ?? '');
    const [maturity, setMaturity] = useState(current?.maturityDate ?? '');
    const [price, setPrice] = useState(current ? String(current.price) : '');
    const [currency, setCurrency] = useState('EUR');
    const [source, setSource] = useState<PriceSource>(current?.source ?? 'MOT');
    const [portfolio, setPortfolio] = useState(portfolioId ?? '');
    const [broker, setBroker] = useState(brokerId ?? '');

    // Results of the last search answered, keyed by its parameters.
    const window = bondSearchWindow(search);
    const searchKey = window ? `${search.market}|${window.targetDate}|${window.maxMonthsBefore}` : '';
    const [found, setFound] = useState<{ key: string; list: BondProposal[] }>({ key: '', list: [] });
    useEffect(() => {
        if (!searchKey) return;
        let cancelled = false;
        const [market, targetDate, months] = searchKey.split('|');
        // Dates are typed a digit at a time: wait for them to settle.
        const timer = setTimeout(() => {
            void Promise.all((market === 'ALL' ? ['IT', 'EU'] as const : [market as 'IT' | 'EU'])
                .map(universe => fetchBondProposals({ targetDate, universe, minMonthsBefore: 0, maxMonthsBefore: Number(months) })))
                .then(lists => { if (!cancelled) setFound({ key: searchKey, list: lists.flat() }); });
        }, 300);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [searchKey]);
    const loading = searchKey !== '' && found.key !== searchKey;
    const results = useMemo(() => found.key === searchKey ? filterBonds(found.list, { ...search, minYield: num(minYield) }) : [], [found, searchKey, search, minYield]);
    const countries = [...new Set([...found.list.map(b => b.isin.slice(0, 2)), ...(search.country ? [search.country] : [])])].sort();

    const select = (b: BondProposal) => {
        setIsin(b.isin);
        setName(b.name);
        setMaturity(b.maturityDate.slice(0, 10));
        setCurrency(b.currency || 'EUR');
        // The app records prices in euro: another currency's quote is not one.
        setPrice(b.price && (b.currency || 'EUR') === 'EUR' ? String(b.price) : '');
        setSource('MOT');
    };
    const typeIsin = (raw: string) => {
        const v = raw.trim().toUpperCase();
        if (v === isin) return;
        // Another bond: nothing of the previous one holds.
        setIsin(v); setName(''); setMaturity(''); setPrice(''); setCurrency('EUR');
        const known = found.list.find(b => b.isin === v);
        if (known) select(known);
        else if (ISIN_RE.test(v)) void fetchBondMaturities([v]).then(m => { if (m[v]) setMaturity(prev => prev || m[v].slice(0, 10)); });
    };

    const priceNum = num(price);
    const missing = [
        !ISIN_RE.test(isin) ? 'a valid ISIN' : '',
        !maturity ? 'the maturity' : '',
        !(priceNum && priceNum > 0) ? 'the price' : '',
        !portfolio ? 'a portfolio' : '',
        !broker ? 'a broker' : '',
    ].filter(Boolean);
    const confirm = () => onPick({
        isin, name: name.trim() || isin, maturityDate: maturity, price: priceNum!, source,
        yield: found.list.find(b => b.isin === isin)?.yield ?? (current?.isin === isin ? current.yield : undefined) ?? undefined,
        ...(portfolio !== portfolioId || current?.portfolioId ? { portfolioId: portfolio } : {}),
        ...(broker !== brokerId || current?.brokerId ? { brokerId: broker } : {}),
        search: { ...search, minYield: num(minYield) },
    });

    return (
        <div className="modal-overlay" style={{ zIndex: 1100 }} onClick={onClose}>
            <div className="modal-content ipm" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Bond for ${capexName}`}>
                <h3>Bond for {capexName}</h3>
                <p className="ipm-hint">Due {capexDate} · {eur(nominal)} of nominal to buy. Change the amount of the capex in the plan to buy more or less.</p>

                <div className="bpk-grid">
                    <label>Market
                        <select value={search.market} onChange={e => patch({ market: e.target.value as BondSearch['market'], country: '' })}>
                            <option value="IT">Italy (BTP, BOT…)</option>
                            <option value="EU">Europe</option>
                            <option value="ALL">Italy + Europe</option>
                        </select>
                    </label>
                    <label>Matures from
                        <input type="date" value={search.from} onChange={e => patch({ from: e.target.value })} />
                    </label>
                    <label>Matures by
                        <input type="date" value={search.to} onChange={e => patch({ to: e.target.value })} />
                    </label>
                    <label>Type
                        <select value={search.type} onChange={e => patch({ type: e.target.value as BondSearch['type'] })}>
                            <option value="all">All</option>
                            <option value="fixed">Coupon</option>
                            <option value="zero">Zero coupon</option>
                            <option value="linked">Inflation-linked</option>
                        </select>
                    </label>
                    {search.market !== 'IT' && (
                        <label>Country
                            <select value={search.country} onChange={e => patch({ country: e.target.value })}>
                                <option value="">Any</option>
                                {countries.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                        </label>
                    )}
                    <label>Min. yield %
                        <input inputMode="decimal" placeholder="any" value={minYield} onChange={e => setMinYield(e.target.value)} />
                    </label>
                    <label>Sort by
                        <select value={search.sort} onChange={e => patch({ sort: e.target.value as BondSearch['sort'] })}>
                            <option value="fit">Best fit ★</option>
                            <option value="yield">Highest yield</option>
                            <option value="maturity">Earliest maturity</option>
                            <option value="price">Lowest price</option>
                        </select>
                    </label>
                </div>

                <div className="bpk-list">
                    {!window ? <p className="ipm-warn">Set two dates, the first before the second.</p>
                        : loading ? <p className="ipm-sub">Looking for bonds…</p>
                            : results.length === 0 ? <p className="ipm-sub">No bond found{found.list.length > 0 ? ` with these filters (${found.list.length} without)` : ' in these dates'}. Widen the search, or type the bond below.</p>
                                : (
                                    <table>
                                        <thead><tr><th>Bond</th><th>Maturity</th><th>Price</th><th>Coupon</th><th>Yield</th></tr></thead>
                                        <tbody>
                                            {results.map(({ bond: b, fit, tags }) => (
                                                <tr key={b.isin} className={b.isin === isin ? 'sel' : ''} onClick={() => select(b)}>
                                                    <td>
                                                        <button type="button" className="bpk-pick" aria-pressed={b.isin === isin}>{fit === 0 && '★ '}{b.name}</button>
                                                        <small>{[b.isin, ...tags].join(' · ')}</small>
                                                    </td>
                                                    <td>{b.maturityDate.slice(0, 10)}</td>
                                                    <td>{b.price ? b.price.toFixed(2) : '—'}</td>
                                                    <td>{b.zeroCoupon ? 'ZC' : b.coupon != null ? `${b.coupon.toFixed(2)}%` : '—'}</td>
                                                    <td>{b.yield != null ? `${b.yield.toFixed(2)}%` : '—'}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                )}
                </div>
                <p className="ipm-sub">★ below par, redeemed at 100, with a coupon. Click a bond to fill in the form, or type one yourself.</p>

                <div className="bpk-grid">
                    <label>ISIN<input value={isin} placeholder="IT0005…" onChange={e => typeIsin(e.target.value)} /></label>
                    <label>Name<input value={name} onChange={e => setName(e.target.value)} /></label>
                    <label>Maturity<input type="date" value={maturity} onChange={e => setMaturity(e.target.value)} /></label>
                    <label>Price per 100 (€)<input inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} /></label>
                    <label>Price source
                        <select value={source} onChange={e => setSource(e.target.value as PriceSource)}>
                            <option value="MOT">MOT</option>
                            <option value="FT">FT Markets</option>
                            <option value="ETF">ETF</option>
                        </select>
                    </label>
                    <label>Portfolio
                        <select value={portfolio} onChange={e => setPortfolio(e.target.value)}>
                            <option value="">Select…</option>
                            {portfolios.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                    </label>
                    <label>Broker
                        <select value={broker} onChange={e => setBroker(e.target.value)}>
                            <option value="">Select…</option>
                            {brokers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>
                    </label>
                </div>
                {currency !== 'EUR' && <p className="ipm-warn">⚠ Quoted in {currency}: type its price in euro. What it pays back in euro depends on the exchange rate.</p>}
                {maturity && maturity > capexDate && <p className="ipm-warn">⚠ It matures after the capex: you would have to sell it before.</p>}
                <p className="ipm-sub">{missing.length > 0 ? `Still to fill in: ${missing.join(', ')}.`
                    : `Buy ${nominal / 100} units ≈ ${eur(nominal / 100 * priceNum!)}, accrued interest and fees apart.`}</p>

                <div className="ipm-actions">
                    <button type="button" className="btn" onClick={onSkip}>Do not buy now</button>
                    <button type="button" className="btn" onClick={onClose}>Cancel</button>
                    <button type="button" className="btn btn-primary" disabled={missing.length > 0} onClick={confirm}>Use this bond</button>
                </div>
            </div>
        </div>
    );
};

export default BondPickerModal;
