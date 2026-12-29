import { beforeEach, describe, expect, it } from 'vitest';
import { actions, calendarDay, createWorld, daysAgo, mailTo, noChanges, outbox, picked, reload, sendFirstInvoice, signInAs, textOf, type World } from '../setup/world';

let w: World;
beforeEach(async () => {
    w = await createWorld();
    await sendFirstInvoice(w);
});
const resend = async (over: Partial<ReturnType<typeof noChanges>>) => (await actions()).resendInvoice({ ...noChanges(w), ...over });
const pay = async (clientId: string | null, paid = true) => (await actions()).markClientPaid(w.job.id, clientId, paid);
const fernMane = () => [{ horseId: w.fern.id, serviceIds: [w.mane.id], date: picked(-4) }];

describe('Adjust & Resend: adding', () => {
    it('A1 adds a forgotten horse to a sent invoice and emails the full updated invoice', async () => {
        expect(await resend({ newServices: fernMane(), sendInvoiceTo: [w.amy.id, 'barn'] })).toMatchObject({ success: true });
        const added = (await reload(w)).assignments.find((a) => a.horseId === w.fern.id)!;
        expect(added).toMatchObject({ status: 'accepted', addedByBraider: true, paidAt: null, completedServiceIds: [w.mane.id], assignmentDate: calendarDay(-4) });

        const amy = mailTo(w.amy.email)[0];
        expect(amy.subject).toContain('UPDATED INVOICE');
        expect(textOf(amy)).toContain('Fernanda (Fern)');
        expect(textOf(amy)).toContain('Halouet (Hal)');
        expect(textOf(amy)).toContain('Total: $200.00');
        expect(textOf(mailTo(w.barn.email!)[0])).toContain('Total: $300.00');
    });

    it('A2 emails only the people who were picked', async () => {
        await resend({ newServices: fernMane(), sendInvoiceTo: [w.amy.id] });
        expect(outbox.map((m) => m.to)).toEqual([w.amy.email]);
    });

    it('A3 still notifies the barn in the app when only a client is emailed', async () => {
        const before = await w.prisma.notification.count({ where: { userId: w.barn.id } });
        await resend({ newServices: fernMane(), sendInvoiceTo: [w.amy.id] });
        expect(await w.prisma.notification.count({ where: { userId: w.barn.id } })).toBe(before + 1);
    });

    it('A4 adds a missing service to a horse already on the invoice', async () => {
        await resend({ newServices: [{ horseId: w.hal.id, serviceIds: [w.tail.id], date: picked(-5) }], sendInvoiceTo: [w.amy.id] });
        expect(textOf(mailTo(w.amy.email)[0])).toContain('Total: $150.00');
        const { getClientBalances } = await import('@/lib/invoice');
        expect(getClientBalances((await reload(w)).assignments).find((c) => c.clientId === w.amy.id)).toMatchObject({ due: 150, paid: 0 });
    });

    it('A5 refuses a service already billed for that horse and day', async () => {
        expect(await resend({ newServices: [{ horseId: w.hal.id, serviceIds: [w.mane.id], date: picked(-5) }], sendInvoiceTo: [w.amy.id] })).toHaveProperty('error');
        expect(outbox).toHaveLength(0);
    });

    it('A6 lets a horse added in the same edit carry an expense', async () => {
        await resend({ newServices: fernMane(), newCharges: [{ horseId: w.fern.id, name: 'Yarn', amount: 5 }], sendInvoiceTo: [w.amy.id] });
        const text = textOf(mailTo(w.amy.email)[0]);
        expect(text).toContain('Yarn: $5.00');
        expect(text).toContain('Total: $205.00');
    });

    it('A7 saves nothing at all when any part of the edit is invalid', async () => {
        const res = await resend({
            newServices: [...fernMane(), { horseId: w.foreignHorse.id, serviceIds: [w.mane.id], date: picked(-4) }],
            newCharges: [{ horseId: w.hal.id, name: 'X', amount: 5 }],
            sendInvoiceTo: [w.amy.id],
        });
        expect(res).toHaveProperty('error');
        const job = await reload(w);
        expect(job.assignments).toHaveLength(2);
        expect(job.assignments.flatMap((a) => a.customCharges)).toHaveLength(0);
        expect(outbox).toHaveLength(0);
    });

    it('A8 is only for the braider on the job', async () => {
        for (const user of [w.otherBraider, w.barn, null]) {
            signInAs(user);
            expect(await resend({ newServices: fernMane(), sendInvoiceTo: [w.amy.id] })).toHaveProperty('error');
        }
    });

    it('A9 closes 14 days after the invoice was first sent, even if it was resent since', async () => {
        await w.prisma.job.update({ where: { id: w.job.id }, data: { firstInvoiceSentAt: daysAgo(13.9), invoiceSentAt: daysAgo(1) } });
        expect(await resend({ sendInvoiceTo: [w.amy.id] })).toMatchObject({ success: true });
        await w.prisma.job.update({ where: { id: w.job.id }, data: { firstInvoiceSentAt: daysAgo(14.1), invoiceSentAt: daysAgo(1) } });
        expect(await resend({ sendInvoiceTo: [w.amy.id] })).toHaveProperty('error');
    });

    it('A10 removes services and expenses that are still unpaid', async () => {
        await resend({
            newServices: [{ horseId: w.hal.id, serviceIds: [w.tail.id], date: picked(-5) }],
            newCharges: [{ horseId: w.hal.id, name: 'Yarn', amount: 5 }],
            sendInvoiceTo: [w.amy.id],
        });
        const hal = (await reload(w)).assignments.filter((a) => a.horseId === w.hal.id);
        const withMane = hal.find((a) => a.services.some((s) => s.id === w.mane.id))!;
        const charge = hal.flatMap((a) => a.customCharges)[0];
        outbox.length = 0;
        await resend({ removedServices: [{ assignmentId: withMane.id, serviceId: w.mane.id }], removedCharges: [{ id: charge.id }], sendInvoiceTo: [w.amy.id] });
        expect(textOf(mailTo(w.amy.email)[0])).toContain('Total: $50.00');
    });
});

