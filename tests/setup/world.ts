import type { SubscriptionTier } from '@prisma/client';

export type Mail = { to: string; subject: string; html: string };
export const outbox: Mail[] = [];

let session: { user: { id: string; email: string; name?: string } } | null = null;
export const currentSession = () => session;
export const signInAs = (user: { id: string; email: string | null; name?: string | null } | null) => {
    session = user ? { user: { id: user.id, email: user.email!, name: user.name ?? undefined } } : null;
};

export const db = async () => (await import('@/lib/prisma')).prisma;
export const actions = async () => await import('@/app/actions/jobs');

const DAY = 24 * 60 * 60 * 1000;
/** UTC midnight, `n` days from today: how the app stores calendar dates. */
export const calendarDay = (n: number) => {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) + n * DAY);
};
/** Local noon on the same day: what the date buttons send. */
export const picked = (n: number) => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 12);
};
export const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

/** Visible text of an email, so checks read like what a client sees. */
export const textOf = (mail: Mail | undefined) =>
    (mail?.html ?? '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(style|head)[\s\S]*?<\/\1>/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;|\u00a0/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ');
export const mailTo = (email: string) => outbox.filter((m) => m.to === email);

export async function createWorld({ tier = 'enterprise' as SubscriptionTier } = {}) {
    const prisma = await db();
    await prisma.user.deleteMany();
    outbox.length = 0;

    const user = (name: string, role: 'braider' | 'barn' | 'subcontractor') =>
        prisma.user.create({
            data: {
                name,
                role,
                email: `${name.toLowerCase().replace(/\s/g, '.')}@example.test`,
                emailVerified: new Date(),
                allowedNotifications: ['calendar_invite', 'job_status_change', 'job_request', 'horse_status_change'],
            },
        });

    const braider = await user('Shu Braider', 'braider');
    const barn = await user('Kiri Barn', 'barn');
    const otherBraider = await user('Other Braider', 'braider');
    const otherBarn = await user('Other Barn', 'barn');
    await prisma.user.update({ where: { id: braider.id }, data: { subscriptionTier: tier, venmo: 'https://account.venmo.com/u/shu', venmoEnabled: true } });
    await prisma.connection.create({ data: { senderId: braider.id, receiverId: barn.id, status: 'accepted' } });

    const mane = await prisma.service.create({ data: { userId: braider.id, name: 'Mane', category: 'Braids', priceUSD: 100 } });
    const tail = await prisma.service.create({ data: { userId: braider.id, name: 'Tail', category: 'Braids', priceUSD: 50 } });
    const foreignService = await prisma.service.create({ data: { userId: otherBraider.id, name: 'Foreign', category: 'Braids', priceUSD: 1 } });

    const client = (name: string) => prisma.client.create({ data: { barnId: barn.id, name, email: `${name.toLowerCase()}@example.test` } });
    const amy = await client('Amy');
    const lisa = await client('Lisa');

    const horse = (showName: string, barnName: string, clientId: string, userId = barn.id) => prisma.horse.create({ data: { userId, showName, barnName, clientId } });
    const hal = await horse('Halouet', 'Hal', amy.id);
    const fern = await horse('Fernanda', 'Fern', amy.id);
    const bee = await horse('Beekeeper', 'Bee', lisa.id);
    const otherClient = await prisma.client.create({ data: { barnId: otherBarn.id, name: 'Zed', email: 'zed@example.test' } });
    const foreignHorse = await horse('Stranger', 'Str', otherClient.id, otherBarn.id);

    const show = await prisma.show.create({
        data: { userId: braider.id, name: 'Winter Classic', country: 'USA', state: 'Florida', city: 'Ocala', startDate: calendarDay(-6), endDate: calendarDay(-2) },
    });

    const job = await prisma.job.create({
        data: {
            barnId: barn.id,
            braiderId: braider.id,
            showId: show.id,
            status: 'submitted',
            assignments: {
                create: [
                    {
                        horseId: hal.id,
                        services: { connect: [{ id: mane.id }] },
                        assignmentDate: calendarDay(-5),
                        status: 'accepted',
                        completedServiceIds: [mane.id],
                        completedAt: daysAgo(30),
                    },
                    {
                        horseId: bee.id,
                        services: { connect: [{ id: mane.id }] },
                        assignmentDate: calendarDay(-5),
                        status: 'accepted',
                        completedServiceIds: [mane.id],
                        completedAt: daysAgo(30),
                    },
                ],
            },
        },
        include: { assignments: true },
    });
    const halDay = job.assignments.find((a) => a.horseId === hal.id)!;
    const beeDay = job.assignments.find((a) => a.horseId === bee.id)!;

    signInAs(braider);
    return { prisma, braider, barn, otherBraider, otherBarn, mane, tail, foreignService, amy, lisa, hal, fern, bee, foreignHorse, show, job, halDay, beeDay };
}

export type World = Awaited<ReturnType<typeof createWorld>>;

export const reload = async (w: World) =>
    (await w.prisma.job.findUniqueOrThrow({
        where: { id: w.job.id },
        include: { assignments: { include: { services: true, customCharges: true, horse: { include: { client: true } } }, orderBy: { createdAt: 'asc' } } },
    }))!;

/** Sends the first invoice through the real action, then optionally pretends it happened `n` days ago. */
export async function sendFirstInvoice(w: World, { to = 'both' as 'client' | 'barn' | 'both', ago = 0 } = {}) {
    const { markJobCompleted } = await actions();
    signInAs(w.braider);
    const res = await markJobCompleted(w.job.id, to);
    if (!res.success) throw new Error(res.error);
    if (ago) await w.prisma.job.update({ where: { id: w.job.id }, data: { firstInvoiceSentAt: daysAgo(ago), invoiceSentAt: daysAgo(ago) } });
    outbox.length = 0;
}

export const noChanges = (w: World) => ({
    jobId: w.job.id,
    sendInvoiceTo: [] as string[],
    thanksMessage: '',
    newServices: [] as { horseId: string; serviceIds: string[]; date: Date }[],
    newCharges: [] as { horseId: string; name: string; amount: number }[],
    removedCharges: [] as { id: string }[],
    removedServices: [] as { assignmentId: string; serviceId: string }[],
});
