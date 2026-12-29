import { prisma } from '@/lib/prisma';
import { sendInvoiceEmail } from '@/lib/email';
import { ClientBalance, getClientBalances, getInvoiceItems, getTotals, groupByHorse, InvoiceItem } from '@/lib/invoice';

/**
 * original:   first invoice
 * updated:    full invoice again, after a change
 * additional: only what is still due, for a client who already paid for the rest
 * reminder:   what is still due, 14+ days after the first invoice
 * correction: a charge was taken off
 */
export type InvoiceEmailKind = 'original' | 'updated' | 'additional' | 'reminder' | 'correction';
export type InvoiceChange = { name: string; amount: number };

export const getInvoiceJob = (jobId: string) =>
    prisma.job.findUnique({
        where: { id: jobId },
        include: {
            show: true,
            braider: { include: { services: true } },
            barn: true,
            assignments: { include: { horse: { include: { client: true } }, services: true, customCharges: true } },
        },
    });
export type InvoiceJob = NonNullable<Awaited<ReturnType<typeof getInvoiceJob>>>;

async function send(
    job: InvoiceJob,
    options: {
        to: string;
        kind: InvoiceEmailKind;
        isClient: boolean;
        items: InvoiceItem[];
        clientName?: string;
        added?: InvoiceChange[];
        removed?: InvoiceChange[];
        thanksMessage?: string;
    },
) {
    const { braider } = job;
    const { items, ...rest } = options;
    const horses = groupByHorse(items);

    const result = await sendInvoiceEmail({
        added: [],
        removed: [],
        thanksMessage: '',
        ...rest,
        braiderName: braider.name || 'Braider',
        showName: job.show.name,
        image: braider.image || '',
        paymentInformation: {
            venmo: braider.venmo && braider.venmoEnabled ? braider.venmo : undefined,
            zelle: braider.zelle && braider.zelle !== 'disabled' ? (braider.zelle === 'email' ? braider.email : braider.phoneNumber) || '' : undefined,
        },
        horses,
        additionalCharges: items.filter((item) => item.kind === 'followUp').map(({ name, amount, paidAt }) => ({ name, amount, paid: !!paidAt })),
        totals: getTotals(items),
    });
    return 'success' in result && result.success ? [] : [options.to];
}

/** The first invoice. Returns the addresses that could not be reached. */
export async function emailOriginalInvoice(job: InvoiceJob, sendTo: 'client' | 'barn' | 'both') {
    const failed: string[] = [];
    const thanksMessage = job.thanksMessage || '';
    if (sendTo !== 'client' && job.barn.email) {
        failed.push(...(await send(job, { to: job.barn.email, kind: 'original', isClient: false, items: getInvoiceItems(job.assignments), thanksMessage })));
    }
    if (sendTo !== 'barn') {
        for (const { email, items } of getClientBalances(job.assignments)) {
            if (email) failed.push(...(await send(job, { to: email, kind: 'original', isClient: true, items, thanksMessage })));
        }
    }
    return failed;
}

/** After Adjust & Resend. Only the recipients the braider picked are emailed. */
export async function emailUpdatedInvoice(job: InvoiceJob, before: ClientBalance[], recipients: string[], removed: (InvoiceChange & { clientId: string | null })[]) {
    const failed: string[] = [];
    const thanksMessage = job.thanksMessage || '';

    if (recipients.includes('barn') && job.barn.email) {
        failed.push(...(await send(job, { to: job.barn.email, kind: 'updated', isClient: false, items: getInvoiceItems(job.assignments), thanksMessage })));
    }

    const balances = getClientBalances(job.assignments);
    for (const clientId of new Set(recipients.filter((id) => id !== 'barn'))) {
        const now = balances.find((balance) => balance.clientId === clientId);
        const previous = before.find((balance) => balance.clientId === clientId);
        const email = now?.email ?? previous?.email;
        if (!email) continue;

        if (now && now.due > 0) {
            const kind = now.paid > 0 ? 'additional' : previous ? 'updated' : 'original';
            const items = kind === 'additional' ? now.items.filter((item) => !item.paidAt) : now.items;
            failed.push(...(await send(job, { to: email, kind, isClient: true, items, thanksMessage })));
        } else if (previous && previous.due > 0) {
            // Everything they still owed was taken off, so tell them not to pay the earlier invoice.
            failed.push(...(await send(job, { to: email, kind: 'correction', isClient: true, items: [], removed: removed.filter((item) => item.clientId === clientId) })));
        }
    }
    return failed;
}

/** After Follow Up. `job` must already include the change. */
export async function emailFollowUp(
    job: InvoiceJob,
    client: { clientId: string | null; name: string; email: string | null },
    sendTo: ('client' | 'barn')[],
    added: InvoiceChange[],
    removed: InvoiceChange[],
) {
    const balance = getClientBalances(job.assignments).find((entry) => entry.clientId === client.clientId);
    const kind = removed.length > 0 ? 'correction' : added.length > 0 && (balance?.paid ?? 0) > 0 ? 'additional' : 'reminder';
    const shared = { kind, items: balance?.items.filter((item) => !item.paidAt) ?? [], added, removed } as const;

    const failed: string[] = [];
    if (sendTo.includes('client') && client.email) failed.push(...(await send(job, { ...shared, to: client.email, isClient: true })));
    if (sendTo.includes('barn') && job.barn.email) {
        failed.push(...(await send(job, { ...shared, to: job.barn.email, isClient: false, clientName: client.clientId ? client.name : undefined })));
    }
    return failed;
}
