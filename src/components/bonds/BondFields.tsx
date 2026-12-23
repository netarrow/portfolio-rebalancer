import React from 'react';
import type { Broker, Portfolio, PriceSource } from '../../types';
import type { BondFormState } from './useBondForm';
import './bonds.css';

interface Props {
    form: BondFormState;
    portfolios: Portfolio[];
    brokers: Broker[];
    /** Date the money is needed, to warn about a later maturity. */
    neededBy?: string;
    /** Fields of the single form, after the price. */
    children?: React.ReactNode;
}

/** The bond to buy, filled in by a search or by hand. */
const BondFields: React.FC<Props> = ({ form: { values: v, set, typeIsin }, portfolios, brokers, neededBy, children }) => (
    <>
        <div className="bpk-grid">
            <label>ISIN<input type="text" value={v.isin} placeholder="IT0005…" onChange={e => typeIsin(e.target.value)} /></label>
            <label>Name<input type="text" value={v.name} onChange={e => set({ name: e.target.value })} /></label>
            <label>Maturity<input type="date" value={v.maturity} onChange={e => set({ maturity: e.target.value })} /></label>
            <label>Price per 100 (€)<input type="text" inputMode="decimal" value={v.price} onChange={e => set({ price: e.target.value })} /></label>
            {children}
            <label>Price source
                <select value={v.source} onChange={e => set({ source: e.target.value as PriceSource })}>
                    <option value="MOT">MOT</option>
                    <option value="FT">FT Markets</option>
                    <option value="ETF">ETF</option>
                </select>
            </label>
            <label>Portfolio
                <select value={v.portfolioId} onChange={e => set({ portfolioId: e.target.value })}>
                    <option value="">Select…</option>
                    {portfolios.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
            </label>
            <label>Broker
                <select value={v.brokerId} onChange={e => set({ brokerId: e.target.value })}>
                    <option value="">Select…</option>
                    {brokers.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
            </label>
        </div>
        {v.currency !== 'EUR' && <p className="bpk-warn">⚠ Quoted in {v.currency}: type its price in euro. What it pays back in euro depends on the exchange rate.</p>}
        {neededBy && v.maturity > neededBy && <p className="bpk-warn">⚠ It matures after {neededBy}, when the money is needed: you would have to sell it before.</p>}
    </>
);

export default BondFields;
