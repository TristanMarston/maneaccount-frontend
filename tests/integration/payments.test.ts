import { beforeEach, describe, expect, it } from 'vitest';
import { actions, createWorld, daysAgo, noChanges, picked, reload, sendFirstInvoice, signInAs, type World } from '../setup/world';
import { getClientBalances, isJobPaid } from '@/lib/invoice';

let w: World;
beforeEach(async () => {
    w = await createWorld();
    await sendFirstInvoice(w);
});
const amyBalance = async () => getClientBalances((await reload(w)).assignments).find((c) => c.clientId === w.amy.id)!;

/** Amy paid $100 ten days ago, then a $100 horse and a $30 expense were added. */
const partlyPaid = async () => {
    const { markClientPaid, resendInvoice } = await actions();
    await markClientPaid(w.job.id, w.amy.id, true);
    await w.prisma.jobAssignment.update({ where: { id: w.halDay.id }, data: { paidAt: daysAgo(10) } });
    const res = await resendInvoice({
        ...noChanges(w),
        newServices: [{ horseId: w.fern.id, serviceIds: [w.mane.id], date: picked(-4) }],
        newCharges: [{ horseId: w.hal.id, name: 'Fee', amount: 30 }],
        sendInvoiceTo: [w.amy.id],
    });
    expect(res).toMatchObject({ success: true });
};

describe('Payment tracking', () => {
    it('M1 shows what was paid and what is due after an addition', async () => {
        await partlyPaid();
        expect(await amyBalance()).toMatchObject({ total: 230, paid: 100, due: 130, isPaid: false });
        expect(isJobPaid((await reload(w)).assignments)).toBe(false);
    });

    it('M2 marks only the new amount as paid and leaves the first payment date alone', async () => {
        await partlyPaid();
        const { markClientPaid } = await actions();
        await markClientPaid(w.job.id, w.amy.id, true);
        expect(await amyBalance()).toMatchObject({ paid: 230, due: 0, isPaid: true });
        const hal = (await reload(w)).assignments.find((a) => a.id === w.halDay.id)!;
        expect(Date.now() - hal.paidAt!.getTime()).toBeGreaterThan(9 * 86400_000);
    });

    it('M3 undoes only the latest payment, one step at a time', async () => {
        await partlyPaid();
        const { markClientPaid } = await actions();
        await markClientPaid(w.job.id, w.amy.id, true);
        await markClientPaid(w.job.id, w.amy.id, false);
        expect(await amyBalance()).toMatchObject({ paid: 100, due: 130 });
        await markClientPaid(w.job.id, w.amy.id, false);
        expect(await amyBalance()).toMatchObject({ paid: 0, due: 230 });
    });

    it('M4 counts each payment in the earnings chart on the day it was made', async () => {
        await partlyPaid();
        const { markClientPaid, getEarningsHistory } = await actions();
        await markClientPaid(w.job.id, w.amy.id, true);
        const history = await getEarningsHistory('day');
        expect(history.map((h) => h.amount)).toEqual([100, 130]);
    });

    it("M5 leaves other clients' payments alone and refuses strangers", async () => {
        const { markClientPaid } = await actions();
        await markClientPaid(w.job.id, w.amy.id, true);
        expect(getClientBalances((await reload(w)).assignments).find((c) => c.clientId === w.lisa.id)).toMatchObject({ paid: 0, due: 100 });
        signInAs(w.otherBraider);
        expect(await markClientPaid(w.job.id, w.lisa.id, true)).toHaveProperty('error');
    });
});
