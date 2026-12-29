import { PlusCircle } from 'lucide-react';
import { formatMoney } from '@/lib/invoice';

/** Late charges belong to the client, so they are listed under the client's name instead of a horse. */
export const FollowUpCharges = ({ assignments }: { assignments: any[] }) => {
    const charges = assignments.flatMap((a) => (a.canceledAt ? [] : (a.customCharges ?? []))).filter((c: any) => c.isFollowUp);
    if (charges.length === 0) return null;

    return (
        <div className='bg-amber-50/50 border border-amber-100 rounded-xl px-3 py-1.5 font-figtree'>
            <p className='text-[11px] font-bold uppercase text-amber-600'>Additional charges</p>
            {charges.map((charge: any) => (
                <div key={charge.id} className='flex items-center justify-between text-[13px] font-bold text-amber-900'>
                    <span className='flex items-center gap-1.5 min-w-0'>
                        <PlusCircle size={14} className='text-amber-500 shrink-0' />
                        <span className='truncate'>{charge.name}</span>
                    </span>
                    <span>{formatMoney(charge.amount)}</span>
                </div>
            ))}
        </div>
    );
};

export const AddedByBraiderTag = () => (
    <span className='w-fit text-[11px] font-bold uppercase tracking-wide text-primary bg-primary-extra-light border border-primary/20 rounded-full px-2 py-px'>
        Added by braider
    </span>
);
