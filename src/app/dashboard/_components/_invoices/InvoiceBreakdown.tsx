import { CheckCircle, MinusCircle } from 'lucide-react';
import { format } from 'date-fns';
import { calendarDateToLocal } from '@/lib/date-utils';
import { formatMoney, groupByHorse, InvoiceItem } from '@/lib/invoice';

export const PaidTag = () => <span className='text-[11px] font-bold uppercase text-primary bg-primary-extra-light border border-primary/20 rounded-full px-2 py-px'>Paid</span>;

const Expense = ({ name, amount, paid }: { name: string; amount: number; paid: boolean }) => (
    <li className='text-amber-600 font-bold text-sm flex items-center gap-1.5 flex-wrap'>
        <MinusCircle className='w-3.5 h-3.5 shrink-0' strokeWidth={2.25} />
        {name} - {formatMoney(amount)}
        {paid && <PaidTag />}
    </li>
);

/** Read-only view of an invoice, laid out the same way as the email. */
export const InvoiceBreakdown = ({ items }: { items: InvoiceItem[] }) => {
    const additionalCharges = items.filter((item) => item.kind === 'followUp');

    return (
        <div className='mx-1 @min-[290px]/check-completed:mx-3 mt-2 space-y-2 font-figtree'>
            {groupByHorse(items).map((horse) => (
                <div key={horse.id} className='p-1.5 rounded-xl border border-violet-200'>
                    <span className='ml-1 text-violet-400 font-bold text-[15px]'>
                        {horse.showName} ({horse.barnName})
                    </span>
                    <ul className='ml-2 mt-1 space-y-0.5'>
                        {horse.services.map((service) => (
                            <li key={service.name + service.paid} className='font-normal text-violet-950 text-sm flex items-start gap-1.5'>
                                <CheckCircle className='w-3.5 h-3.5 mt-1 shrink-0' strokeWidth={2.25} />
                                <span>
                                    <span className='font-bold'>{service.name}</span> - {service.days.map((day) => format(calendarDateToLocal(day), 'EEEE')).join(', ')} (
                                    {formatMoney(service.amount)}) {service.paid && <PaidTag />}
                                </span>
                            </li>
                        ))}
                        {horse.expenses.map((expense, i) => (
                            <Expense key={i} {...expense} />
                        ))}
                    </ul>
                    <p className='ml-2 text-sm px-3 py-0.5 bg-violet-50 w-fit rounded-full border border-violet-100 text-violet-900 font-bold mt-2 mb-1'>
                        Subtotal: {formatMoney(horse.subtotal)}
                    </p>
                </div>
            ))}
            {additionalCharges.length > 0 && (
                <div className='p-1.5 rounded-xl border border-amber-200'>
                    <span className='ml-1 text-amber-600 font-bold text-[15px]'>Additional Charges</span>
                    <ul className='ml-2 mt-1 space-y-0.5'>
                        {additionalCharges.map((charge) => (
                            <Expense key={charge.id} name={charge.name} amount={charge.amount} paid={!!charge.paidAt} />
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
};

export const CheckRow = ({ checked, disabled = false, onChange, children }: { checked: boolean; disabled?: boolean; onChange: () => void; children: React.ReactNode }) => (
    <label className={'flex items-start gap-2 text-sm font-medium font-figtree ' + (disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer')}>
        <input type='checkbox' checked={checked} disabled={disabled} onChange={onChange} className='mt-0.5 w-4 h-4 shrink-0 accent-primary cursor-[inherit]' />
        <span className={checked ? 'text-primary' : 'text-gray-600'}>{children}</span>
    </label>
);
