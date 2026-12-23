import { useState } from 'react';
import { fetchBondMaturities } from '../../services/bondProposals';
import type { BondProposal, PriceSource } from '../../types';

export interface BondFormValues {
    isin: string;
    name: string;
    /** YYYY-MM-DD, '' = unknown. */
    maturity: string;
    /** € per 100 of nominal, as typed. */
    price: string;
    source: PriceSource;
    portfolioId: string;
    brokerId: string;
    /** Quote currency of the bond picked. */
    currency: string;
}

export const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;

/** The bond to buy: picked from a search, or typed by its ISIN. */
export const useBondForm = (initial: Partial<BondFormValues>, all: BondProposal[]) => {
    const [values, setValues] = useState<BondFormValues>({
        isin: '', name: '', maturity: '', price: '', source: 'MOT', portfolioId: '', brokerId: '', currency: 'EUR', ...initial,
    });
    const set = (p: Partial<BondFormValues>) => setValues(prev => ({ ...prev, ...p }));

    const select = (b: BondProposal) => {
        const currency = b.currency || 'EUR';
        // The app records prices in euro: another currency's quote is not one.
        set({ isin: b.isin, name: b.name, maturity: b.maturityDate.slice(0, 10), currency, price: b.price && currency === 'EUR' ? String(b.price) : '', source: 'MOT' });
    };
    const typeIsin = (raw: string) => {
        const isin = raw.trim().toUpperCase();
        if (isin === values.isin) return;
        const known = all.find(b => b.isin === isin);
        if (known) { select(known); return; }
        // Another bond: nothing of the previous one holds.
        set({ isin, name: '', maturity: '', price: '', currency: 'EUR' });
        if (ISIN_RE.test(isin)) void fetchBondMaturities([isin]).then(m => {
            if (m[isin]) setValues(prev => prev.isin === isin && !prev.maturity ? { ...prev, maturity: m[isin].slice(0, 10) } : prev);
        });
    };
    const n = Number(values.price.replace(',', '.'));
    return { values, set, select, typeIsin, price: values.price.trim() !== '' && n > 0 ? n : 0 };
};

export type BondFormState = ReturnType<typeof useBondForm>;
