import { beforeEach, describe, expect, it } from 'vitest';
import { actions, calendarDay, createWorld, mailTo, noChanges, outbox, picked, sendFirstInvoice, signInAs, type World } from '../setup/world';
import { fillPlan } from '../setup/fill-plan';

let w: World;
beforeEach(async () => {
    w = await createWorld({ tier: 'starter' });
});

describe('Plan limit', () => {
    it('L1 never blocks an addition to a sent invoice, but counts it in the current cycle', async () => {
        const { resendInvoice, getBraiderUsageAction } = await actions();
        await sendFirstInvoice(w);
        await fillPlan(w, 50);
        expect(await resendInvoice({ ...noChanges(w), newServices: [{ horseId: w.fern.id, serviceIds: [w.mane.id], date: picked(-4) }], sendInvoiceTo: [w.amy.id] })).toMatchObject(
            { success: true },
        );
        expect((await getBraiderUsageAction(w.braider.id))!.count).toBe(51);
    });
});

describe('Past shows', () => {
    const show = (start: number, end: number) => ({ name: 'Forgotten Show', country: 'USA', state: 'Florida', city: 'Ocala', startDate: picked(start), endDate: picked(end) });

    it('S1 lets a braider create a show up to 14 days back, on the barn calendar, with no email', async () => {
        const { createShow } = await import('@/app/actions/calendar');
        const res: any = await createShow(show(-14, -10));
        expect(res.success).toBe(true);
        expect(await w.prisma.showInvite.count({ where: { showId: res.show.id, inviteeId: w.barn.id } })).toBe(1);
        expect(outbox).toHaveLength(0);
    });

    it('S2 refuses a show that started more than 14 days back', async () => {
        const { createShow } = await import('@/app/actions/calendar');
        expect(await createShow(show(-20, -16))).toHaveProperty('error');
    });

    it('S3 still emails invites for current and upcoming shows', async () => {
        const { createShow } = await import('@/app/actions/calendar');
        await createShow(show(-2, 0));
        await createShow(show(3, 5));
        expect(mailTo(w.barn.email!)).toHaveLength(2);
    });

    it('S4 offers barns shows that ended within 14 days, and no older ones', async () => {
        const { getBraiderData } = await actions();
        const make = (name: string, end: number) =>
            w.prisma.show.create({ data: { userId: w.braider.id, name, country: 'USA', city: 'Ocala', startDate: calendarDay(end - 2), endDate: calendarDay(end) } });
        await make('Recent', -13);
        await make('Old', -16);
        await make('Soon', 4);
        signInAs(w.barn);
        const names = (await getBraiderData(w.braider.id))!.shows.map((s) => s.name);
        expect(names).toEqual(expect.arrayContaining(['Recent', 'Soon', 'Winter Classic']));
        expect(names).not.toContain('Old');
    });
});
