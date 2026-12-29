'use client';

import { useState } from 'react';
import { format } from 'date-fns';
import { Check, ChevronUp, RefreshCcw, Send } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { markClientPaid } from '@/app/actions/jobs';
import { failToast } from '@/app/context';
import { ClientBalance, countHorses, formatMoney, getClientBalances, getInvoiceItems, getTotals, isBillable, isWithinAdjustWindow } from '@/lib/invoice';
import { cn } from '@/lib/utils';

export const InvoiceCard = ({
    job,
    isHistory = false,
    onView,
    onAdjust,
    onRefresh,
}: {
    job: any;
    isHistory?: boolean;
    onView: () => void;
    /** Opens Adjust & Resend, or Follow Up once the 14 days are over. */
    onAdjust: (clientId: string | null) => void;
    onRefresh: () => Promise<void>;
}) => {
    const [expanded, setExpanded] = useState(!isHistory);
    const [loadingClient, setLoadingClient] = useState<string | null>(null);

    const items = getInvoiceItems(job.assignments);
    const totals = getTotals(items);
    const horseCount = countHorses(job.assignments.filter(isBillable));
    const clients = getClientBalances(job.assignments).sort((a, b) => a.name.localeCompare(b.name));

    const setPaid = async (client: ClientBalance, paid: boolean) => {
        setLoadingClient(client.clientId ?? 'barn');
        const res = await markClientPaid(job.id, client.clientId, paid);
        if (res.success) await onRefresh();
        else failToast('Error updating payment status');
        setLoadingClient(null);
    };

    return (
        <div className={cn('bg-white rounded-[14px] border border-gray-100 shadow-sm overflow-hidden transition-all', isHistory ? 'opacity-70 hover:opacity-100' : '')}>
            <div className='p-4 flex items-center justify-between cursor-pointer hover:bg-gray-50 bg-gray-50/50' onClick={() => setExpanded(!expanded)}>
                <div className='flex gap-4 flex-wrap items-center'>
                    <div
                        className={cn(
                            'min-w-24 px-2 h-12 rounded-[14px] font-bold font-figtree flex items-center justify-center shrink-0',
                            isHistory ? 'bg-gray-100 text-gray-400' : 'bg-primary-extra-light border border-[#dae3de] text-primary-light',
                        )}
                    >
                        {formatMoney(totals.total)}
                    </div>
                    <div>
                        <h3 className='font-bold text-gray-900'>{job.show.name}</h3>
                        <p className='text-xs text-gray-500'>
                            {format(new Date(job.invoiceSentAt), 'MMM d, yyyy')} • {horseCount} Horse{horseCount === 1 ? '' : 's'}
                        </p>
                        {totals.paid > 0 && totals.due > 0 && (
                            <p className='text-xs font-bold text-amber-700'>
                                {formatMoney(totals.paid)} paid, {formatMoney(totals.due)} due
                            </p>
                        )}
                    </div>
                </div>
                <motion.div
                    className='text-gray-400 mr-2 bg-gray-100 p-1 rounded-full'
                    initial={{ rotate: 0 }}
                    animate={{ rotate: expanded ? 180 : 0 }}
                    transition={{ type: 'spring', stiffness: 150 }}
                >
                    <ChevronUp />
                </motion.div>
            </div>

            <AnimatePresence>
                {expanded && (
                    <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ ease: 'easeOut', duration: 0.3 }}
                        className='border-t border-gray-100'
                    >
                        <div className='p-4 space-y-3'>
                            <p className='text-xs font-bold text-gray-400 uppercase tracking-wider mb-2'>Mark Off Client Payments</p>

                            {clients.map((client) => {
                                const loading = loadingClient === (client.clientId ?? 'barn');
                                const partlyPaid = client.paid > 0 && client.due > 0;

                                return (
                                    <div key={client.clientId ?? 'barn'} className='flex items-center justify-between p-3 rounded-lg border border-gray-100 gap-2 flex-wrap'>
                                        <div className='flex items-center gap-3 min-w-0'>
                                            <button
                                                type='button'
                                                role='checkbox'
                                                aria-checked={client.isPaid}
                                                aria-label={`${client.name} has paid`}
                                                disabled={loadingClient !== null}
                                                onClick={() => setPaid(client, !client.isPaid)}
                                                className={cn(
                                                    'min-w-5 h-5 rounded border flex items-center justify-center transition-all disabled:opacity-50 cursor-pointer hover:border-primary disabled:cursor-not-allowed text-white',
                                                    client.isPaid && !loading ? 'bg-primary border-primary' : 'bg-white border-gray-300',
                                                )}
                                            >
                                                {loading ? <RefreshCcw className='w-3 h-3 animate-spin text-primary' /> : <Check size={14} strokeWidth={3} />}
                                            </button>
                                            <p className='font-semibold text-sm text-gray-900 truncate'>{client.name}</p>
                                            {client.due > 0 && client.clientId && (
                                                <button
                                                    type='button'
                                                    aria-label={`Send ${client.name} an email`}
                                                    onClick={() => onAdjust(client.clientId)}
                                                    className='min-w-5 h-5 cursor-pointer hover:text-primary text-gray-400 transition-all'
                                                >
                                                    <Send className='w-full h-full' />
                                                </button>
                                            )}
                                        </div>
                                        <div className='text-right'>
                                            <p className='font-bold text-gray-700'>{formatMoney(client.total)}</p>
                                            {partlyPaid && (
                                                <>
                                                    <p className='text-xs font-bold text-amber-700'>
                                                        {formatMoney(client.paid)} paid, {formatMoney(client.due)} due
                                                    </p>
                                                    <button
                                                        type='button'
                                                        disabled={loadingClient !== null}
                                                        onClick={() => setPaid(client, false)}
                                                        className='text-xs text-gray-500 underline cursor-pointer hover:text-gray-700 disabled:opacity-50'
                                                    >
                                                        Undo last payment
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}

                            <div className='grid @min-[400px]/invoices:grid-cols-2 gap-3'>
                                <button
                                    type='button'
                                    onClick={onView}
                                    className='font-figtree px-4 py-1.5 rounded-[10px] text-primary primary-border-hover bg-background flex justify-center font-semibold cursor-pointer w-full'
                                >
                                    View Invoice
                                </button>
                                {clients.length > 0 && (
                                    <button
                                        type='button'
                                        onClick={() => onAdjust(null)}
                                        className='font-figtree px-4 py-1.5 rounded-[10px] text-background primary-border-hover bg-primary-light flex justify-center font-semibold cursor-pointer w-full'
                                    >
                                        {isWithinAdjustWindow(job) ? 'Adjust & Resend' : 'Follow Up'}
                                    </button>
                                )}
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};
