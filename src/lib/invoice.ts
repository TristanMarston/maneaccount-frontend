// Single source of truth for what an invoice contains, what is paid and what is due.
// Pure functions only: used by server actions, emails and the dashboard.

export const ADJUST_WINDOW_DAYS = 14;

export type InvoiceItem = {
    kind: 'service' | 'expense' | 'followUp';
    /** Service id or charge id. A service can repeat, so pair it with assignmentId. */
    id: string;
    name: string;
    amount: number;
    paidAt: Date | null;
    assignmentId: string;
    date: Date;
    horse: { id: string; showName: string; barnName: string };
    clientId: string | null;
};

type AssignmentLike = {
    id: string;
    status: string;
    canceledAt?: Date | null;
    canceledServiceIds: string[];
    paidAt?: Date | null;
    assignmentDate: Date;
    services: { id: string; name: string; priceUSD: number }[];
    customCharges?: { id: string; name: string; amount: number; paidAt?: Date | null; isFollowUp?: boolean }[];
    horse: { id: string; showName: string; barnName: string; clientId?: string | null; client?: { id?: string; name: string; email?: string } | null };
};

export const formatMoney = (amount: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);

/** Adds in cents so totals never pick up floating-point noise. */
export const sumAmounts = (items: { amount: number }[]) => items.reduce((cents, item) => cents + Math.round(item.amount * 100), 0) / 100;

export const getLiveServices = <T extends Pick<AssignmentLike, 'services' | 'canceledServiceIds'>>(assignment: T): T['services'] =>
    assignment.services.filter((service) => !assignment.canceledServiceIds.includes(service.id));

/** Denied, canceled, still-pending and emptied horses are never billed. */
export const isBillable = (assignment: Pick<AssignmentLike, 'status' | 'canceledAt' | 'services' | 'canceledServiceIds'>) =>
    !assignment.canceledAt && (assignment.status === 'accepted' || assignment.status === 'completed') && getLiveServices(assignment).length > 0;

/** Work added after a client paid is stored as its own entry, so the same horse on the same day still counts once. */
export const countHorses = (assignments: { horse: { id: string }; assignmentDate: Date }[]) =>
    new Set(assignments.map((a) => `${a.horse.id} ${new Date(a.assignmentDate).getTime()}`)).size;

export function getInvoiceItems(assignments: AssignmentLike[]): InvoiceItem[] {
    return assignments
        .filter(isBillable)
        .sort((a, b) => new Date(a.assignmentDate).getTime() - new Date(b.assignmentDate).getTime())
        .flatMap((assignment) => {
            const shared = {
                assignmentId: assignment.id,
                date: assignment.assignmentDate,
                horse: { id: assignment.horse.id, showName: assignment.horse.showName, barnName: assignment.horse.barnName },
                clientId: assignment.horse.clientId ?? null,
            };
            return [
                ...getLiveServices(assignment).map((service) => ({
                    ...shared,
                    kind: 'service' as const,
                    id: service.id,
                    name: service.name,
                    amount: service.priceUSD,
                    paidAt: assignment.paidAt ?? null,
                })),
                ...(assignment.customCharges ?? []).map((charge) => ({
                    ...shared,
                    kind: charge.isFollowUp ? ('followUp' as const) : ('expense' as const),
                    id: charge.id,
                    name: charge.name,
                    amount: charge.amount,
                    paidAt: charge.paidAt ?? null,
                })),
            ];
        });
}

export function getTotals(items: InvoiceItem[]) {
    return {
        total: sumAmounts(items),
        paid: sumAmounts(items.filter((item) => item.paidAt)),
        due: sumAmounts(items.filter((item) => !item.paidAt)),
        isPaid: items.length > 0 && items.every((item) => item.paidAt),
    };
}

export type ClientBalance = ReturnType<typeof getTotals> & { clientId: string | null; name: string; email: string | null; items: InvoiceItem[] };

/** One entry per client with something billed. Horses without a client are the barn's (clientId null). */
export function getClientBalances(assignments: AssignmentLike[]): ClientBalance[] {
    const groups = new Map<string | null, InvoiceItem[]>();
    for (const item of getInvoiceItems(assignments)) groups.set(item.clientId, [...(groups.get(item.clientId) ?? []), item]);

    return [...groups].map(([clientId, items]) => {
        const client = assignments.find((assignment) => clientId && assignment.horse.clientId === clientId)?.horse.client;
        return { clientId, name: client?.name ?? 'Barn / No Client', email: client?.email || null, items, ...getTotals(items) };
    });
}

export const isJobPaid = (assignments: AssignmentLike[]) => getTotals(getInvoiceItems(assignments)).isPaid;

export type InvoiceHorse = {
    id: string;
    showName: string;
    barnName: string;
    services: { name: string; days: Date[]; amount: number; paid: boolean }[];
    expenses: { name: string; amount: number; paid: boolean }[];
    subtotal: number;
};

/** Groups items the way invoices are read: by horse, then one line per service listing its days. */
export function groupByHorse(items: InvoiceItem[]): InvoiceHorse[] {
    const horses = new Map<string, InvoiceItem[]>();
    for (const item of items) if (item.kind !== 'followUp') horses.set(item.horse.id, [...(horses.get(item.horse.id) ?? []), item]);

    return [...horses.values()]
        .map((horseItems) => {
            const services: InvoiceHorse['services'] = [];
            for (const item of horseItems.filter((i) => i.kind === 'service')) {
                const line = services.find((s) => s.name === item.name && s.paid === !!item.paidAt);
                if (line) {
                    line.days.push(item.date);
                    line.amount = sumAmounts([line, item]);
                } else services.push({ name: item.name, days: [item.date], amount: item.amount, paid: !!item.paidAt });
            }
            return {
                ...horseItems[0].horse,
                services,
                expenses: horseItems.filter((i) => i.kind === 'expense').map(({ name, amount, paidAt }) => ({ name, amount, paid: !!paidAt })),
                subtotal: sumAmounts(horseItems),
            };
        })
        .sort((a, b) => a.showName.localeCompare(b.showName));
}

/** Adjust & Resend is open for 14 days after the invoice was FIRST sent. After that, Follow Up replaces it. */
export function isWithinAdjustWindow(job: { firstInvoiceSentAt?: Date | null; invoiceSentAt?: Date | null }, now: Date = new Date()) {
    const firstSent = job.firstInvoiceSentAt ?? job.invoiceSentAt;
    if (!firstSent) return false;
    return now.getTime() - new Date(firstSent).getTime() <= ADJUST_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}
