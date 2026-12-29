import { describe, expect, it } from 'vitest';
import { countHorses, getClientBalances, isWithinAdjustWindow } from '@/lib/invoice';

const DAY = 86400_000;
const now = new Date('2026-12-28T12:00:00Z');
const service = (id: string, priceUSD: number) => ({ id, name: id, priceUSD });
const row = (over = {}) => ({
    id: 'a1',
    status: 'accepted',
    canceledAt: null,
    canceledServiceIds: [],
    paidAt: null,
    assignmentDate: now,
    services: [service('mane', 100)],
    customCharges: [],
    horse: { id: 'h', showName: 'S', barnName: 'B', clientId: 'c', client: { id: 'c', name: 'Amy' } },
    ...over,
});

describe('14-day window', () => {
    it('U1 is measured from the first send', () => {
        const sent = (days: number) => ({ firstInvoiceSentAt: new Date(now.getTime() - days * DAY), invoiceSentAt: now });
        expect(isWithinAdjustWindow(sent(14), now)).toBe(true);
        expect(isWithinAdjustWindow(sent(14.01), now)).toBe(false);
    });
    it('U2 falls back to the last send for invoices from before this change', () => {
        expect(isWithinAdjustWindow({ firstInvoiceSentAt: null, invoiceSentAt: new Date(now.getTime() - 3 * DAY) }, now)).toBe(true);
        expect(isWithinAdjustWindow({ firstInvoiceSentAt: null, invoiceSentAt: null }, now)).toBe(false);
    });
});

describe('Balances', () => {
    it('U3 ignores denied, canceled and fully removed horses', () => {
        const rows = [row(), row({ id: 'a2', status: 'denied' }), row({ id: 'a3', canceledAt: now }), row({ id: 'a4', canceledServiceIds: ['mane'] })];
        expect(getClientBalances(rows)[0]).toMatchObject({ total: 100, due: 100 });
    });
    it('U4 adds cents without rounding noise', () => {
        const customCharges = [0.1, 0.2].map((amount, i) => ({ id: `x${i}`, name: 'c', amount, paidAt: null, isFollowUp: false }));
        expect(getClientBalances([row({ customCharges })])[0].total).toBe(100.3);
    });
    it('U5 counts a horse once per day, even when work was added after payment', () => {
        const nextDay = new Date(now.getTime() + DAY);
        expect(countHorses([row(), row({ id: 'a2' }), row({ id: 'a3', assignmentDate: nextDay })])).toBe(2);
    });
});
