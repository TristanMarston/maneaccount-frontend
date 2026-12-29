'use client';

import React, { useState, useEffect, useCallback, useRef, Fragment } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { RefreshCcw, TrendingUp, ChevronDown, ChevronUp, ListFilter, X, QrCode, User as UserIcon, Share2, Copy, Smartphone, DollarSign, Loader, Send } from 'lucide-react';
import QRCode from 'react-qr-code';
import { cn } from '@/lib/utils';
import { getJobs, getEarningsHistory, markJobCompleted, removeCustomCharge, getJobById, addCustomCharge, getUserById } from '@/app/actions/jobs';
import { useNotifications } from '@/app/NotificationContext';
import { useAutoRefresh } from '@/hooks/useAutoRefresh';
import { format } from 'date-fns-tz';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import Modal from '../../Modal';
import { motion, AnimatePresence } from 'motion/react';
import toast from 'react-hot-toast';
import { changeThanksMessage, getUserSettings } from '@/app/actions/settings';
import { formatPhoneNumber } from '../_settings/Settings';
import { failToast, successToast } from '@/app/context';
import { Tab } from '../_braider/BraiderDashboard';
import { calendarDateToLocal } from '@/lib/date-utils';
import { countHorses, formatMoney, getInvoiceItems, getTotals, isBillable, isWithinAdjustWindow } from '@/lib/invoice';
import { InvoiceHistoryModal, CheckMarkedCompletedModal } from './InvoiceModals';
import { AdjustResendModal } from './AdjustResendModal';
import { FollowUpModal } from './FollowUpModal';
import { InvoiceCard } from './InvoiceCard';

