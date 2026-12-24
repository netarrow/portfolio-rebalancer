import React, { useState } from 'react';
import Swal from 'sweetalert2';
import { usePortfolio } from '../../context/PortfolioContext';
import './WealthPlan.css';

/** Ties a goal created in the tool to its YNAB category. Nothing without YNAB. */
const LinkToYnab: React.FC<{ goalId: string; name: string; onLinked: () => void }> = ({ goalId, name, onLinked }) => {
    const { ynabConfig, ynabCategories, linkToolGoal, syncYnabBudget, ynabSyncing } = usePortfolio();
    const [categoryId, setCategoryId] = useState('');
    if (!ynabConfig) return null;

    if (ynabCategories.length === 0) return (
        <div className="wp-wide wp-link-row">
            <span className="wp-muted">Not linked to YNAB. Read the YNAB categories to choose its own.</span>
            <button type="button" className="btn btn-sm btn-secondary" disabled={ynabSyncing} onClick={async () => {
                const res = await syncYnabBudget();
                if (!res.ok) void Swal.fire({ title: 'Sync error', text: res.error, icon: 'error' });
            }}>{ynabSyncing ? 'Reading…' : 'Read categories'}</button>
        </div>
    );

    const link = async () => {
        const category = ynabCategories.find(c => c.id === categoryId);
        if (!category) return;
        const res = await Swal.fire({
            title: `Link to “${category.name}”?`, icon: 'question', showCancelButton: true, confirmButtonText: 'Link',
            text: `${name} becomes that YNAB category: its name, its cash and its target when it has one are used, and the investments move with it. Nothing is written to YNAB. This cannot be undone.`,
        });
        if (res.isConfirmed && linkToolGoal(goalId, categoryId)) onLinked();
    };
    // The capex group first: only its categories are synced and written back in full.
    const groups = [...new Map(ynabCategories.map(c => [c.groupId, c.groupName]))]
        .sort(([a], [b]) => Number(b === ynabConfig.goalsGroupId) - Number(a === ynabConfig.goalsGroupId));

    return (
        <div className="wp-wide wp-link-row">
            <label>Not linked to YNAB: choose its category
                <select className="form-select" value={categoryId} onChange={e => setCategoryId(e.target.value)}>
                    <option value="">— YNAB category —</option>
                    {groups.map(([id, group]) => (
                        <optgroup key={id} label={id === ynabConfig.goalsGroupId ? `${group} (planned capex)` : group}>
                            {ynabCategories.filter(c => c.groupId === id).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </optgroup>
                    ))}
                </select>
            </label>
            <button type="button" className="btn btn-sm btn-secondary" disabled={!categoryId} onClick={() => void link()}>Link</button>
        </div>
    );
};

export default LinkToYnab;
