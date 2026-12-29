import { beforeEach, describe, expect, it } from 'vitest';
import { fillPlan } from '../setup/fill-plan';
import { actions, createWorld, calendarDay, mailTo, picked, reload, sendFirstInvoice, signInAs, textOf, type World } from '../setup/world';

let w: World;
beforeEach(async () => {
    w = await createWorld();
});
const add = async (over = {}) => (await actions()).addAssignmentsToJob(w.job.id, [{ horseId: w.fern.id, serviceIds: [w.mane.id], date: picked(-4), ...over }]);

describe('Adding horses before the invoice is sent', () => {
    it('B1 lets the braider add a horse: accepted, labeled, barn notified', async () => {
        expect(await add()).toMatchObject({ success: true });
        const added = (await reload(w)).assignments.find((a) => a.horseId === w.fern.id)!;
        expect(added).toMatchObject({ status: 'accepted', addedByBraider: true, assignmentDate: calendarDay(-4) });
        const notices = await w.prisma.notification.findMany({ where: { userId: w.barn.id } });
        expect(notices).toHaveLength(1);
        expect(notices[0].message).toContain('Shu Braider added 1 horse');
        expect(mailTo(w.barn.email!)).toHaveLength(1);
        const mail = mailTo(w.barn.email!)[0];
        expect(mail.subject).toBe('Job Update');
        expect(textOf(mail)).toContain('added 1 horse to Winter Classic.');
        expect(textOf(mail)).not.toContain('your job request for');
    });

    it('B2 still lets the barn add a horse, which waits for the braider', async () => {
        signInAs(w.barn);
        expect(await add()).toMatchObject({ success: true });
        const added = (await reload(w)).assignments.find((a) => a.horseId === w.fern.id)!;
        expect(added).toMatchObject({ status: 'pending', addedByBraider: false });
    });

    it('B3 refuses anyone who is not on the job', async () => {
        for (const user of [w.otherBraider, w.otherBarn, null]) {
            signInAs(user);
            expect(await add()).toHaveProperty('error');
        }
        expect((await reload(w)).assignments).toHaveLength(2);
    });

    it("B4 only accepts the barn's horses, the braider's services and the show's dates", async () => {
        expect(await add({ horseId: w.foreignHorse.id })).toHaveProperty('error');
        expect(await add({ serviceIds: [w.foreignService.id] })).toHaveProperty('error');
        expect(await add({ serviceIds: [] })).toHaveProperty('error');
        expect(await add({ date: picked(-7) })).toHaveProperty('error');
        expect(await add({ date: picked(-1) })).toHaveProperty('error');
        expect(await add({ horseId: w.hal.id, date: picked(-5) })).toHaveProperty('error');
        expect((await reload(w)).assignments).toHaveLength(2);
    });

    it('B5 refuses drafts, invoices under review and sent invoices', async () => {
        for (const status of ['editing', 'reviewing'] as const) {
            await w.prisma.job.update({ where: { id: w.job.id }, data: { status } });
            expect(await add()).toHaveProperty('error');
        }
        await sendFirstInvoice(w);
        expect(await add()).toHaveProperty('error');
        signInAs(w.barn);
        expect(await add()).toHaveProperty('error');
    });

    it('B6 lets the braider see only the horses of a barn they have a job with', async () => {
        const { getHorsesForJob } = await actions();
        expect((await getHorsesForJob(w.job.id)).map((h: any) => h.id).sort()).toEqual([w.hal.id, w.fern.id, w.bee.id].sort());
        signInAs(w.otherBraider);
        expect(await getHorsesForJob(w.job.id)).toEqual([]);
    });

    it('B7 lets the braider add a missing service to a finished horse, which is then unfinished', async () => {
        const { adjustServices } = await actions();
        expect(await adjustServices(w.halDay.id, [w.mane.id, w.tail.id])).toMatchObject({ success: true });
        const hal = (await reload(w)).assignments.find((a) => a.id === w.halDay.id)!;
        expect(hal.services.map((s) => s.name).sort()).toEqual(['Mane', 'Tail']);
        expect(hal.completedAt).toBeNull();
    });

    it('B8 protects service edits: strangers, foreign services and sent invoices are refused', async () => {
        const { adjustServices } = await actions();
        expect(await adjustServices(w.halDay.id, [w.mane.id, w.foreignService.id])).toHaveProperty('error');
        signInAs(w.otherBraider);
        expect(await adjustServices(w.halDay.id, [w.mane.id, w.tail.id])).toHaveProperty('error');
        await sendFirstInvoice(w);
        expect(await adjustServices(w.halDay.id, [w.mane.id, w.tail.id])).toHaveProperty('error');
    });

    it('B9 keeps the normal plan limit before sending', async () => {
        w = await createWorld({ tier: 'starter' });
        await fillPlan(w, 50);
        expect(await add()).toHaveProperty('error');
        expect((await reload(w)).assignments).toHaveLength(2);
    });
});
