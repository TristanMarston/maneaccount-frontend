'use client';

import { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { ArchiveRestore, BadgeDollarSign, CheckCircle, Loader2, MinusCircle, Plus, Trash2 } from 'lucide-react';
import { getUserById, resendInvoice } from '@/app/actions/jobs';
import { changeThanksMessage } from '@/app/actions/settings';
import { failToast, generateId, successToast } from '@/app/context';
import { calendarDateToLocal, toCalendarDateUTC } from '@/lib/date-utils';
import { formatMoney, getClientBalances, getInvoiceItems, getTotals, InvoiceItem } from '@/lib/invoice';
import { cn } from '@/lib/utils';
import Modal from '../../Modal';
import { Tab } from '../_braider/BraiderDashboard';
import { CheckRow, InvoiceBreakdown, PaidTag } from './InvoiceBreakdown';
import { NewServiceForm, StagedService } from './NewServiceForm';

const MAX_WORDS = 150;
const countWords = (text: string) => text.split(' ').filter((s) => s.trim().length > 0).length;
const itemKey = (item: InvoiceItem) => (item.kind === 'service' ? `${item.assignmentId}/${item.id}` : item.id);

export const AdjustResendModal = ({
    job,
    handleOpenAddChargeModal,
    userId,
    setSettingsOpen,
    onClose,
    setConfirmCloseModal,
    refresh,
    resendToClientId,
}: {
    job: any;
    handleOpenAddChargeModal: (horseId: string, adjustFn: (horseId: string, name: string, amount: number) => void) => void;
    userId: string;
    setSettingsOpen: (page: Tab) => void;
    onClose: () => void;
    setConfirmCloseModal: React.Dispatch<React.SetStateAction<{ open: boolean; callback?: () => void }>>;
    refresh: () => void;
    resendToClientId: string | null;
}) => {
    const [editView, setEditView] = useState(true);
    const [added, setAdded] = useState<(InvoiceItem & { clientName: string })[]>([]);
    const [removedKeys, setRemovedKeys] = useState<string[]>([]);
    const [recipientChoices, setRecipientChoices] = useState<Record<string, boolean>>({});
    const [newService, setNewService] = useState<{ open: boolean; horseId: string | null }>({ open: false, horseId: null });
    const [thanksMessage, setThanksMessage] = useState<string>(job.thanksMessage || '');
    const [defaultThanksMessage, setDefaultThanksMessage] = useState('');
    const [hasPayoutInfo, setHasPayoutInfo] = useState<boolean | null>(null);
    const [sending, setSending] = useState(false);

    useEffect(() => {
        getUserById(userId).then((user) => {
            setHasPayoutInfo(!!user && (!!(user.venmo && user.venmoEnabled) || user.zelle !== 'disabled'));
            setDefaultThanksMessage(user?.thanksMessage || '');
        });
    }, [userId]);

    const before = useMemo(() => getClientBalances(job.assignments), [job]);
    const original = useMemo(() => getInvoiceItems(job.assignments), [job]);
    const current = [...original.filter((item) => !removedKeys.includes(itemKey(item))), ...added];
    const totals = getTotals(current);
    const hasChanges = added.length > 0 || removedKeys.length > 0;

    // Only people whose charges changed are emailed by default, plus the barn if it got the original.
    const changedClientIds = new Set([...added, ...original.filter((item) => removedKeys.includes(itemKey(item)))].map((item) => item.clientId));
    const clientIds = [...new Set([...before.map((b) => b.clientId), ...added.map((item) => item.clientId)])].filter((id) => id !== null);
    const clients = clientIds
        .map((id) => {
            const previous = before.find((b) => b.clientId === id);
            const { due, paid } = getTotals(current.filter((item) => item.clientId === id));
            const canEmail = due > 0 || (previous?.due ?? 0) > 0;
            return {
                id,
                name: previous?.name ?? added.find((item) => item.clientId === id)!.clientName,
                canEmail,
                gets: !canEmail ? 'already paid' : due === 0 ? 'nothing left to pay' : paid > 0 ? `only the new charges, ${formatMoney(due)}` : `full invoice, ${formatMoney(due)}`,
                selected: canEmail && (recipientChoices[id] ?? (changedClientIds.has(id) || id === resendToClientId)),
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    const barnGotOriginal = !job.sentTo?.length || job.sentTo.includes('barn');
    const barnSelected = recipientChoices.barn ?? (hasChanges && (barnGotOriginal || changedClientIds.has(null)));
    const recipients = [...(barnSelected ? ['barn'] : []), ...clients.filter((c) => c.selected).map((c) => c.id)];

    const horses = [...new Map([...original, ...added].map((item) => [item.horse.id, item.horse])).values()].sort((a, b) => a.showName.localeCompare(b.showName));

    const addServices = (services: StagedService[]) =>
        setAdded((prev) => [
            ...prev,
            ...services.map(({ horse, service, date }) => ({
                kind: 'service' as const,
                id: service.id,
                name: service.name,
                amount: service.priceUSD,
                paidAt: null,
                assignmentId: `new-${generateId(12)}`,
                date: toCalendarDateUTC(date),
                horse: { id: horse.id, showName: horse.showName, barnName: horse.barnName },
                clientId: horse.clientId ?? null,
                clientName: horse.client?.name ?? 'No client',
            })),
        ]);

    const addCharge = (horseId: string, name: string, amount: number) => {
        const sibling = [...original, ...added].find((item) => item.horse.id === horseId);
        if (!sibling || !name.trim() || !(amount > 0)) return failToast('Enter a name and an amount above $0');
        setAdded((prev) => [
            ...prev,
            {
                ...sibling,
                kind: 'expense',
                id: `new-${generateId(12)}`,
                name: name.trim(),
                amount,
                paidAt: null,
                clientName: before.find((b) => b.clientId === sibling.clientId)?.name ?? '',
            },
        ]);
    };

    const handleResend = async () => {
        setSending(true);
        const removed = original.filter((item) => removedKeys.includes(itemKey(item)));
        const res = await resendInvoice({
            jobId: job.id,
            sendInvoiceTo: recipients,
            thanksMessage,
            newServices: added.filter((i) => i.kind === 'service').map((i) => ({ horseId: i.horse.id, serviceIds: [i.id], date: noon(i.date) })),
            newCharges: added.filter((i) => i.kind !== 'service').map((i) => ({ horseId: i.horse.id, name: i.name, amount: i.amount })),
            removedCharges: removed.filter((i) => i.kind !== 'service').map((i) => ({ id: i.id })),
            removedServices: removed.filter((i) => i.kind === 'service').map((i) => ({ assignmentId: i.assignmentId, serviceId: i.id })),
        });
        setSending(false);

        if (!res.success) return failToast(res.error || 'Unable to resend invoice');
        if (res.failedEmails?.length) failToast(`Changes saved, but we couldn't email ${res.failedEmails.join(', ')}`);
        else successToast('Invoice sent!');
        refresh();
        onClose();
    };

    const saveDefaultThanksMessage = async () => {
        const result = await changeThanksMessage(thanksMessage);
        if (!result.success) return failToast('Failed to save thank-you message.');
        setDefaultThanksMessage(thanksMessage);
        successToast('Default thank-you message saved!');
    };

    if (hasPayoutInfo === null) {
        return (
            <div className='w-full h-48 flex items-center justify-center'>
                <span className='loader-primary'></span>
            </div>
        );
    }

    if (!hasPayoutInfo) {
        return (
            <div className='w-full px-5 py-24 flex flex-col items-center justify-center gap-4'>
                <div className='bg-primary-extra-light rounded-full p-3'>
                    <BadgeDollarSign className='text-primary w-14 h-14' />
                </div>
                <h4 className='text-gray-700 text-lg text-center font-figtree'>
                    You have no payout information added, so clients will have no way of paying you. Go to{' '}
                    <button onClick={() => setSettingsOpen('invoicing')} className='text-primary hover:text-primary-light transition-all font-semibold cursor-pointer'>
                        Settings
                    </button>{' '}
                    to fix this.
                </h4>
            </div>
        );
    }

    const renderItem = (item: InvoiceItem) => {
        const key = itemKey(item);
        const isNew = added.some((a) => itemKey(a) === key);
        const removed = removedKeys.includes(key);
        const isService = item.kind === 'service';
        const ItemIcon = isService ? CheckCircle : MinusCircle;

        return (
            <li key={key} className={cn('text-sm flex items-center gap-1.5 flex-wrap', isService ? 'text-violet-950 font-normal' : 'text-amber-600 font-bold')}>
                <ItemIcon className='w-3.5 h-3.5 shrink-0' strokeWidth={2.25} />
                <span className={cn(removed && 'line-through opacity-40')}>
                    {isService ? (
                        <>
                            <span className='font-bold'>{item.name}</span> - {format(calendarDateToLocal(item.date), 'EEE, MMM d')} ({formatMoney(item.amount)})
                        </>
                    ) : (
                        `${item.name} - ${formatMoney(item.amount)}`
                    )}
                </span>
                {isNew && <span className='text-[11px] font-bold uppercase text-violet-700 bg-violet-100 rounded-full px-2 py-px'>New</span>}
                {item.paidAt ? (
                    <PaidTag />
                ) : removed ? (
                    <button
                        type='button'
                        aria-label={`Restore ${item.name}`}
                        onClick={() => setRemovedKeys((prev) => prev.filter((k) => k !== key))}
                        className='p-1 cursor-pointer text-primary'
                    >
                        <ArchiveRestore className='w-3.5 h-3.5' strokeWidth={2.25} />
                    </button>
                ) : (
                    <button
                        type='button'
                        aria-label={`Remove ${item.name}`}
                        onClick={() => (isNew ? setAdded((prev) => prev.filter((a) => itemKey(a) !== key)) : setRemovedKeys((prev) => [...prev, key]))}
                        className='p-1 cursor-pointer text-red-500'
                    >
                        <Trash2 className='w-3.5 h-3.5' strokeWidth={2.25} />
                    </button>
                )}
            </li>
        );
    };

    return (
        <div className='font-figtree'>
            <h1 className='text-3xl @min-[520px]/check-completed:text-4xl leading-[1.05] font-lusitana font-bold text-gray-900'>Adjust & Resend Invoice</h1>
            <p className='mt-2 text-[15px] text-gray-800'>
                Add anything you forgot, or take something off. Items marked Paid can&apos;t be removed, and clients who already paid are only billed for what&apos;s new.
            </p>

            <div className='mt-4 flex items-center justify-between gap-3 flex-wrap'>
                <div className='flex items-center gap-3 flex-wrap'>
                    <div className='font-lusitana font-bold text-3xl py-2 px-4 text-primary bg-primary-light/30 border border-primary shadow-sm rounded-[14px]'>
                        {formatMoney(totals.total)}
                    </div>
                    <p className='text-sm font-semibold text-gray-600'>
                        {totals.paid > 0 && <span className='block'>{formatMoney(totals.paid)} paid</span>}
                        <span className='block text-amber-700'>{formatMoney(totals.due)} due</span>
                    </p>
                </div>
                <button
                    type='button'
                    onClick={() => setEditView((prev) => !prev)}
                    className='text-sm font-bold text-primary px-4 py-1 rounded-lg primary-border-hover cursor-pointer'
                >
                    {editView ? 'Preview' : 'Back to Editing'}
                </button>
            </div>

            {editView ? (
                <div className='mt-3 space-y-2'>
                    {horses.map((horse) => {
                        const items = [...original, ...added].filter((item) => item.horse.id === horse.id);
                        const kept = current.filter((item) => item.horse.id === horse.id);
                        const owner = before.find((b) => b.clientId === items[0].clientId)?.name ?? added.find((a) => a.horse.id === horse.id)?.clientName;
                        return (
                            <div key={horse.id} className='p-2.5 rounded-xl border border-violet-200'>
                                <div className='flex items-center justify-between gap-2 flex-wrap'>
                                    <span className='text-violet-500 font-bold text-[15px]'>
                                        {horse.showName} ({horse.barnName})
                                    </span>
                                    <span className='text-xs font-semibold text-gray-500'>{owner}</span>
                                </div>
                                <ul className='mt-1 space-y-0.5'>{items.map(renderItem)}</ul>
                                <div className='flex items-center gap-2 flex-wrap mt-2'>
                                    <button
                                        type='button'
                                        onClick={() => setNewService({ open: true, horseId: horse.id })}
                                        className='text-violet-700 cursor-pointer hover:bg-violet-100 transition-all text-sm font-bold px-3 py-0.5 border border-violet-200 bg-violet-50 rounded-full'
                                    >
                                        + New Service
                                    </button>
                                    <button
                                        type='button'
                                        onClick={() => handleOpenAddChargeModal(horse.id, addCharge)}
                                        className='text-amber-700 cursor-pointer hover:bg-amber-100 transition-all text-sm font-bold px-3 py-0.5 border border-amber-200 bg-amber-50 rounded-full'
                                    >
                                        + Custom Expense
                                    </button>
                                    <span className='ml-auto text-sm font-bold text-violet-900'>{formatMoney(getTotals(kept).total)}</span>
                                </div>
                            </div>
                        );
                    })}
                    <button
                        type='button'
                        onClick={() => setNewService({ open: true, horseId: null })}
                        className='w-full py-2.5 rounded-xl border border-dashed border-primary text-primary font-bold flex items-center justify-center gap-2 hover:bg-primary-extra-light transition-all cursor-pointer'
                    >
                        <Plus size={18} /> New Service
                    </button>
                </div>
            ) : (
                <InvoiceBreakdown items={current} />
            )}

            <fieldset className='mt-5 space-y-2'>
                <legend className='text-gray-500 font-bold tracking-wide uppercase text-[15px] mb-2'>Who gets an email?</legend>
                <CheckRow checked={barnSelected} onChange={() => setRecipientChoices((prev) => ({ ...prev, barn: !barnSelected }))}>
                    {job.barn.name} <span className='text-gray-500'>(barn, full invoice)</span>
                </CheckRow>
                {clients.map((client) => (
                    <CheckRow
                        key={client.id}
                        checked={client.selected}
                        disabled={!client.canEmail}
                        onChange={() => setRecipientChoices((prev) => ({ ...prev, [client.id]: !client.selected }))}
                    >
                        {client.name} <span className='text-gray-500'>({client.gets})</span>
                    </CheckRow>
                ))}
            </fieldset>

            <div className='mt-5'>
                <label htmlFor='adjust-thanks-message' className='text-gray-500 font-bold tracking-wide uppercase text-[15px]'>
                    Thank-you Message (optional)
                </label>
                <textarea
                    id='adjust-thanks-message'
                    value={thanksMessage}
                    onChange={(e) => countWords(e.target.value) <= MAX_WORDS && setThanksMessage(e.target.value)}
                    className='w-full mt-2 font-medium text-primary-dark bg-primary/15 focus:bg-primary/5 outline-none shadow-sm border h-[90px] min-h-[42px] max-h-[90px] border-gray-200 px-4 py-2 rounded-xl focus:border-primary transition-colors'
                    placeholder={`e.g. "Thanks for doing business with me!"`}
                />
                <div className='flex justify-between items-center gap-2 flex-wrap'>
                    <p className='text-xs text-primary'>
                        {countWords(thanksMessage)} / {MAX_WORDS} words
                    </p>
                    {thanksMessage.trim() && thanksMessage.trim() !== defaultThanksMessage.trim() && (
                        <button
                            type='button'
                            onClick={saveDefaultThanksMessage}
                            className='text-sm uppercase font-semibold text-primary bg-primary/10 py-0.5 px-2 rounded-full hover:bg-primary/5 cursor-pointer'
                        >
                            Set as Default
                        </button>
                    )}
                </div>
            </div>

            <div className='grid @min-[415px]/check-completed:grid-cols-2 gap-3 mt-4'>
                <button
                    type='button'
                    onClick={() => (hasChanges ? setConfirmCloseModal({ open: true, callback: onClose }) : onClose())}
                    className='cursor-pointer font-bold text-lg rounded-[10px] py-2 px-6 bg-background text-primary primary-border-hover'
                >
                    Cancel
                </button>
                <button
                    type='button'
                    onClick={handleResend}
                    disabled={sending || recipients.length === 0}
                    className='disabled:opacity-50 disabled:pointer-events-none cursor-pointer font-bold flex gap-2 justify-center items-center text-lg rounded-[10px] py-2 px-6 bg-primary-light text-background primary-border-hover'
                >
                    {sending && <Loader2 className='w-5 h-5 animate-spin' />}
                    {hasChanges ? 'Save & Send' : 'Resend Invoice'}
                </button>
            </div>
            {recipients.length === 0 && <p className='text-sm text-gray-500 text-center mt-2'>Choose at least one person to email.</p>}

            <Modal
                isOpen={newService.open}
                setIsOpen={(open: boolean) => setNewService((prev) => ({ ...prev, open }))}
                className='max-w-xl p-6 rounded-3xl primary-border-bold bg-white'
            >
                <NewServiceForm job={job} items={current} initialHorseId={newService.horseId} onAdd={addServices} onClose={() => setNewService({ open: false, horseId: null })} />
            </Modal>
        </div>
    );
};

/** Calendar dates are sent as local noon so the server lands on the same day in any US time zone. */
const noon = (date: Date) => {
    const local = calendarDateToLocal(date);
    local.setHours(12);
    return local;
};
