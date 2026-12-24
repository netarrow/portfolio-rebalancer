import React, { useState } from 'react';
import Swal from 'sweetalert2';
import type { WealthGoalMeta, WealthGoalPriority } from '../../types';
import { usePortfolio } from '../../context/PortfolioContext';
import { FUND_GOAL_ID, type WealthNeed } from '../../utils/wealthPyramid';
import { confirmGoalPaid } from '../YnabGoals/confirmGoalPaid';
import LinkToYnab from './LinkToYnab';
import { eur } from './shared';
import './WealthPlan.css';

interface Props {
    /** Absent = a new goal. */
    need?: WealthNeed;
    plannedFund?: number;
    onClose: () => void;
}

/**
 * One goal, wherever it comes from. The ones created here join the planned
 * capex, so the Forecast and Expense Planning use them too; one read from YNAB
 * keeps YNAB's name, and a target changed here is offered to its note there.
 */
const GoalEditor: React.FC<Props> = ({ need, plannedFund = 0, onClose }) => {
    const { updateWealthPlan, saveToolGoal, setCategoryGoalTarget, deleteYnabGoal, markGoalPaid, ynabGoals, wealthPlanSettings } = usePortfolio();
    const isFund = need?.id === FUND_GOAL_ID;
    const own = !need || need.source === 'tool';
    const [name, setName] = useState(need?.name ?? '');
    const [amount, setAmount] = useState(isFund ? String(wealthPlanSettings.emergencyTarget ?? '') : need ? String(need.amount) : '');
    const [date, setDate] = useState(need?.targetDate ?? '');
    const [priority, setPriority] = useState<WealthGoalPriority | ''>(need?.priority ?? '');
    const [flex, setFlex] = useState(need?.flexYears ? String(need.flexYears) : '');
    const [why, setWhy] = useState(need?.why ?? '');
    const value = Number(amount);
    const valid = isFund || (value > 0 && (!own || name.trim() !== ''));

    const save = (e: React.FormEvent) => {
        e.preventDefault();
        if (!valid) return;
        if (isFund) {
            updateWealthPlan(prev => ({ ...prev, emergencyTarget: amount === '' ? undefined : Math.max(0, value) }));
            onClose();
            return;
        }
        let id = need?.id;
        if (own) id = saveToolGoal({ id, name: name.trim(), amount: value, targetDate: date || undefined });
        else if (value !== need.amount || date !== (need.targetDate ?? '')) setCategoryGoalTarget(need.id, { amount: value, date: date || null });
        const meta: WealthGoalMeta = {
            ...(priority ? { priority } : {}), ...(Number(flex) > 0 ? { flexYears: Number(flex) } : {}), ...(why.trim() ? { why: why.trim() } : {}),
        };
        updateWealthPlan(prev => {
            const goalMeta = { ...prev.goalMeta };
            if (Object.keys(meta).length > 0) goalMeta[id!] = meta; else delete goalMeta[id!];
            return { ...prev, goalMeta };
        });
        onClose();
    };

    const goal = ynabGoals.find(g => g.id === need?.id);
    const pay = async () => {
        const paidAt = goal && await confirmGoalPaid(goal);
        if (paidAt) { markGoalPaid(goal.id, paidAt); onClose(); }
    };
    const remove = () => {
        const res = deleteYnabGoal(need!.id);
        if (!res.ok) { void Swal.fire({ title: 'Cannot delete', text: res.error, icon: 'error' }); return; }
        onClose();
    };

    return (
        <form className="wp-editor" onSubmit={save}>
            {own && <label>Goal<input className="form-input" value={name} onChange={e => setName(e.target.value)} autoFocus /></label>}
            {!own && !isFund && <p className="wp-muted"><b>{need!.name}</b> · read from YNAB. A new amount or date is used across the app, and offered to the YNAB note in Expense Planning → Capex.</p>}
            <label>Amount (€)<input className="form-input" type="number" min="0" step="any" value={amount} placeholder={isFund ? String(Math.round(plannedFund)) : undefined} onChange={e => setAmount(e.target.value)} /></label>
            {!isFund && (
                <>
                    <label>Date<input className="form-input" type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
                    <label>Priority
                        <select className="form-select" value={priority} onChange={e => setPriority(e.target.value as WealthGoalPriority | '')}>
                            <option value="">Not set</option><option value="essential">Essential</option><option value="enhancement">Enhancement</option>
                        </select>
                    </label>
                    <label>Date can slip (years)<input className="form-input" type="number" min="0" step="1" value={flex} onChange={e => setFlex(e.target.value)} /></label>
                    <label className="wp-wide">Why it matters<input className="form-input" value={why} onChange={e => setWhy(e.target.value)} /></label>
                </>
            )}
            {isFund && <p className="wp-muted wp-wide">{plannedFund > 0 ? `Expense Planning asks for ${eur(plannedFund)}; leave the amount empty to follow it.` : 'Expense Planning has no figure for it yet.'}</p>}
            {need && own && <LinkToYnab goalId={need.id} name={need.name} onLinked={onClose} />}
            <div className="wp-editor-actions">
                {goal && <button type="button" className="btn btn-sm btn-secondary" onClick={() => void pay()}>{goal.cycle ? 'Paid: start again…' : 'Mark as paid…'}</button>}
                {need?.source === 'tool' && <button type="button" className="btn btn-sm btn-secondary" onClick={remove}>Delete</button>}
                <button type="button" className="btn btn-sm btn-secondary" onClick={onClose}>Cancel</button>
                <button type="submit" className="btn btn-sm btn-primary" disabled={!valid}>Save</button>
            </div>
        </form>
    );
};

export default GoalEditor;