const Invoices = ({ role, userId, setView, setSettingsOpen }: { role: string; userId: string; setView: (view: string) => void; setSettingsOpen: (page: Tab) => void }) => {
    const [jobs, setJobs] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    // Modals
    const [earningsModalOpen, setEarningsModalOpen] = useState(false);
    const [showQRModal, setShowQRModal] = useState(false);

    // Earnings Data
    const [earningsData, setEarningsData] = useState<any[]>([]);
    const [earningsPeriod, setEarningsPeriod] = useState<'day' | 'week' | 'month' | 'year'>('day');
    const [earningsLoading, setEarningsLoading] = useState(false);
    const [currentUser, setCurrentUser] = useState<any>(null);

    // Filter
    const [showHistory, setShowHistory] = useState(false);

    const [checkMarkedCompleted, setCheckMarkedCompleted] = useState<{ open: boolean; id: string; assignments: any[] }>({ open: false, id: '', assignments: [] });
    const [adjustResend, setAdjustResend] = useState<{ open: boolean; job: any | null }>({ open: false, job: null });
    const [followUp, setFollowUp] = useState<{ open: boolean; job: any | null; clientId: string | null }>({ open: false, job: null, clientId: null });
    const [exactTime, setExactTime] = useState(new Date());

    const [chargeModalOpen, setChargeModalOpen] = useState<{ open: boolean; adjustFn?: (id: string, name: string, amount: number) => void }>({ open: false });
    const [chargeName, setChargeName] = useState('');
    const [chargeAmount, setChargeAmount] = useState('');
    const [chargeLoading, setChargeLoading] = useState(false);
    const [selectedChargeAssignmentId, setSelectedChargeAssignmentId] = useState<string>('');
    const [refreshModalFunction, setRefreshModalFunction] = useState<(() => void) | null>(null);
    const [invoiceHistoryOpen, setInvoiceHistoryOpen] = useState<{ open: boolean; job: any | null }>({ open: false, job: null });
    const [confirmCloseModal, setConfirmCloseModal] = useState<{ open: boolean; callback?: () => void }>({ open: false });
    const [resendToClientId, setResendToClientId] = useState<string | null>(null);

    useEffect(() => {
        const interval = setInterval(() => {
            if (!checkMarkedCompleted.open && !adjustResend.open) return;
            setExactTime(new Date());
        }, 10000);

        return () => {
            clearInterval(interval);
        };
    }, [checkMarkedCompleted, adjustResend]);

    useEffect(() => {
        const fetchSettings = async () => {
            if (role === 'braider') {
                const settings = await getUserSettings();
                setCurrentUser(settings);
            }
        };

        fetchSettings();
    }, [role, showQRModal]);

    const refreshJobsFn = useCallback(
        async (load: boolean) => {
            if (load) setLoading(true);
            const data = await getJobs(userId, role);
            setJobs(data);
            setLoading(false);
        },
        [userId, role],
    );

    const refreshCheckMarkedCompletedModal = async (jobId: string) => {
        const job = await getJobById(jobId);
        if (job && job.success && job.job) {
            setCheckMarkedCompleted({ ...checkMarkedCompleted, assignments: job.job.assignments });
        }
    };

    const fetchEarnings = useCallback(async () => {
        setEarningsLoading(true);
        const data = await getEarningsHistory(earningsPeriod);
        setEarningsData(data);
        setEarningsLoading(false);
    }, [earningsPeriod]);

    useAutoRefresh(() => refreshJobsFn(false));

    const handleMarkJobCompleted = async (jobID: string, thanksMessage: string, sendInvoiceTo: 'client' | 'barn' | 'both') => {
        const res = await markJobCompleted(jobID, sendInvoiceTo, thanksMessage);
        if (res.success) {
            if (res.failedEmails?.length) failToast(`Invoice saved, but we couldn't email ${res.failedEmails.join(', ')}`);
            else successToast('Invoice sent!');
            setCheckMarkedCompleted((prev) => ({ ...prev, open: false }));
            refreshJobsFn(false);
        } else {
            failToast(res.error || 'Failed to mark job as completed.');
        }
    };

    const handleAddCharge = async () => {
        if (!selectedChargeAssignmentId || !chargeName || !chargeAmount) return;
        if (chargeModalOpen.adjustFn) {
            chargeModalOpen.adjustFn(selectedChargeAssignmentId, chargeName, parseFloat(chargeAmount));
            setChargeModalOpen({ open: false });
            setChargeName('');
            setChargeAmount('');
            return;
        }
        setChargeLoading(true);
        const res = await addCustomCharge(selectedChargeAssignmentId, chargeName, parseFloat(chargeAmount));
        if (res.success) {
            successToast('Charge added');
            setChargeModalOpen({ open: false });
            setChargeName('');
            setChargeAmount('');
            setChargeLoading(false);

            setSelectedChargeAssignmentId('');

            refreshCheckMarkedCompletedModal(checkMarkedCompleted.id);

            return true;
        } else {
            failToast(res.error || 'Failed to add charge');
            setChargeLoading(false);
            return false;
        }
    };

    const handleOpenAddChargeModal = (assignmentId: string, adjustFn?: (id: string, name: string, amount: number) => void) => {
        setChargeModalOpen({ open: true, adjustFn });
        setChargeName('');
        setChargeAmount('');
        setSelectedChargeAssignmentId(assignmentId);
    };

    useEffect(() => {
        if (earningsModalOpen) {
            fetchEarnings();
        }
    }, [earningsModalOpen, earningsPeriod, fetchEarnings]);

    if (role !== 'braider') {
        return (
            <div className='flex flex-col items-center justify-center h-full text-gray-400'>
                <p>This page is only available for braiders.</p>
            </div>
        );
    }

    const { paid: totalEarned, due: pendingAmount } = getTotals(jobs.filter((j) => j.invoiceSentAt).flatMap((j) => getInvoiceItems(j.assignments)));

    // An invoice is pending while anything on it is unpaid, including charges added after a client paid.
    const hasUnpaidItems = (job: any) => getInvoiceItems(job.assignments).some((item) => !item.paidAt);
    const jobsUnderReview = jobs.filter((j) => j.status === 'reviewing');
    const jobsWithPending = jobs.filter((j) => j.status === 'completed' && hasUnpaidItems(j));
    const fullyPaidJobs = jobs.filter((j) => j.status === 'completed' && j.assignments.length > 0 && !hasUnpaidItems(j));

    const handleAdjust = (job: any, clientId: string | null) => {
        if (isWithinAdjustWindow(job)) {
            setResendToClientId(clientId);
            setAdjustResend({ open: true, job });
        } else setFollowUp({ open: true, job, clientId });
    };

    return (
        <>
            <div className='w-full pt-8 pb-28 dashboard-sm:py-8 px-6 @cm/content:px-8 @min-[550px]/content:px-10 @min-[740px]/content:px-12 space-y-8 @container/invoices'>
                <div className='flex justify-between @min-[490px]/invoices:items-center flex-col @min-[490px]/invoices:flex-row mb-6 gap-4'>
                    <div>
                        <h1 className='text-4xl font-lusitana font-bold text-gray-900'>Invoices</h1>
                        <p className='text-gray-500 font-figtree mt-1'>Track your earnings and manage payments.</p>
                    </div>
                    <div className='flex flex-col gap-3 @min-[380px]/invoices:flex-row @min-[380px]/invoices:items-center @min-[380px]/invoices:gap-4 w-auto'>
                        <button
                            onClick={() => refreshJobsFn(true)}
                            className='font-figtree w-auto cursor-pointer font-bold flex gap-2 justify-center items-center text-primary primary-border-hover bg-background text-[17px] @min-[275px]/invoices:text-lg text-nowrap rounded-[14px] @min-[490px]/invoices:rounded-[20px] @min-[735px]/invoices:rounded-[10px] py-2 px-6 @min-[490px]/invoices:p-3 @min-[735px]/invoices:py-2 @min-[735px]/invoices:px-6'
                        >
                            <RefreshCcw className={cn('w-6 h-6', loading ? 'animate-spin' : '')} strokeWidth={2.5} />
                            <span className='block @min-[490px]/invoices:hidden @min-[735px]/invoices:block'>Refresh</span>
                        </button>
                        <button
                            onClick={() => setShowQRModal(true)}
                            className='font-figtree w-auto cursor-pointer font-bold flex gap-2 justify-center items-center text-[17px] @min-[275px]/invoices:text-lg @min-[650px]/invoices:text-[19px] @min-[735px]/invoices:text-lg text-nowrap rounded-[14px] @min-[490px]/invoices:rounded-[20px] @min-[650px]/invoices:rounded-[14px] @min-[735px]/invoices:rounded-[10px] py-2 px-6 @min-[490px]/invoices:p-3 @min-[650px]/invoices:py-2 @min-[650px]/invoices:px-6 bg-primary-light text-background primary-border-hover'
                        >
                            <QrCode className='w-6 h-6' strokeWidth={2.5} />
                            <span className='block @min-[490px]/invoices:hidden @min-[650px]/invoices:block'>Show QR Codes</span>
                        </button>
                    </div>
                </div>

                <div className='grid grid-cols-1 @min-[490px]/invoices:grid-cols-2 gap-4 mb-8 font-figtree'>
                    <div className='bg-emerald-50 primary-border rounded-[14px] p-6 flex flex-col gap-2'>
                        <span className='text-emerald-600 font-bold uppercase text-xs tracking-wider flex items-center gap-2'>
                            Total Earnings <TrendingUp size={16} />
                        </span>
                        <span
                            className='text-4xl font-lusitana font-bold text-primary truncate'
                            title={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(totalEarned)}
                        >
                            {loading ? (
                                <span>
                                    $<span className='text-4xl'>--.--</span>
                                </span>
                            ) : (
                                new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(totalEarned)
                            )}
                        </span>
                    </div>
                    <div className='bg-amber-50 amber-border p-6 rounded-[14px] flex flex-col gap-2'>
                        <span className='text-amber-600 font-bold uppercase text-xs tracking-wider flex items-center gap-2'>
                            Pending Payments <ListFilter size={16} />
                        </span>
                        <span
                            className='text-4xl font-lusitana font-bold text-amber-700 truncate'
                            title={new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(pendingAmount)}
                        >
                            {loading ? (
                                <span>
                                    $<span className='text-4xl'>--.--</span>
                                </span>
                            ) : (
                                new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(pendingAmount)
                            )}
                        </span>
                    </div>
                </div>

                <div className='space-y-8 font-figtree'>
                    <section>
                        <h2 className='text-lg font-bold font-figtree mb-4 flex items-center gap-2'>
                            Invoices to Review
                            {jobsUnderReview.length > 0 && (
                                <span className='bg-purple-600 text-white text-xs w-5.5 h-5.5 rounded-full aspect-square flex justify-center items-center text-center'>
                                    {jobsUnderReview.length}
                                </span>
                            )}
                        </h2>

                        {loading ? (
                            <div className='flex flex-col gap-3 animate-pulse'>
                                <div className='w-full h-32 bg-gray-100 rounded-2xl'></div>
                                <div className='w-full h-32 bg-gray-100 rounded-2xl'></div>
                            </div>
                        ) : jobsUnderReview.length === 0 ? (
                            <div className='flex flex-col items-center justify-center text-center py-12 bg-gray-50/50 rounded-2xl px-4 border border-dashed border-gray-200'>
                                <span className='text-gray-500 text-lg font-semibold'>No invoices to review.</span>
                            </div>
                        ) : (
                            <div className='space-y-3'>
                                {jobsUnderReview
                                    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
                                    .map((job) => {
                                        const horseCount = countHorses(job.assignments.filter(isBillable));
                                        const totalRevenue = job.assignments.reduce((acc: number, a: any) => {
                                            const servicesTotal = a.services
                                                .filter((s: any) => !a.canceledServiceIds.includes(s.id) && (a.status === 'completed' || a.status === 'accepted') && !a.canceledAt)
                                                .reduce((acc: number, s: any) => acc + s.priceUSD, 0);
                                            const customTotal = a.customCharges.reduce((acc: number, c: any) => acc + c.amount, 0);
                                            return acc + servicesTotal + customTotal;
                                        }, 0);

                                        return (
                                            <div
                                                key={job.id}
                                                className={cn('bg-violet-50 min-w-0 rounded-[14px] border border-violet-100 shadow-sm overflow-hidden transition-all')}
                                            >
                                                <div
                                                    className='p-4 min-w-0 flex justify-between cursor-pointer flex-wrap flex-col items-start @min-[500px]/invoices:flex-row @min-[500px]/invoices:items-center gap-3 transition-all'
                                                    onClick={() => {
                                                        setCheckMarkedCompleted({
                                                            open: true,
                                                            id: job.id,
                                                            assignments: job.assignments,
                                                        });
                                                    }}
                                                >
                                                    <div className='flex items-center gap-4 min-w-0 max-w-full'>
                                                        <div className='w-24 h-12 rounded-[14px] font-bold font-figtree flex items-center justify-center shrink-0 bg-violet-200 border border-violet-200 text-violet-500'>
                                                            {new Intl.NumberFormat('en-US', {
                                                                style: 'currency',
                                                                currency: 'USD',
                                                            }).format(totalRevenue)}
                                                        </div>
                                                        <div className='min-w-0 truncate'>
                                                            <h3 className='font-bold text-gray-900 truncate min-w-0'>{job.show.name}</h3>
                                                            <p className='text-xs text-gray-500'>
                                                                {format(calendarDateToLocal(job.show.startDate), 'MMM d')} -{' '}
                                                                {format(calendarDateToLocal(job.show.endDate), 'MMM d, yyyy')} • {horseCount} Horse{horseCount === 1 ? '' : 's'}
                                                            </p>
                                                        </div>
                                                    </div>
                                                    <button
                                                        type='button'
                                                        className='px-5 cursor-pointer py-2 w-full @min-[500px]/invoices:w-fit violet-border-hover text-[17px] bg-violet-400 text-white font-bold font-figtree rounded-[10px]'
                                                    >
                                                        Review & Send
                                                    </button>
                                                    {/* <motion.div
                                                    className='text-gray-400 mr-2 bg-gray-100 p-1 rounded-full'
                                                    initial={{ rotate: 0 }}
                                                    animate={{ rotate: expanded ? 180 : 0 }}
                                                    transition={{ type: 'spring', stiffness: 150 }}
                                                >
                                                    <ChevronUp />
                                                </motion.div> */}
                                                </div>
                                            </div>
                                        );
                                    })}
                            </div>
                        )}
                    </section>
                    <section>
                        <h2 className='text-lg font-bold font-figtree mb-4 flex items-center gap-2'>
                            Pending Payment
                            {jobsWithPending.length > 0 && (
                                <span className='bg-primary text-white text-xs w-5.5 h-5.5 rounded-full aspect-square flex justify-center items-center text-center'>
                                    {jobsWithPending.length}
                                </span>
                            )}
                        </h2>

                        {loading ? (
                            <div className='flex flex-col gap-3 animate-pulse'>
                                <div className='w-full h-32 bg-gray-100 rounded-2xl'></div>
                                <div className='w-full h-32 bg-gray-100 rounded-2xl'></div>
                            </div>
                        ) : jobsWithPending.length === 0 ? (
                            <div className='flex flex-col items-center justify-center text-center py-12 bg-gray-50/50 rounded-2xl px-4 border border-dashed border-gray-200'>
                                <span className='text-gray-500 text-lg font-semibold'>No pending invoices.</span>
                            </div>
                        ) : (
                            <div className='space-y-3'>
                                {jobsWithPending
                                    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
                                    .map((job) => (
                                        <InvoiceCard
                                            key={job.id}
                                            onView={() => setInvoiceHistoryOpen({ open: true, job })}
                                            onAdjust={(clientId) => handleAdjust(job, clientId)}
                                            job={job}
                                            onRefresh={() => refreshJobsFn(false)}
                                        />
                                    ))}
                            </div>
                        )}
                    </section>

                    {fullyPaidJobs.length > 0 && (
                        <section>
                            <span
                                onClick={() => setShowHistory((prev) => !prev)}
                                className='text-gray-400 font-semibold cursor-pointer hover:text-gray-500 transition-all flex items-center gap-1.5 text-lg mb-2'
                            >
                                <h2 className=''>History</h2>
                                <motion.div animate={{ rotate: showHistory ? 180 : 0 }}>
                                    <ChevronDown />
                                </motion.div>
                            </span>
                            <AnimatePresence>
                                {showHistory && (
                                    <motion.div
                                        initial={{ opacity: 0, height: 0 }}
                                        animate={{ opacity: 1, height: 'auto' }}
                                        exit={{ opacity: 0, height: 0 }}
                                        className='space-y-3 overflow-hidden pb-0.5 px-0.5'
                                    >
                                        {fullyPaidJobs
                                            .sort((a, b) => new Date(b.invoiceSentAt).getTime() - new Date(a.invoiceSentAt).getTime())
                                            .map((job) => (
                                                <InvoiceCard
                                                    key={job.id}
                                                    onView={() => setInvoiceHistoryOpen({ open: true, job })}
                                                    onAdjust={(clientId) => handleAdjust(job, clientId)}
                                                    job={job}
                                                    isHistory
                                                    onRefresh={() => refreshJobsFn(false)}
                                                />
                                            ))}
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </section>
                    )}
                </div>
            </div>
            <Modal isOpen={showQRModal} setIsOpen={setShowQRModal} className='max-w-md w-full p-6 rounded-[18px] primary-border-bold overflow-hidden'>
                {currentUser && <QRCodeModal user={currentUser} onClose={() => setShowQRModal(false)} setSettingsOpen={setSettingsOpen} />}
            </Modal>

            <Modal
                isOpen={checkMarkedCompleted.open}
                setIsOpen={(open: boolean) => setCheckMarkedCompleted((prev) => ({ ...prev, open }))}
                closeOnOutsideClick={false}
                className='max-w-3xl p-7 rounded-[18px] primary-border-bold relative @container/check-completed'
            >
                <CheckMarkedCompletedModal
                    checkMarkedCompleted={checkMarkedCompleted}
                    setCheckMarkedCompleted={setCheckMarkedCompleted}
                    handleMarkJobCompleted={handleMarkJobCompleted}
                    handleOpenAddChargeModal={handleOpenAddChargeModal}
                    exactTime={exactTime}
                    role={role}
                    userId={userId}
                    setSettingsOpen={setSettingsOpen || ((page: Tab) => {})}
                />
            </Modal>

            <Modal
                isOpen={adjustResend.open}
                setIsOpen={(open: boolean) => setAdjustResend((prev) => ({ ...prev, open }))}
                closeOnOutsideClick={false}
                className='max-w-3xl p-7 rounded-[18px] primary-border-bold relative @container/check-completed'
            >
                {adjustResend.job && (
                    <AdjustResendModal
                        job={adjustResend.job}
                        handleOpenAddChargeModal={handleOpenAddChargeModal}
                        userId={userId}
                        setSettingsOpen={setSettingsOpen || ((page: Tab) => {})}
                        onClose={() => {
                            setAdjustResend((prev) => ({ ...prev, open: false }));
                            setResendToClientId(null);
                        }}
                        setConfirmCloseModal={setConfirmCloseModal}
                        refresh={() => refreshJobsFn(false)}
                        resendToClientId={resendToClientId}
                    />
                )}
            </Modal>

            <Modal
                isOpen={followUp.open}
                setIsOpen={(open: boolean) => setFollowUp((prev) => ({ ...prev, open }))}
                closeOnOutsideClick={false}
                className='max-w-2xl p-7 rounded-[18px] primary-border-bold relative @container/check-completed'
            >
                {followUp.job && (
                    <FollowUpModal
                        job={followUp.job}
                        initialClientId={followUp.clientId}
                        onClose={() => setFollowUp((prev) => ({ ...prev, open: false }))}
                        refresh={() => refreshJobsFn(false)}
                    />
                )}
            </Modal>

            <Modal
                isOpen={invoiceHistoryOpen.open && invoiceHistoryOpen.job}
                setIsOpen={(open: boolean) => setInvoiceHistoryOpen((prev) => ({ ...prev, open }))}
                className='max-w-3xl p-7 rounded-[18px] primary-border-bold relative @container/check-completed'
            >
                {invoiceHistoryOpen.job && (
                    <InvoiceHistoryModal job={invoiceHistoryOpen.job} role={role} onClose={() => setInvoiceHistoryOpen((prev) => ({ ...prev, open: false }))} />
                )}
            </Modal>

            <Modal isOpen={chargeModalOpen.open} setIsOpen={() => setChargeModalOpen({ open: false })} className='max-w-md p-6 rounded-3xl primary-border-bold bg-white'>
                <div className='space-y-1 font-figtree'>
                    <div className='flex justify-between items-center'>
                        <h3 className='text-3xl font-bold text-gray-900 font-lusitana'>Add Extra Expense</h3>
                        <button onClick={() => setChargeModalOpen({ open: false })} className='p-2 text-gray-400 hover:text-gray-600 cursor-pointer'>
                            <X size={20} />
                        </button>
                    </div>
                    <p className='text-sm text-gray-500 mb-2'>This allows you to add charges for equipment, travel, or other extra costs.</p>
                    <div className='space-y-3'>
                        <div className='flex flex-col gap-1'>
                            <label className='text-sm font-bold text-gray-500 uppercase ml-1'>Reason / Expense Name</label>
                            <input
                                type='text'
                                value={chargeName}
                                onChange={(e) => setChargeName(e.target.value)}
                                className='w-full outline-none shadow-sm border border-gray-200 px-4 pb-[7px] pt-[9px] rounded-xl focus:border-primary transition-colors'
                                placeholder='e.g. Extra Equipment, Extended Prep'
                            />
                        </div>
                        <div className='flex flex-col gap-1'>
                            <label className='text-sm font-bold text-gray-500 uppercase ml-1'>Amount ($)</label>
                            <div className='relative'>
                                <DollarSign className={cn('absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4', chargeAmount.length > 0 ? 'text-black' : 'text-gray-400')} />
                                <input
                                    className='w-full flex items-center outline-none shadow-sm border border-gray-200 pl-8 pr-4 pb-[7px] pt-[9px] rounded-xl focus:border-primary transition-colors'
                                    name='price'
                                    inputMode='numeric'
                                    value={chargeAmount}
                                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                        let val = e.target.value.replace(/[^0-9.]/g, '');

                                        if (val.split('.').length > 2) val = val.substring(0, val.length - 1);
                                        if (val.indexOf('.') !== -1 && val.substring(val.indexOf('.') + 1).length > 2) val = val.substring(0, val.length - 1);

                                        setChargeAmount(val);
                                    }}
                                    placeholder='00.00'
                                />
                            </div>
                        </div>
                        <button
                            onClick={handleAddCharge}
                            disabled={chargeLoading || !chargeName || !chargeAmount}
                            className='w-full mt-2 py-2 bg-primary-light text-background rounded-[10px] font-bold primary-border-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                        >
                            {chargeLoading ? <Loader className='animate-spin inline mr-2' size={18} /> : null}
                            Add to Assignment
                        </button>
                    </div>
                </div>
            </Modal>

            <Modal isOpen={confirmCloseModal.open} setIsOpen={() => setConfirmCloseModal({ open: false })} className='max-w-md p-6 rounded-3xl primary-border-bold bg-white'>
                <div className='space-y-1 font-figtree'>
                    <div className='flex justify-between items-center gap-1'>
                        <h3 className='text-3xl min-[355px]:text-4xl font-bold text-gray-900 font-lusitana'>Are you sure?</h3>
                        <button onClick={() => setConfirmCloseModal({ open: false })} className='p-2 text-gray-400 hover:text-gray-600 cursor-pointer'>
                            <X size={20} />
                        </button>
                    </div>
                    <p className='text-sm min-[355px]:text-base text-gray-500 mb-2'>Closing this popup will get rid of any changes you have made to the invoice so far.</p>

                    <div className='grid grid-cols-1 gap-1 cm:grid-cols-2 cm:gap-3'>
                        <button
                            onClick={() => setConfirmCloseModal({ open: false })}
                            className='w-full mt-2 py-2 bg-background text-primary rounded-[10px] font-bold primary-border-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                        >
                            Cancel
                        </button>
                        <button
                            onClick={() => {
                                setConfirmCloseModal({ open: false });
                                if (confirmCloseModal.callback) confirmCloseModal.callback();
                            }}
                            className='w-full mt-2 py-2 bg-primary-light text-background rounded-[10px] font-bold primary-border-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
                        >
                            Close
                        </button>
                    </div>
                </div>
            </Modal>
        </>
    );
};

