import { beforeEach, describe, expect, it } from 'vitest';
import { actions, createWorld, mailTo, outbox, sendFirstInvoice, textOf, type World } from '../setup/world';

let w: World;
beforeEach(async () => {
    w = await createWorld();
});

describe('Expenses in the invoice email', () => {
    it('E1 lists every expense by the name the braider typed, one line each', async () => {
        const { addCustomCharge, markJobCompleted } = await actions();
        await addCustomCharge(w.halDay.id, 'Extra yarn & beads', 25);
        await addCustomCharge(w.halDay.id, 'Early call', 50);
        await markJobCompleted(w.job.id, 'both');

        for (const to of [w.amy.email, w.barn.email!]) {
            const text = textOf(mailTo(to)[0]);
            expect(text).toContain('Extra yarn & beads: $25.00');
            expect(text).toContain('Early call: $50.00');
            expect(text).not.toContain('Expenses:');
        }
        expect(textOf(mailTo(w.amy.email)[0])).toContain('Total: $175.00');
    });

    it('E2 keeps two expenses with the same name on separate lines', async () => {
        const { addCustomCharge, markJobCompleted } = await actions();
        await addCustomCharge(w.halDay.id, 'Hay', 10);
        await addCustomCharge(w.halDay.id, 'Hay', 15);
        await markJobCompleted(w.job.id, 'client');
        const text = textOf(mailTo(w.amy.email)[0]);
        expect(text).toContain('Hay: $10.00');
        expect(text).toContain('Hay: $15.00');
    });

    it("E3 never shows one client another client's expenses", async () => {
        const { addCustomCharge, markJobCompleted } = await actions();
        await addCustomCharge(w.halDay.id, 'Secret', 25);
        await markJobCompleted(w.job.id, 'both');
        expect(textOf(mailTo(w.lisa.email)[0])).not.toContain('Secret');
    });

    it('E4 keeps the original recipients and subject for a first invoice', async () => {
        const { markJobCompleted } = await actions();
        await markJobCompleted(w.job.id, 'both');
        expect(outbox.map((m) => m.to).sort()).toEqual([w.amy.email, w.barn.email, w.lisa.email].sort());
        expect(mailTo(w.amy.email)[0].subject).toBe('BRAIDING PAYMENT REQUIRED - Services Completed: Winter Classic');
        expect(mailTo(w.barn.email!)[0].subject).toBe('Services Completed: Winter Classic');
    });

    it('E5 records when the invoice was FIRST sent and never moves it', async () => {
        const { resendInvoice } = await actions();
        await sendFirstInvoice(w, { ago: 5 });
        const before = await w.prisma.job.findUniqueOrThrow({ where: { id: w.job.id } });
        await resendInvoice({ jobId: w.job.id, sendInvoiceTo: [w.amy.id], thanksMessage: '', newServices: [], newCharges: [], removedCharges: [], removedServices: [] });
        const after = await w.prisma.job.findUniqueOrThrow({ where: { id: w.job.id } });
        expect(after.firstInvoiceSentAt).toEqual(before.firstInvoiceSentAt);
        expect(after.invoiceSentAt!.getTime()).toBeGreaterThan(before.invoiceSentAt!.getTime());
    });
});
