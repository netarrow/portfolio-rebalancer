import React, { useMemo, useState } from 'react';
import { usePortfolio } from '../../context/PortfolioContext';
import type { YnabGoal, YnabGoalAllocation } from '../../types';
import { buildPortfolioTree } from '../../utils/portfolioGroups';
import { wholeTakenBy } from '../../utils/groupGoalAllocations';
import { getVirtualBondTicker, getVirtualBondId, isVirtualBondTicker } from '../../types';

interface Props {
    ynabGoal: YnabGoal;
    editing: YnabGoalAllocation | null;
    onClose: () => void;
}

/** Prefix of the group options in the portfolio select. */
const GROUP_OPTION = 'group:';

const formatCurrency = (value: number, iso: string = 'EUR') =>
    new Intl.NumberFormat('en-IE', { style: 'currency', currency: iso, maximumFractionDigits: 2 }).format(value);

const AllocationModal: React.FC<Props> = ({ ynabGoal, editing, onClose }) => {
    const {
        portfolios,
        addAllocation,
        updateAllocation,
        getPortfolioAllocationSummary,
        ynabGoals,
        ynabGoalAllocations,
        assetSettings,
        virtualBonds,
    } = usePortfolio();

    const [portfolioId, setPortfolioId] = useState<string>(editing?.portfolioId ?? '');

    // On a whole parent/child group: `portfolioId` is its parent.
    const [group, setGroup] = useState<boolean>(!!editing?.group);
    const [ticker, setTicker] = useState<string>(editing?.ticker ?? '');
    const [amount, setAmount] = useState<string>(editing && !editing.whole ? String(editing.amount) : '');
    // No amount: everything the portfolio (or group) holds, as it changes.
    const [whole, setWhole] = useState<boolean>(!!editing?.whole);
    // What editing gives back; a whole allocation was never counted as taken.
    const freed = editing && !editing.whole ? editing.amount : 0;

    const selectedPortfolio = group ? undefined : portfolios.find(p => p.id === portfolioId);

    // Rows of the chosen portfolio a goal can be pinned to: its targets, its
    // market groups and every virtual bond still waiting to be concretized.
    const rowOptions = useMemo(() => {
        if (!selectedPortfolio) return [];
        const keys = new Set<string>([
            ...Object.keys(selectedPortfolio.allocations || {}),
            ...Object.keys(selectedPortfolio.amountTargets || {}),
            ...(selectedPortfolio.allocationGroups || []).map(g => g.id),
            ...virtualBonds.filter(vb => !vb.resolvedIsin).map(vb => getVirtualBondTicker(vb.id)),
        ]);
        if (editing?.ticker) keys.add(editing.ticker);
        return Array.from(keys).map(key => {
            const group = selectedPortfolio.allocationGroups?.find(g => g.id === key);
            const vb = isVirtualBondTicker(key) ? virtualBonds.find(b => b.id === getVirtualBondId(key)) : undefined;
            const label = group ? `${group.label} (group)`
                : vb ? `${vb.label} (virtual bond, ${vb.targetMaturityDate})`
                : `${assetSettings.find(s => s.ticker.toUpperCase() === key.toUpperCase())?.label || key} (${key})`;
            return { key, label };
        }).sort((a, b) => a.label.localeCompare(b.label));
    }, [selectedPortfolio, virtualBonds, assetSettings, editing]);

    // On a row of an amount-mode portfolio the amount is that row's € target,
    // so it isn't capped by what the portfolio holds today.
    const isRowTarget = !!ticker && selectedPortfolio?.targetMode === 'amount';
    const [allowOver, setAllowOver] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    const summary = useMemo(() => {
        if (!portfolioId) return null;
        const s = getPortfolioAllocationSummary(portfolioId, group);
        if (editing && editing.portfolioId === portfolioId) {
            return { ...s, available: s.available + freed };
        }
        return s;
        // ynabGoalAllocations included so summary recomputes when allocations change
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [portfolioId, group, ynabGoalAllocations, editing]);

    const takenBy = portfolioId ? wholeTakenBy({ portfolioId, group }, ynabGoalAllocations, ynabGoals, portfolios, editing?.id) : undefined;

    const amountNumber = parseFloat(amount);
    const overAlloc = !whole && !isRowTarget && summary !== null && isFinite(amountNumber) && amountNumber > summary.available;

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!portfolioId) {
            setError('Select a portfolio.');
            return;
        }
        if (!whole && (!isFinite(amountNumber) || amountNumber <= 0)) {
            setError('Enter a valid amount.');
            return;
        }
        const result = editing
            ? updateAllocation(editing.id, { amount: whole ? 0 : amountNumber, ticker: ticker || undefined, whole, allowOverallocation: allowOver })
            : addAllocation({ portfolioId, ynabGoalId: ynabGoal.id, amount: whole ? 0 : amountNumber, ticker: ticker || undefined, group, whole, allowOverallocation: allowOver });
        if (!result.ok) {
            setError(result.error || 'Save failed.');
            return;
        }
        onClose();
    };

    const portfolioOptions = useMemo(() => {
        return [...portfolios].sort((a, b) => a.order - b.order).map(p => {
            const s = getPortfolioAllocationSummary(p.id);
            const avail = editing && editing.portfolioId === p.id ? s.available + freed : s.available;
            return {
                id: p.id,
                label: `${p.name} — available ${formatCurrency(avail)} of ${formatCurrency(s.currentValue)}`,
            };
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [portfolios, ynabGoalAllocations, editing]);

    const groupOptions = useMemo(() => buildPortfolioTree(portfolios).groups.map(g => {
        const s = getPortfolioAllocationSummary(g.parent.id, true);
        const avail = editing?.group && editing.portfolioId === g.parent.id ? s.available + freed : s.available;
        return {
            id: g.parent.id,
            label: `${g.members.map(m => m.name).join(' + ')} — available ${formatCurrency(avail)} of ${formatCurrency(s.currentValue)}`,
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [portfolios, ynabGoalAllocations, editing]);

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: 520, width: '95vw' }}>
                <h3 style={{ marginTop: 0 }}>
                    {editing ? 'Edit allocation' : 'Add allocation'} · {ynabGoal.name}
                </h3>
                <form onSubmit={handleSubmit}>
                    <div className="form-group">
                        <label className="form-label">{groupOptions.length > 0 ? 'Portfolio or group' : 'Portfolio'}</label>
                        <select
                            className="form-select"
                            value={group ? `${GROUP_OPTION}${portfolioId}` : portfolioId}
                            onChange={e => {
                                const onGroup = e.target.value.startsWith(GROUP_OPTION);
                                setGroup(onGroup);
                                setPortfolioId(onGroup ? e.target.value.slice(GROUP_OPTION.length) : e.target.value);
                                setTicker('');
                                setError(null);
                            }}
                            disabled={!!editing}
                        >
                            <option value="">— Select portfolio —</option>
                            {groupOptions.length > 0 && (
                                <optgroup label="Parent/child groups">
                                    {groupOptions.map(o => (
                                        <option key={o.id} value={`${GROUP_OPTION}${o.id}`}>{o.label}</option>
                                    ))}
                                </optgroup>
                            )}
                            <optgroup label="Single portfolios">
                                {portfolioOptions.map(o => (
                                    <option key={o.id} value={o.id}>{o.label}</option>
                                ))}
                            </optgroup>
                        </select>
                        {group && (
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                                The goal counts on the whole group. Each member&apos;s part follows what it holds: when the goal is
                                within the Goal Pyramid horizon, cash and bonds first, wherever they are; further out, pro rata.
                            </div>
                        )}
                    </div>
                    {portfolioId && (
                        <div className="form-group">
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                                <input
                                    type="checkbox"
                                    checked={whole}
                                    onChange={e => { setWhole(e.target.checked); setTicker(''); setError(null); }}
                                />
                                {group ? 'The whole group is for this capex' : 'The whole portfolio is for this capex'}
                            </label>
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                                {whole && summary
                                    ? <>No amount to enter: it counts for all it is worth, <strong>{formatCurrency(summary.available)}</strong> today, and follows it from now on. What other capex have here in € is left out.</>
                                    : 'No amount to enter or keep up to date: everything it holds counts for this capex.'}
                            </div>
                        </div>
                    )}
                    {takenBy && (whole || takenBy.id !== ynabGoal.id) && (
                        <div style={{ background: 'rgba(245, 158, 11, 0.12)', padding: '0.6rem 0.75rem', borderRadius: 'var(--radius-md)', marginBottom: '0.75rem', fontSize: '0.85rem' }}>
                            {whole
                                ? <>&ldquo;{takenBy.name}&rdquo; already takes the whole of it: only one capex can.</>
                                : <>&ldquo;{takenBy.name}&rdquo; takes the whole of it: an amount set here is taken off that capex.</>}
                        </div>
                    )}
                    {selectedPortfolio && !whole && (
                        <div className="form-group">
                            <label className="form-label">Covering asset</label>
                            <select
                                className="form-select"
                                value={ticker}
                                onChange={e => { setTicker(e.target.value); setError(null); }}
                            >
                                <option value="">Whole portfolio</option>
                                {rowOptions.map(o => (
                                    <option key={o.key} value={o.key}>{o.label}</option>
                                ))}
                            </select>
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                                {selectedPortfolio.targetMode === 'amount'
                                    ? 'Capex matching portfolio: the asset\'s € target becomes the sum of the capex pinned to it, due by the nearest capex date.'
                                    : 'Switch this portfolio to "Target in €" to plan buys from the capex pinned to its assets.'}
                            </div>
                        </div>
                    )}
                    {!whole && <div className="form-group">
                        <label className="form-label">{isRowTarget ? 'Target for this asset (€)' : 'Amount (€)'}</label>
                        <input
                            type="number"
                            step="0.01"
                            className="form-input"
                            value={amount}
                            onChange={e => { setAmount(e.target.value); setError(null); }}
                            autoFocus
                        />
                        {summary !== null && !isRowTarget && (
                            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                                Available: <strong>{formatCurrency(summary.available)}</strong> of {formatCurrency(summary.currentValue)}
                                {summary.allocated > 0 && (
                                    <> · already allocated {formatCurrency(summary.allocated)} on other goals</>
                                )}
                            </div>
                        )}
                    </div>}
                    {overAlloc && (
                        <div style={{ background: 'rgba(245, 158, 11, 0.12)', padding: '0.6rem 0.75rem', borderRadius: 'var(--radius-md)', marginBottom: '0.75rem', fontSize: '0.85rem' }}>
                            Over the available value.
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.4rem' }}>
                                <input type="checkbox" checked={allowOver} onChange={e => setAllowOver(e.target.checked)} />
                                Allow over-allocation (accept drift)
                            </label>
                        </div>
                    )}
                    {error && (
                        <div style={{ background: 'rgba(220, 38, 38, 0.1)', color: '#b91c1c', padding: '0.6rem 0.75rem', borderRadius: 'var(--radius-md)', marginBottom: '0.75rem', fontSize: '0.85rem' }}>
                            {error}
                        </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                        <button type="button" className="btn" onClick={onClose}>Cancel</button>
                        <button
                            type="submit"
                            className="btn btn-primary"
                            disabled={(overAlloc && !allowOver) || (whole && !!takenBy)}
                        >
                            {editing ? 'Save' : 'Add'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default AllocationModal;
