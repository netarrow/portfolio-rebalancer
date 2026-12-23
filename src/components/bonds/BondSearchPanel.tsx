import React, { useState } from 'react';
import type { BondProposal } from '../../types';
import type { BondSearch } from '../../utils/bondSearch';
import type { BondSearchState } from './useBondSearch';
import './bonds.css';

interface Props {
    state: BondSearchState;
    selectedIsin: string;
    onSelect: (bond: BondProposal) => void;
    /** What to do when nothing is found, after "Widen the search". */
    otherwise?: string;
}

/** Filters and results of a bond search. */
const BondSearchPanel: React.FC<Props> = ({ state, selectedIsin, onSelect, otherwise }) => {
    const { search, patch, all, results, valid, loading } = state;
    const [minYield, setMinYield] = useState(search.minYield === undefined ? '' : String(search.minYield));
    const typeYield = (raw: string) => {
        setMinYield(raw);
        const n = Number(raw.replace(',', '.'));
        patch({ minYield: raw.trim() !== '' && Number.isFinite(n) ? n : undefined });
    };
    const countries = [...new Set([...all.map(b => b.isin.slice(0, 2)), ...(search.country ? [search.country] : [])])].sort();

    return (
        <>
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
                    <input type="text" inputMode="decimal" placeholder="any" value={minYield} onChange={e => typeYield(e.target.value)} />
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
                {!valid ? <p className="bpk-warn">Set two dates, the first before the second.</p>
                    : loading ? <p>Looking for bonds…</p>
                        : results.length === 0 ? <p>No bond found{all.length > 0 ? ` with these filters (${all.length} without)` : ' in these dates'}. Widen the search{otherwise ? `, or ${otherwise}` : ''}.</p>
                            : (
                                <table>
                                    <thead><tr><th>Bond</th><th>Maturity</th><th>Price</th><th>Coupon</th><th>Yield</th></tr></thead>
                                    <tbody>
                                        {results.map(({ bond: b, fit, tags }) => (
                                            <tr key={b.isin} className={b.isin === selectedIsin ? 'sel' : ''} onClick={() => onSelect(b)}>
                                                <td>
                                                    <button type="button" className="bpk-pick" aria-pressed={b.isin === selectedIsin}>{fit === 0 && '★ '}{b.name}</button>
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
            <p className="bpk-hint">★ below par, redeemed at 100, with a coupon: most of the return comes from the pull to 100. Zero-coupon, inflation-linked and non-EUR bonds go last.</p>
        </>
    );
};

export default BondSearchPanel;
