import React, { useState } from 'react';
import type { VirtualBond, Broker, Portfolio, PriceSource } from '../../types';
import { BOND_LOT_NOMINAL, suggestLotQuantity } from '../../utils/amountTargets';
import { searchOfVirtualBond } from '../../utils/bondSearch';
import BondFields from '../bonds/BondFields';
import BondSearchPanel from '../bonds/BondSearchPanel';
import { useBondForm } from '../bonds/useBondForm';
import { useBondSearch } from '../bonds/useBondSearch';

interface Props {
    bond: VirtualBond;
    brokers: Broker[];
    portfolios: Portfolio[];
    onConfirm: (fill: {
        isin: string; quantity: number; price: number;
        brokerId?: string; portfolioId?: string;
        source?: PriceSource; label?: string; maturityDate?: string;
    }) => void;
    onClose: () => void;
    /** € the bond should hold once bought (amount-mode portfolios). */
    targetAmount?: number;
    /** € already parked on the placeholder. */
    parkedAmount?: number;
    defaultPortfolioId?: string;
    defaultBrokerId?: string;
}

const ConcretizeModal: React.FC<Props> = ({ bond, brokers, portfolios, onConfirm, onClose, targetAmount, parkedAmount = 0, defaultPortfolioId, defaultBrokerId }) => {
    // Opens on the search the bond was planned with, free to change from there.
    const state = useBondSearch(searchOfVirtualBond(bond));
    const form = useBondForm({ portfolioId: defaultPortfolioId ?? '', brokerId: defaultBrokerId ?? '' }, state.all);
    const { values: v, price } = form;
    const [quantity, setQuantity] = useState('');
    const quantityNum = Number(quantity.replace(',', '.')) || 0;

    // What to buy so the bond holds its € target: whole €1,000-nominal lots on
    // bonds (price per 100 → 10 units a lot), whole units otherwise.
    const lotUnits = v.source === 'ETF' ? 1 : price >= 5 ? BOND_LOT_NOMINAL / 100 : BOND_LOT_NOMINAL;
    const suggestedQty = targetAmount ? suggestLotQuantity(targetAmount, price, lotUnits) : 0;
    const suggestedCost = suggestedQty * price;

    const ready = v.isin !== '' && quantityNum > 0 && price > 0;
    const handleConfirm = () => {
        if (!ready) return;
        onConfirm({
            isin: v.isin,
            quantity: quantityNum,
            price,
            brokerId: v.brokerId || undefined,
            portfolioId: v.portfolioId || undefined,
            source: v.source,
            label: v.name.trim() || undefined,
            maturityDate: v.maturity || undefined,
        });
    };

    return (
        <div className="modal-overlay" style={{ zIndex: 1100 }}>
            <div className="modal-content bpk" role="dialog" aria-modal="true" aria-label={`Concretizza: ${bond.label}`}>
                <h3 style={{ color: '#8B5CF6' }}>Concretizza: {bond.label}</h3>
                <p className="bpk-hint">Planned to mature around {bond.targetMaturityDate}. The search opens on what was planned: change it freely.</p>

                <BondSearchPanel state={state} selectedIsin={v.isin} onSelect={form.select} otherwise="type the bond below" />
                <BondFields form={form} portfolios={portfolios} brokers={brokers}>
                    <label>Quantity<input type="text" inputMode="decimal" placeholder="0" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
                </BondFields>
                <p className="bpk-hint">Quantity: 1 is €100 of nominal, so 10 for each €1,000.</p>

                {targetAmount != null && targetAmount > 0 && (
                    <div style={{ padding: 'var(--space-3)', borderRadius: 'var(--radius-md)', background: 'rgba(139, 92, 246, 0.08)', border: '1px solid rgba(139, 92, 246, 0.35)', fontSize: '0.85rem' }}>
                        Target <strong>€{targetAmount.toLocaleString('en-IE', { maximumFractionDigits: 0 })}</strong>
                        {parkedAmount > 0 && <> · parked €{parkedAmount.toLocaleString('en-IE', { maximumFractionDigits: 0 })}</>}
                        {suggestedQty > 0 ? (
                            <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                                <span>
                                    Buy <strong>{suggestedQty}</strong> units
                                    {lotUnits > 1 && <> ({suggestedQty / lotUnits} × €{BOND_LOT_NOMINAL.toLocaleString('en-IE')} nominal)</>}
                                    {' '}≈ <strong>€{suggestedCost.toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                                    {parkedAmount > 0 && (
                                        <span style={{ color: 'var(--text-secondary)' }}>
                                            {' '}— {suggestedCost >= parkedAmount
                                                ? `€${(suggestedCost - parkedAmount).toLocaleString('en-IE', { maximumFractionDigits: 2 })} on top of the parked cash`
                                                : `€${(parkedAmount - suggestedCost).toLocaleString('en-IE', { maximumFractionDigits: 2 })} of the parked cash left over`}
                                        </span>
                                    )}
                                </span>
                                <button type="button" className="btn" style={{ padding: '2px 10px', fontSize: '0.8rem' }} onClick={() => setQuantity(String(suggestedQty))}>Use</button>
                            </div>
                        ) : (
                            <div style={{ marginTop: '6px', color: 'var(--text-secondary)' }}>Enter the price to see how many units to buy.</div>
                        )}
                    </div>
                )}

                <div className="bpk-actions">
                    <button type="button" className="btn" onClick={onClose}>Cancel</button>
                    <button type="button" className="btn btn-primary" onClick={handleConfirm} disabled={!ready} style={{ backgroundColor: '#8B5CF6', borderColor: '#8B5CF6' }}>Concretizza</button>
                </div>
            </div>
        </div>
    );
};

export default ConcretizeModal;
