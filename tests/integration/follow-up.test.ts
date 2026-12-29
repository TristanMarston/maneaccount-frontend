import { beforeEach, describe, expect, it } from 'vitest';
import { actions, createWorld, mailTo, outbox, reload, sendFirstInvoice, signInAs, textOf, type World } from '../setup/world';
import { getClientBalances } from '@/lib/invoice';

let w: World;
beforeEach(async () => {
    w = await createWorld();
    await sendFirstInvoice(w, { ago: 20 });
});
const followUp = async (over = {}) => (await actions()).sendFollowUp({ jobId: w.job.id, clientId: w.amy.id, sendTo: ['client'], charge: null, removedChargeIds: [], ...over });
const pay = async () => (await actions()).markClientPaid(w.job.id, w.amy.id, true);
const lateFee = { name: 'Late fee', amount: 25 };
const charges = async () => (await reload(w)).assignments.flatMap((a) => a.customCharges);
const amyDue = async () => getClientBalances((await reload(w)).assignments).find((c) => c.clientId === w.amy.id)!.due;

describe('Follow Up (after 14 days)', () => {
    it('F1 sends a plain reminder with the balance', async () => {
        expect(await followUp()).toMatchObject({ success: true });
        const mail = mailTo(w.amy.email)[0];
        expect(mail.subject).toContain('PAYMENT REMINDER');
        expect(textOf(mail)).toContain('Amount Due: $100.00');
        expect(outbox).toHaveLength(1);
    });

    it('F2 adds a late charge in its own section, not under a horse', async () => {
        await followUp({ charge: lateFee });
        const text = textOf(mailTo(w.amy.email)[0]);
        expect(text).toMatch(/Additional Charges.*Late fee: \$25\.00/);
        expect(text).toContain('Amount Due: $125.00');
        expect(text.indexOf('Subtotal: $100.00')).toBeGreaterThan(-1);
    });

    it('F3 sends a paid client only the new charge', async () => {
        await pay();
        await followUp({ charge: lateFee });
        const mail = mailTo(w.amy.email)[0];
        expect(mail.subject).toContain('ADDITIONAL CHARGES');
        expect(textOf(mail)).not.toContain('Halouet');
        expect(textOf(mail)).toContain('Amount Due: $25.00');
    });

    it('F4 needs a charge when the client has already paid', async () => {
        await pay();
        expect(await followUp()).toHaveProperty('error');
        expect(outbox).toHaveLength(0);
    });

    it('F5 removing a charge tells the client what was removed and the new balance', async () => {
        await followUp({ charge: lateFee });
        outbox.length = 0;
        await followUp({ removedChargeIds: [(await charges())[0].id] });
        const mail = mailTo(w.amy.email)[0];
        expect(mail.subject).toContain('UPDATED BALANCE');
        expect(textOf(mail)).toContain('Late fee ($25.00) has been removed');
        expect(textOf(mail)).toContain('Amount Due: $100.00');
        expect(await charges()).toHaveLength(0);
    });

    it('F6 removing the last thing owed says nothing is due and asks for no payment', async () => {
        await pay();
        await followUp({ charge: lateFee });
        outbox.length = 0;
        await followUp({ removedChargeIds: [(await charges())[0].id] });
        const text = textOf(mailTo(w.amy.email)[0]);
        expect(text).toContain('Late fee ($25.00) has been removed');
        expect(text).toContain('You have no balance due');
        expect(text).not.toContain('Venmo');
        expect(await amyDue()).toBe(0);
    });

    it('F7 cannot remove a paid charge or an original invoice item', async () => {
        await followUp({ charge: lateFee });
        await pay();
        expect(await followUp({ removedChargeIds: [(await charges())[0].id] })).toHaveProperty('error');
        const original = await w.prisma.customCharge.create({ data: { assignmentId: w.halDay.id, name: 'Yarn', amount: 5 } });
        expect(await followUp({ removedChargeIds: [original.id] })).toHaveProperty('error');
    });

    it('F8 is closed while Adjust & Resend is open, and before any invoice was sent', async () => {
        w = await createWorld();
        expect(await followUp({ charge: lateFee })).toHaveProperty('error');
        await sendFirstInvoice(w, { ago: 13 });
        expect(await followUp({ charge: lateFee })).toHaveProperty('error');
    });

    it('F9 is only for the braider on the job and rejects bad amounts', async () => {
        for (const amount of [0, -5, NaN]) expect(await followUp({ charge: { name: 'Late fee', amount } })).toHaveProperty('error');
        expect(await followUp({ charge: { name: '  ', amount: 5 } })).toHaveProperty('error');
        signInAs(w.otherBraider);
        expect(await followUp({ charge: lateFee })).toHaveProperty('error');
        expect(await charges()).toHaveLength(0);
    });

    it("F10 a copy to the barn covers only that client's horses", async () => {
        await followUp({ charge: lateFee, sendTo: ['client', 'barn'] });
        const text = textOf(mailTo(w.barn.email!)[0]);
        expect(text).toContain('Halouet');
        expect(text).not.toContain('Beekeeper');
        expect(text).toContain('Amount Due: $125.00');
    });

    it('F11 bills the barn itself for horses without a client', async () => {
        await w.prisma.horse.update({ where: { id: w.bee.id }, data: { clientId: null } });
        expect(await followUp({ clientId: null, sendTo: ['client'] })).toHaveProperty('error');
        expect(await followUp({ clientId: null, sendTo: ['barn'], charge: lateFee })).toMatchObject({ success: true });
        expect(outbox.map((m) => m.to)).toEqual([w.barn.email]);
        expect(textOf(outbox[0])).toContain('Amount Due: $125.00');
    });
});
