'use client';

import { useEffect, useState } from 'react';
import { eachDayOfInterval, format, isSameDay } from 'date-fns';
import { X } from 'lucide-react';
import { getHorsesForJob } from '@/app/actions/jobs';
import { calendarDateToLocal } from '@/lib/date-utils';
import { formatMoney, InvoiceItem } from '@/lib/invoice';
import { cn } from '@/lib/utils';

export type StagedService = { horse: any; service: { id: string; name: string; priceUSD: number }; date: Date };

const choice = (selected: boolean) =>
    cn(
        'rounded-xl border font-bold text-sm transition-all cursor-pointer disabled:opacity-25 disabled:pointer-events-none',
        selected ? 'border-primary bg-primary-extra-light text-primary shadow-md' : 'border-gray-200 shadow-sm text-gray-600 hover:border-primary-light',
    );

/** Picks a forgotten horse or service for an invoice that was already sent. `items` is what the invoice holds right now. */
export const NewServiceForm = ({
    job,
    items,
    initialHorseId,
    onAdd,
    onClose,
}: {
    job: any;
    items: InvoiceItem[];
    initialHorseId: string | null;
    onAdd: (services: StagedService[]) => void;
    onClose: () => void;
}) => {
    const [horses, setHorses] = useState<any[] | null>(null);
    const [date, setDate] = useState<Date | null>(null);
    const [horseIds, setHorseIds] = useState<string[]>(initialHorseId ? [initialHorseId] : []);
    const [serviceIds, setServiceIds] = useState<string[]>([]);

    useEffect(() => {
        getHorsesForJob(job.id).then(setHorses);
    }, [job.id]);

    const days = eachDayOfInterval({ start: calendarDateToLocal(job.show.startDate), end: calendarDateToLocal(job.show.endDate) });
    const isBilled = (horseId: string, serviceId: string) =>
        !!date && items.some((i) => i.kind === 'service' && i.horse.id === horseId && i.id === serviceId && isSameDay(calendarDateToLocal(i.date), date));
    const blockedServiceIds = job.braider.services.map((s: any) => s.id).filter((id: string) => horseIds.some((horseId) => isBilled(horseId, id)));
    const chosen = serviceIds.filter((id) => !blockedServiceIds.includes(id));
    const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((i) => i !== id) : [...list, id]);

    const handleAdd = () => {
        if (!date || !horses) return;
        onAdd(
            horseIds.flatMap((id) =>
                chosen.map((serviceId) => ({ horse: horses.find((h) => h.id === id), service: job.braider.services.find((s: any) => s.id === serviceId), date })),
            ),
        );
        onClose();
    };

    return (
        <div className='font-figtree space-y-5'>
            <div className='flex justify-between items-center'>
                <h3 className='text-3xl font-bold text-gray-900 font-lusitana'>New Service</h3>
                <button type='button' aria-label='Close' onClick={onClose} className='p-2 text-gray-400 hover:text-gray-600 cursor-pointer'>
                    <X size={20} />
                </button>
            </div>

            <div className='space-y-2'>
                <p className='text-xs font-bold text-gray-500 uppercase'>Day</p>
                <div className='flex gap-2 overflow-x-auto pb-2'>
                    {days.map((day) => (
                        <button
                            type='button'
                            key={day.toISOString()}
                            onClick={() => setDate(new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12))}
                            className={cn(choice(!!date && isSameDay(day, date)), 'shrink-0 w-18 py-2')}
                        >
                            <span className='block text-[10px] uppercase opacity-60'>{format(day, 'EEE')}</span>
                            <span className='block text-lg font-lusitana'>{format(day, 'MMM d')}</span>
                        </button>
                    ))}
                </div>
            </div>

            <div className='space-y-2'>
                <p className='text-xs font-bold text-gray-500 uppercase'>Horse</p>
                {horses === null ? (
                    <span className='loader-primary'></span>
                ) : (
                    <div className='flex flex-wrap gap-2'>
                        {horses.map((horse) => (
                            <button
                                type='button'
                                key={horse.id}
                                onClick={() => setHorseIds((prev) => toggle(prev, horse.id))}
                                className={cn(choice(horseIds.includes(horse.id)), 'px-3 py-1.5 text-left')}
                            >
                                <span className='block'>{horse.barnName}</span>
                                <span className='block text-xs font-normal opacity-70'>{horse.client?.name ?? 'No client'}</span>
                            </button>
                        ))}
                    </div>
                )}
            </div>

            <div className='space-y-2'>
                <p className='text-xs font-bold text-gray-500 uppercase'>Services</p>
                <div className='flex flex-wrap gap-2'>
                    {job.braider.services.map((service: any) => (
                        <button
                            type='button'
                            key={service.id}
                            disabled={blockedServiceIds.includes(service.id)}
                            onClick={() => setServiceIds((prev) => toggle(prev, service.id))}
                            className={cn(choice(chosen.includes(service.id)), 'px-3 py-1.5')}
                        >
                            {service.name} ({formatMoney(service.priceUSD)})
                        </button>
                    ))}
                </div>
                {blockedServiceIds.length > 0 && <p className='text-xs text-gray-500'>Greyed-out services are already on the invoice for that horse and day.</p>}
            </div>

            <button
                type='button'
                onClick={handleAdd}
                disabled={!date || horseIds.length === 0 || chosen.length === 0}
                className='w-full py-2 bg-primary-light text-background rounded-[10px] font-bold primary-border-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
            >
                Add to Invoice
            </button>
        </div>
    );
};