const QRCodeModal = ({ user, onClose, setSettingsOpen }: { user: any; onClose: () => void; setSettingsOpen: (page: Tab) => void }) => {
    const [view, setView] = useState<'venmo' | 'zelle'>(user.venmo && user.venmo.length > 0 && user.venmoEnabled ? 'venmo' : user.zelle !== 'disabled' ? 'zelle' : 'venmo');

    return (
        <div className='font-figtree flex flex-col items-center @container/payment-qr-codes'>
            <div className='flex w-full items-center justify-between mb-4 @min-[300px]/payment-qr-codes:mb-6'>
                <h2 className='text-[22px] @min-[235px]/payment-qr-codes:text-2xl @min-[265px]/payment-qr-codes:text-[27px] @min-[300px]/payment-qr-codes:text-3xl font-lusitana font-bold'>
                    Payment QR Codes
                </h2>
                <X className='text-gray-500 cursor-pointer hover:scale-105 transition-all' onClick={onClose} />
            </div>

            <div className='relative flex w-full max-w-[300px] bg-primary-extra-light rounded-full p-1 mb-2 @min-[270px]/payment-qr-codes:mb-6'>
                <button
                    onClick={() => setView('venmo')}
                    className={cn(
                        'flex-1 cursor-pointer relative z-10 w-full py-1.5 text-[15px] font-bold text-center rounded-full transition-colors tracking-wide',
                        view === 'venmo' ? 'text-background' : 'text-primary',
                    )}
                >
                    Venmo
                </button>
                <button
                    onClick={() => setView('zelle')}
                    className={cn(
                        'flex-1 cursor-pointer relative z-10 w-full py-1.5 text-[15px] font-bold text-center rounded-full transition-colors tracking-wide',
                        view === 'zelle' ? 'text-background' : 'text-primary',
                    )}
                >
                    Zelle
                </button>
                <div className={`absolute p-1 inset-0 z-0 flex ${view === 'zelle' ? 'justify-end' : 'justify-start'}`}>
                    <motion.span layout transition={{ type: 'spring', damping: 15, stiffness: 250 }} className='h-full w-1/2 rounded-full bg-primary' />
                </div>
            </div>

            <div className='w-full min-h-80'>
                <AnimatePresence mode='wait'>
                    {view === 'venmo' ? (
                        <motion.div
                            key='venmo'
                            initial={{ x: -20, opacity: 0 }}
                            animate={{ x: 0, opacity: 1 }}
                            exit={{ x: -20, opacity: 0 }}
                            className='flex flex-col items-center justify-center space-y-6 w-full'
                        >
                            {!user.venmo || !user.venmoEnabled ? (
                                <div className='text-center py-10 px-4 flex flex-col justify-center'>
                                    <div className='w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4'>
                                        <UserIcon className='text-gray-400' size={32} />
                                    </div>
                                    <p className='text-gray-500 text-sm'>You haven't added a Venmo link yet or Venmo is disabled.</p>
                                    <button
                                        onClick={() => {
                                            onClose();
                                            setSettingsOpen('invoicing');
                                        }}
                                        className='text-primary font-bold text-sm mt-2 hover:text-primary-light transition-all cursor-pointer'
                                    >
                                        Go to Settings
                                    </button>
                                </div>
                            ) : (
                                <>
                                    <div className='p-4 bg-white scale-[0.85] @min-[250px]/payment-qr-codes:scale-[0.9] @min-[270px]/payment-qr-codes:scale-[0.95] @min-[285px]/payment-qr-codes:scale-[1] rounded-2xl border-2 border-[#008CFF]/10 shadow-sm'>
                                        <QRCode value={user.venmo} size={250} fgColor='#171717' bgColor='#FFFFFF' level='M' />
                                    </div>

                                    <div className='flex flex-col @min-[315px]/payment-qr-codes:flex-row w-full items-center gap-3 justify-center'>
                                        <div className='bg-[#008dff] venmo-border rounded-[10px] h-[42px] flex items-center justify-center w-full @min-[315px]/payment-qr-codes:w-[161px]'>
                                            <Image src='/venmo-logo-full.png' alt='Venmo' width={100} height={100} className='max-h-[38px] w-fit px-4' />
                                        </div>

                                        <button
                                            type='button'
                                            onClick={() => {
                                                navigator.clipboard.writeText(user.venmo);
                                                successToast('Venmo link copied');
                                            }}
                                            className='font-figtree w-full @min-[315px]/payment-qr-codes:w-auto cursor-pointer font-bold flex gap-2 justify-center items-center text-lg text-nowrap rounded-[10px] py-1.5 px-6 bg-background text-primary primary-border-hover'
                                        >
                                            <Share2 className='w-4 h-4' strokeWidth={3} />
                                            Share Link
                                        </button>
                                    </div>
                                </>
                            )}
                        </motion.div>
                    ) : (
                        <motion.div
                            key='zelle'
                            initial={{ x: 20, opacity: 0 }}
                            animate={{ x: 0, opacity: 1 }}
                            exit={{ x: 20, opacity: 0 }}
                            className='flex flex-col items-center w-full space-y-6'
                        >
                            {user.zelle === 'disabled' || (user.zelle === 'phone' && (!user.phoneNumber || user.phoneNumber.length === 0)) ? (
                                <div className='text-center py-10 px-4 flex flex-col justify-center'>
                                    <div className='w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4'>
                                        <Smartphone className='text-gray-400' size={32} />
                                    </div>
                                    <p className='text-gray-500 text-sm'>Zelle is not enabled or set up.</p>
                                    <button
                                        onClick={() => {
                                            onClose();
                                            setSettingsOpen('invoicing');
                                        }}
                                        className='text-primary font-bold text-sm mt-2 hover:text-primary-light transition-all cursor-pointer'
                                    >
                                        Go to Settings
                                    </button>
                                </div>
                            ) : (
                                (user.zelle === 'email' || (user.zelle === 'phone' && user.phoneNumber && user.phoneNumber.length > 0)) && (
                                    <div className='flex flex-col items-center justify-center p-4 w-full'>
                                        <div className='w-40 h-40 bg-[#6D1ED4]/10 rounded-4xl flex items-center justify-center mb-6'>
                                            <Image src='/zelle-logo.png' alt='Zelle' width={120} height={120} />
                                        </div>

                                        <div className='w-full text-center mb-4'>
                                            <p className='text-gray-400 text-xs font-bold uppercase mb-1'>Send Zelle payment to:</p>
                                            <p className='text-2xl font-bold text-gray-900 break-all family-mono mb-2 truncate'>{user.name}</p>
                                            <button
                                                type='button'
                                                onClick={() => {
                                                    navigator.clipboard.writeText(user.zelle === 'email' ? user.email : formatPhoneNumber(user.phoneNumber));
                                                    successToast('Copied to clipboard');
                                                }}
                                                title={user.zelle === 'email' ? user.email : formatPhoneNumber(user.phoneNumber)}
                                                className='bg-gray-50 border cursor-pointer truncate text-gray-500 border-gray-200 shadow-sm flex items-center gap-2 w-full px-4 py-[5px] text-[17px] rounded-xl'
                                            >
                                                <Copy size={18} className='min-w-4.5' />
                                                <span className='truncate'>{user.zelle === 'email' ? user.email : formatPhoneNumber(user.phoneNumber)}</span>
                                            </button>
                                        </div>

                                        <div className='text-center text-gray-400 text-xs max-w-xs'>
                                            <p>
                                                Ask the client to open their banking app and pay using Zelle with this {user.zelle === 'email' ? 'email' : 'number'}. If you would
                                                like to switch to {user.zelle === 'email' ? 'a phone number' : 'your email'},{' '}
                                                <span
                                                    className='text-primary hover:text-primary-light underline cursor-pointer transition-all'
                                                    onClick={() => {
                                                        onClose();
                                                        setSettingsOpen('invoicing');
                                                    }}
                                                >
                                                    go to settings
                                                </span>{' '}
                                                to change it.
                                            </p>
                                        </div>
                                    </div>
                                )
                            )}
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        </div>
    );
};

export default Invoices;
