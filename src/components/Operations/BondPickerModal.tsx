import React from 'react';
import type { Broker, Portfolio, PriceSource } from '../../types';
import { defaultBondSearch, type BondSearch } from '../../utils/bondSearch';
import BondFields from '../bonds/BondFields';
import BondSearchPanel from '../bonds/BondSearchPanel';
import { ISIN_RE, useBondForm } from '../bonds/useBondForm';
import { useBondSearch } from '../bonds/useBondSearch';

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

const eur = (v: number) => `€${v.toLocaleString('en-IE', { maximumFractionDigits: 2 })}`;

/** Search the bond monitors, or type a bond in, for one capex of the plan. */
const BondPickerModal: React.FC<Props> = ({ capexName, capexDate, nominal, current, portfolioId, brokerId, portfolios, brokers, onPick, onSkip, onClose }) => {
    const state = useBondSearch(current?.search ?? defaultBondSearch(capexDate));
    const form = useBondForm({
        ...(current ? { isin: current.isin, name: current.name, maturity: current.maturityDate, price: String(current.price), source: current.source } : {}),
        portfolioId: portfolioId ?? '', brokerId: brokerId ?? '',
    }, state.all);
    const { values: v, price } = form;

    const missing = [
        !ISIN_RE.test(v.isin) ? 'a valid ISIN' : '',
        !v.maturity ? 'the maturity' : '',
        !price ? 'the price' : '',
        !v.portfolioId ? 'a portfolio' : '',
        !v.brokerId ? 'a broker' : '',
    ].filter(Boolean);
    const confirm = () => onPick({
        isin: v.isin, name: v.name.trim() || v.isin, maturityDate: v.maturity, price, source: v.source,
        yield: state.all.find(b => b.isin === v.isin)?.yield ?? (current?.isin === v.isin ? current.yield : undefined) ?? undefined,
        ...(v.portfolioId !== portfolioId || current?.portfolioId ? { portfolioId: v.portfolioId } : {}),
        ...(v.brokerId !== brokerId || current?.brokerId ? { brokerId: v.brokerId } : {}),
        search: state.search,
    });

    return (
        <div className="modal-overlay" style={{ zIndex: 1100 }} onClick={onClose}>
            <div className="modal-content bpk" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Bond for ${capexName}`}>
                <h3>Bond for {capexName}</h3>
                <p className="bpk-hint">Due {capexDate} · {eur(nominal)} of nominal to buy. Change the amount of the capex in the plan to buy more or less.</p>
                <BondSearchPanel state={state} selectedIsin={v.isin} onSelect={form.select} otherwise="type the bond below" />
                <BondFields form={form} portfolios={portfolios} brokers={brokers} neededBy={capexDate} />
                <p className="bpk-hint">{missing.length > 0 ? `Still to fill in: ${missing.join(', ')}.`
                    : `Buy ${nominal / 100} units ≈ ${eur(nominal / 100 * price)}, accrued interest and fees apart.`}</p>
                <div className="bpk-actions">
                    <button type="button" className="btn" onClick={onSkip}>Do not buy now</button>
                    <button type="button" className="btn" onClick={onClose}>Cancel</button>
                    <button type="button" className="btn btn-primary" disabled={missing.length > 0} onClick={confirm}>Use this bond</button>
                </div>
            </div>
        </div>
    );
};

export default BondPickerModal;
