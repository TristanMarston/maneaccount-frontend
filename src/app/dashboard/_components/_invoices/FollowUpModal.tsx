'use client';

import { useState } from 'react';
import { DollarSign, Loader2, Trash2, X } from 'lucide-react';
import { sendFollowUp } from '@/app/actions/jobs';
import { failToast, successToast } from '@/app/context';
import { formatMoney, getClientBalances, getTotals } from '@/lib/invoice';
import { cn } from '@/lib/utils';
import { CheckRow, InvoiceBreakdown } from './InvoiceBreakdown';

const parseAmount = (value: string) => {
    const [dollars, ...cents] = value.replace(/[^0-9.]/g, '').split('.');
    return cents.length > 0 ? `${dollars}.${cents.join('').slice(0, 2)}` : dollars;
};

/** Replaces Adjust & Resend 14 days after the first invoice: remind one client, add a late charge, or take one off. */
export const FollowUpModal = ({ job, initialClientId, onClose, refresh }: { job: any; initialClientId: string | null; onClose: () => void; refresh: () => void }) => {
    const balances = getClientBalances(job.assignments).sort((a, b) => b.due - a.due || a.name.localeCompare(b.name));
    const [clientId, setClientId] = useState<string | null | undefined>(initialClientId ?? (balances.length === 1 ? balances[0].clientId : undefined));
    const [chargeName, setChargeName] = useState('');
    const [chargeAmount, setChargeAmount] = useState('');
    const [removedIds, setRemovedIds] = useState<string[]>([]);
    const [emailClient, setEmailClient] = useState(true);
    const [copyBarn, setCopyBarn] = useState(false);
    const [sending, setSending] = useState(false);

    const client = balances.find((b) => b.clientId === clientId);
    const isBarnBilled = client?.clientId === null;
    const unpaid = client?.items.filter((item) => !item.paidAt && !removedIds.includes(item.id)) ?? [];
    const lateCharges = client?.items.filter((item) => item.kind === 'followUp' && !item.paidAt) ?? [];

    const amount = parseFloat(chargeAmount) || 0;
    const hasCharge = chargeName.trim().length > 0 && amount > 0;
    const isHalfFilled = !hasCharge && (chargeName.trim().length > 0 || chargeAmount.length > 0);
    const balance = getTotals(unpaid).due + (hasCharge ? amount : 0);

    const sendTo: ('client' | 'barn')[] = isBarnBilled ? ['barn'] : [...(emailClient && client?.email ? (['client'] as const) : []), ...(copyBarn ? (['barn'] as const) : [])];
    const needsCharge = !!client && client.due === 0 && !hasCharge;
    const canSend = !!client && sendTo.length > 0 && !needsCharge && !isHalfFilled && !sending;

    const pickClient = (id: string | null) => {
        setClientId(id);
        setRemovedIds([]);
    };

    const handleSend = async () => {
        if (!client) return;
        setSending(true);
        const res = await sendFollowUp({
            jobId: job.id,
            clientId: client.clientId,
            sendTo,
            charge: hasCharge ? { name: chargeName, amount } : null,
            removedChargeIds: removedIds,
        });
        setSending(false);

        if (!res.success) return failToast(res.error || 'Unable to send follow-up');
        if (res.failedEmails?.length) failToast(`Changes saved, but we couldn't email ${res.failedEmails.join(', ')}`);
        else successToast('Follow-up sent!');
        refresh();
        onClose();
    };

    return (
        <div className='font-figtree space-y-5'>
            <div>
                <div className='flex justify-between items-center gap-2'>
                    <h1 className='text-3xl @min-[520px]/check-completed:text-4xl leading-[1.05] font-lusitana font-bold text-gray-900'>Follow Up</h1>
                    <button type='button' aria-label='Close' onClick={onClose} className='p-2 text-gray-400 hover:text-gray-600 cursor-pointer'>
                        <X size={20} />
                    </button>
                </div>
                <p className='mt-1 text-[15px] text-gray-800'>Remind a client about {job.show.name}, or add a late charge to what they owe.</p>
            </div>

            <fieldset>
                <legend className='text-gray-500 font-bold tracking-wide uppercase text-[15px] mb-2'>Client</legend>
                <div className='grid @min-[415px]/check-completed:grid-cols-2 gap-2'>
                    {balances.map((option) => (
                        <button
                            type='button'
                            key={option.clientId ?? 'barn'}
                            aria-pressed={option.clientId === clientId}
                            onClick={() => pickClient(option.clientId)}
                            className={cn(
                                'px-4 py-2 rounded-xl border text-left transition-all cursor-pointer shadow-sm',
                                option.clientId === clientId ? 'border-primary bg-primary-extra-light text-primary' : 'border-gray-200 text-gray-700 hover:border-primary-light',
                            )}
                        >
                            <span className='block font-bold truncate'>{option.clientId === null ? `${job.barn.name} (barn)` : option.name}</span>
                            <span className='block text-sm'>{option.due > 0 ? `${formatMoney(option.due)} due` : 'Paid'}</span>
                        </button>
                    ))}
                </div>
            </fieldset>

            {client && (
                <>
                    {unpaid.length > 0 && (
                        <section>
                            <h2 className='text-gray-500 font-bold tracking-wide uppercase text-[15px]'>Still Unpaid</h2>
                            <InvoiceBreakdown items={unpaid} />
                        </section>
                    )}

                    {lateCharges.length > 0 && (
                        <section className='space-y-1'>
                            <h2 className='text-gray-500 font-bold tracking-wide uppercase text-[15px]'>Remove a Late Charge</h2>
                            {lateCharges.map((charge) => {
                                const removed = removedIds.includes(charge.id);
                                return (
                                    <div key={charge.id} className='flex items-center justify-between gap-2 text-sm font-bold text-amber-700'>
                                        <span className={cn(removed && 'line-through opacity-50')}>
                                            {charge.name} - {formatMoney(charge.amount)}
                                        </span>
                                        <button
                                            type='button'
                                            onClick={() => setRemovedIds((prev) => (removed ? prev.filter((id) => id !== charge.id) : [...prev, charge.id]))}
                                            className={cn('flex items-center gap-1 px-2 py-1 cursor-pointer', removed ? 'text-primary' : 'text-red-500')}
                                        >
                                            {removed ? (
                                                'Undo'
                                            ) : (
                                                <>
                                                    <Trash2 size={14} /> Remove
                                                </>
                                            )}
                                        </button>
                                    </div>
                                );
                            })}
                        </section>
                    )}

                    <section>
                        <h2 className='text-gray-500 font-bold tracking-wide uppercase text-[15px] mb-2'>Add a Charge {client.due > 0 && '(optional)'}</h2>
                        <div className='grid @min-[415px]/check-completed:grid-cols-[1fr_140px] gap-2'>
                            <input
                                aria-label='Charge name'
                                value={chargeName}
                                onChange={(e) => setChargeName(e.target.value)}
                                placeholder='e.g. Late fee'
                                className='w-full outline-none shadow-sm border border-gray-200 px-4 py-2 rounded-xl focus:border-primary transition-colors'
                            />
                            <div className='relative'>
                                <DollarSign className='absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400' />
                                <input
                                    aria-label='Charge amount'
                                    inputMode='decimal'
                                    value={chargeAmount}
                                    onChange={(e) => setChargeAmount(parseAmount(e.target.value))}
                                    placeholder='00.00'
                                    className='w-full outline-none shadow-sm border border-gray-200 pl-8 pr-4 py-2 rounded-xl focus:border-primary transition-colors'
                                />
                            </div>
                        </div>
                        {isHalfFilled && <p className='text-sm text-gray-500 mt-1'>Enter both a name and an amount, or leave both empty.</p>}
                        {needsCharge && !isHalfFilled && removedIds.length === 0 && (
                            <p className='text-sm text-gray-500 mt-1'>{client.name} has already paid, so add a charge to send a follow-up.</p>
                        )}
                    </section>

                    <section className='space-y-2'>
                        <h2 className='text-gray-500 font-bold tracking-wide uppercase text-[15px]'>Who gets an email?</h2>
                        {isBarnBilled ? (
                            <p className='text-sm text-gray-700'>{job.barn.name}, since these horses have no client.</p>
                        ) : (
                            <>
                                <CheckRow checked={emailClient && !!client.email} disabled={!client.email} onChange={() => setEmailClient((prev) => !prev)}>
                                    {client.name} {!client.email && '(no email address)'}
                                </CheckRow>
                                <CheckRow checked={copyBarn} onChange={() => setCopyBarn((prev) => !prev)}>
                                    Send a copy to {job.barn.name}
                                </CheckRow>
                            </>
                        )}
                    </section>

                    <div className='flex justify-between items-center font-bold text-primary bg-primary-extra-light rounded-xl px-4 py-2'>
                        <span>{removedIds.length > 0 || hasCharge ? 'New balance' : 'Balance'}</span>
                        <span className='text-2xl font-lusitana'>{formatMoney(balance)}</span>
                    </div>
                </>
            )}

            <div className='grid @min-[415px]/check-completed:grid-cols-2 gap-3'>
                <button type='button' onClick={onClose} className='cursor-pointer font-bold text-lg rounded-[10px] py-2 px-6 bg-background text-primary primary-border-hover'>
                    Cancel
                </button>
                <button
                    type='button'
                    onClick={handleSend}
                    disabled={!canSend}
                    className='disabled:opacity-50 disabled:pointer-events-none cursor-pointer font-bold flex gap-2 justify-center items-center text-lg rounded-[10px] py-2 px-6 bg-primary-light text-background primary-border-hover'
                >
                    {sending && <Loader2 className='w-5 h-5 animate-spin' />}
                    {removedIds.length > 0 ? 'Remove & Send' : hasCharge ? 'Add Charge & Send' : 'Send Reminder'}
                </button>
            </div>
        </div>
    );
};
