import React from 'react';
import { totalsByTier, type Purchase } from '../../utils/purchaseTiming';
import { TIER_STYLE } from './purchaseTiers';

interface Props {
    purchases: Purchase[];
    assetLabel: (ticker: string) => string;
}

const eur = (v: number, digits = 0) => `€${v.toLocaleString(undefined, { maximumFractionDigits: digits })}`;

/** How much money was spent near the high and how much on a dip, with the buys behind it. */
const PurchaseTimingPanel: React.FC<Props> = ({ purchases, assetLabel }) => {
    const totals = totalsByTier(purchases);
    const spent = purchases.reduce((sum, p) => sum + p.cost, 0);
    const known = purchases.filter(p => p.fromHighPct !== null);
    const knownCost = known.reduce((sum, p) => sum + p.cost, 0);
    const average = knownCost > 0 ? known.reduce((sum, p) => sum + p.cost * p.fromHighPct!, 0) / knownCost : null;

    return (
        <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid rgba(148, 163, 184, 0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.25rem 1rem', marginBottom: '0.6rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                <span>
                    <b style={{ color: 'var(--text-primary)' }}>{eur(spent)} bought in this range</b>, by distance from each asset's 12-month high
                </span>
                {average !== null && (
                    <span title="Average weighted by the money spent, over the classified buys">
                        on average <b style={{ color: 'var(--text-primary)' }}>{Math.abs(average).toFixed(1)}%</b> below the high
                    </span>
                )}
            </div>

            <div aria-hidden="true" style={{ display: 'flex', gap: '2px', height: '12px', borderRadius: '4px', overflow: 'hidden', marginBottom: '0.75rem' }}>
                {totals.map(t => <div key={t.tier} style={{ flex: `${t.cost} 0 2px`, background: TIER_STYLE[t.tier].color }} />)}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '0.75rem' }}>
                {totals.map(t => (
                    <div key={t.tier}>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-primary)' }}>
                            <span aria-hidden="true" style={{ color: TIER_STYLE[t.tier].color }}>{TIER_STYLE[t.tier].glyph}</span> {TIER_STYLE[t.tier].label}
                        </div>
                        <div style={{ fontWeight: 700, fontSize: '1.15rem', color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>
                            {eur(t.cost)} <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{t.pct.toFixed(0)}%</span>
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                            {TIER_STYLE[t.tier].hint} · {t.count} {t.count === 1 ? 'buy' : 'buys'}
                        </div>
                    </div>
                ))}
            </div>

            {totals.some(t => t.tier === 'unknown') && (
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.75rem 0 0' }}>
                    Not classified: fewer than 90 days of prices before the buy. "Update History" downloads the missing year where the source has it.
                </p>
            )}

            <details style={{ marginTop: '0.75rem' }}>
                <summary style={{ cursor: 'pointer', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>All purchases ({purchases.length})</summary>
                <div style={{ overflow: 'auto', maxHeight: '360px', marginTop: '0.5rem' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', fontVariantNumeric: 'tabular-nums' }}>
                        <thead>
                            <tr>
                                {['Date', 'Asset', 'From high', 'Spent', 'Price'].map((h, i) => (
                                    <th key={h} style={{ ...cellStyle, textAlign: i > 1 ? 'right' : 'left', color: 'var(--text-secondary)', fontWeight: 600 }}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {[...purchases].reverse().map(p => (
                                <tr key={p.id}>
                                    <td style={{ ...cellStyle, whiteSpace: 'nowrap' }}>{p.date}</td>
                                    <td style={{ ...cellStyle, minWidth: '110px' }}>{assetLabel(p.ticker)}</td>
                                    <td style={{ ...cellStyle, textAlign: 'right', whiteSpace: 'nowrap' }} title={TIER_STYLE[p.tier].label}>
                                        <span aria-hidden="true" style={{ color: TIER_STYLE[p.tier].color }}>{TIER_STYLE[p.tier].glyph}</span>{' '}
                                        {p.fromHighPct === null ? 'n/a' : `${p.fromHighPct.toFixed(1).replace(/^-0\.0$/, '0.0')}%`}
                                    </td>
                                    <td style={{ ...cellStyle, textAlign: 'right' }}>{eur(p.cost)}</td>
                                    <td style={{ ...cellStyle, textAlign: 'right' }}>{eur(p.price, 2)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </div>
    );
};

const cellStyle: React.CSSProperties = {
    padding: '0.4rem 0.5rem',
    borderBottom: '1px solid rgba(148, 163, 184, 0.18)',
};

export default PurchaseTimingPanel;
