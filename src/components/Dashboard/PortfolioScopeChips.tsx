import React from 'react';

export interface PortfolioScopeChip {
    id: string;
    name: string;
    /** Same colour the portfolio has in the charts. */
    color: string;
    isChild?: boolean;
    title?: string;
}

interface Props {
    chips: PortfolioScopeChip[];
    excludedIds: string[];
    onChange: (excludedIds: string[]) => void;
    /** Value of what is counted, and of everything. */
    countedValue: number;
    totalValue: number;
}

const fmtEur = (n: number) =>
    n.toLocaleString('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

/** One toggle chip per portfolio: what is off is left out of every Stats figure. */
const PortfolioScopeChips: React.FC<Props> = ({ chips, excludedIds, onChange, countedValue, totalValue }) => {
    const excluded = new Set(excludedIds);
    const activeCount = chips.filter(c => !excluded.has(c.id)).length;
    const allActive = activeCount === chips.length;

    const toggle = (id: string) =>
        onChange(excluded.has(id) ? excludedIds.filter(x => x !== id) : [...excludedIds, id]);

    return (
        <div className="stats-scope" role="group" aria-label="Portfolios counted in the statistics">
            <div className="stats-scope-header">
                <span className="stats-scope-title">Portfolios counted</span>
                <span className="stats-scope-summary" aria-live="polite">
                    <strong>{fmtEur(countedValue)}</strong>
                    {!allActive && (
                        <> of {fmtEur(totalValue)}{totalValue > 0 && ` (${((countedValue / totalValue) * 100).toFixed(1)}%)`}</>
                    )}
                </span>
                <span className="stats-scope-actions">
                    <button type="button" onClick={() => onChange([])} disabled={allActive}>All</button>
                    <button type="button" onClick={() => onChange(chips.map(c => c.id))} disabled={activeCount === 0}>None</button>
                </span>
            </div>
            <div className="stats-scope-chips">
                {chips.map(chip => {
                    const active = !excluded.has(chip.id);
                    return (
                        <button
                            key={chip.id}
                            type="button"
                            className={`stats-scope-chip${active ? ' active' : ''}`}
                            aria-pressed={active}
                            title={chip.title ?? `${chip.name} is ${active ? 'counted — click to leave it out' : 'left out — click to count it'}`}
                            onClick={() => toggle(chip.id)}
                        >
                            <span className="stats-scope-dot" style={{ '--chip-color': chip.color } as React.CSSProperties} />
                            {chip.isChild && <span aria-hidden="true">↳</span>}
                            {chip.name}
                        </button>
                    );
                })}
            </div>
        </div>
    );
};

export default PortfolioScopeChips;
