import Swal from 'sweetalert2';
import type { YnabGoal } from '../../types';
import { nextCycle } from '../../utils/sinkingFunds';
import { formatCurrency, formatTargetDate } from './goalRows';

/** The same question wherever a goal is paid; the day it was paid, or null. */
export const confirmGoalPaid = async (goal: YnabGoal, currencyIso = 'EUR'): Promise<string | null> => {
    const today = new Date().toLocaleDateString('sv-SE');
    const next = nextCycle(goal, today);
    const common = 'What is invested for it is free again. Register the sales and update the brokers\' cash as usual: this records neither. It can be undone from Expense Planning → Capex.';
    const res = await Swal.fire({
        title: `“${goal.name}” has been paid?`,
        text: next
            ? `It comes back every ${goal.cycle!.years} years, so it is emptied and starts again: paid today, the next target is ${formatCurrency(next.targetAmount, currencyIso)} by ${formatTargetDate(next.targetDate)}. ${common}`
            : `It leaves the plan, the Forecast and the to-dos. ${common}`,
        input: 'date', inputLabel: 'Paid on', inputValue: today, inputAttributes: { max: today },
        inputValidator: v => !v || v > today ? 'Choose the day it was paid' : null,
        icon: 'question', showCancelButton: true, confirmButtonText: next ? 'Paid: start again' : 'Mark as paid',
    });
    return res.isConfirmed ? String(res.value).slice(0, 10) : null;
};