describe('Adjust & Resend: clients who already paid', () => {
    it('P1 emails a paid client only the new charge, never the old total', async () => {
        await pay(w.amy.id);
        await resend({ newServices: fernMane(), sendInvoiceTo: [w.amy.id] });
        const mail = mailTo(w.amy.email)[0];
        expect(mail.subject).toContain('ADDITIONAL CHARGES');
        expect(textOf(mail)).toContain('Fernanda');
        expect(textOf(mail)).not.toContain('Halouet');
        expect(textOf(mail)).toContain('Amount Due: $100.00');
        expect(textOf(mail)).not.toContain('$200.00');
    });

    it('P2 keeps an expense added to an already-paid horse unpaid', async () => {
        await pay(w.amy.id);
        await resend({ newCharges: [{ horseId: w.hal.id, name: 'Late load-out', amount: 30 }], sendInvoiceTo: [w.amy.id] });
        const text = textOf(mailTo(w.amy.email)[0]);
        expect(text).toContain('Late load-out: $30.00');
        expect(text).toContain('Amount Due: $30.00');
    });

    it('P3 bills only the new service when it is added to an already-paid horse and day', async () => {
        await pay(w.amy.id);
        await resend({ newServices: [{ horseId: w.hal.id, serviceIds: [w.tail.id], date: picked(-5) }], sendInvoiceTo: [w.amy.id] });
        const text = textOf(mailTo(w.amy.email)[0]);
        expect(text).toContain('Tail');
        expect(text).not.toContain('Mane -');
        expect(text).toContain('Amount Due: $50.00');
    });

    it('P4 shows the barn the full invoice with paid items marked and the amount still due', async () => {
        await pay(w.amy.id);
        await resend({ newServices: fernMane(), sendInvoiceTo: ['barn'] });
        const text = textOf(mailTo(w.barn.email!)[0]);
        expect(text).toMatch(/Mane - \w+ \(\$100\.00\) PAID/);
        expect(text).toContain('Total: $300.00');
        expect(text).toContain('Already Paid: $100.00');
        expect(text).toContain('Amount Due: $200.00');
    });

    it('P5 splits one resend correctly between a paid and an unpaid client', async () => {
        await pay(w.amy.id);
        await resend({ newServices: [...fernMane(), { horseId: w.bee.id, serviceIds: [w.tail.id], date: picked(-5) }], sendInvoiceTo: [w.amy.id, w.lisa.id] });
        expect(textOf(mailTo(w.amy.email)[0])).toContain('Amount Due: $100.00');
        expect(mailTo(w.lisa.email)[0].subject).toContain('UPDATED INVOICE');
        expect(textOf(mailTo(w.lisa.email)[0])).toContain('Total: $150.00');
    });

    it('P6 refuses to remove anything already paid for', async () => {
        await resend({ newCharges: [{ horseId: w.hal.id, name: 'Yarn', amount: 5 }], sendInvoiceTo: [w.amy.id] });
        await pay(w.amy.id);
        const charge = (await reload(w)).assignments.flatMap((a) => a.customCharges)[0];
        expect(await resend({ removedServices: [{ assignmentId: w.halDay.id, serviceId: w.mane.id }], sendInvoiceTo: ['barn'] })).toHaveProperty('error');
        expect(await resend({ removedCharges: [{ id: charge.id }], sendInvoiceTo: ['barn'] })).toHaveProperty('error');
    });

    it('P7 never emails a client who owes nothing', async () => {
        await pay(w.amy.id);
        await resend({ sendInvoiceTo: [w.amy.id, w.lisa.id] });
        expect(mailTo(w.amy.email)).toHaveLength(0);
        expect(mailTo(w.lisa.email)).toHaveLength(1);
    });

    it('P8 tells a client when everything they still owed was taken off', async () => {
        await resend({ removedServices: [{ assignmentId: w.beeDay.id, serviceId: w.mane.id }], sendInvoiceTo: [w.lisa.id] });
        const mail = mailTo(w.lisa.email)[0];
        expect(mail.subject).toContain('UPDATED BALANCE');
        expect(textOf(mail)).toContain('Mane ($100.00) has been removed');
        expect(textOf(mail)).toContain('You have no balance due');
    });

    it('P9 sends a normal first invoice to a client who was not on it before', async () => {
        const zoe = await w.prisma.client.create({ data: { barnId: w.barn.id, name: 'Zoe', email: 'zoe@example.test' } });
        const horse = await w.prisma.horse.create({ data: { userId: w.barn.id, showName: 'Newcomer', barnName: 'New', clientId: zoe.id } });
        await resend({ newServices: [{ horseId: horse.id, serviceIds: [w.mane.id], date: picked(-4) }], sendInvoiceTo: [zoe.id] });
        expect(mailTo(zoe.email)[0].subject).toBe('BRAIDING PAYMENT REQUIRED - Services Completed: Winter Classic');
    });

    it('P10 will not silently drop an expense when its horse is removed', async () => {
        await resend({ newCharges: [{ horseId: w.hal.id, name: 'Yarn', amount: 5 }], sendInvoiceTo: [w.amy.id] });
        const res = await resend({ removedServices: [{ assignmentId: w.halDay.id, serviceId: w.mane.id }], sendInvoiceTo: [w.amy.id] });
        expect(res).toHaveProperty('error');
        expect((await reload(w)).assignments.find((a) => a.id === w.halDay.id)!.canceledServiceIds).toEqual([]);
    });
});
