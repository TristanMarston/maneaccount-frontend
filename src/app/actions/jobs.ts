'use server';

import { JobStatus, JobAssignment, AssignmentStatus } from '@prisma/client';
import { auth } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { subDays } from 'date-fns';
import { format } from 'date-fns-tz';
import { prisma } from '@/lib/prisma';
import { createNotification } from './notifications';
import { NotificationType } from '@prisma/client';
import { getBraiderUsage } from '@/lib/limits';
import { getEarliestPastShowDate, toCalendarDateUTC } from '@/lib/date-utils';
import { getClientBalances, getInvoiceItems, getLiveServices, isBillable, isWithinAdjustWindow } from '@/lib/invoice';
import { emailFollowUp, emailOriginalInvoice, emailUpdatedInvoice, getInvoiceJob, InvoiceChange } from '@/lib/invoice-emails';

type NewService = { horseId: string; serviceIds: string[]; date: Date };

/** Thrown inside an action to show the person a specific message. */
class RuleError extends Error {}
type ActionResult = { success: true; error?: undefined; failedEmails?: string[] } | { success?: undefined; error: string };
const toError = (error: unknown, fallback: string): ActionResult => {
    if (error instanceof RuleError) return { error: error.message };
    console.error(`${fallback}:`, error);
    return { error: fallback };
};

const cleanCharge = (charge: { name: string; amount: number }) => {
    const name = charge.name.trim();
    const amount = Math.round(charge.amount * 100) / 100;
    if (!name) throw new RuleError('Enter a name for the expense');
    if (!Number.isFinite(amount) || amount <= 0) throw new RuleError('Enter an amount above $0');
    return { name, amount };
};

/** Only the barn's own horses, the braider's own services and days within the show can go on a job. */
async function checkNewServices(job: { barnId: string; braiderId: string; show: { startDate: Date; endDate: Date } }, additions: NewService[]) {
    const horseIds = [...new Set(additions.map((a) => a.horseId))];
    const serviceIds = [...new Set(additions.flatMap((a) => a.serviceIds))];
    const [horses, services] = await Promise.all([
        prisma.horse.findMany({ where: { id: { in: horseIds }, userId: job.barnId } }),
        prisma.service.count({ where: { id: { in: serviceIds }, userId: job.braiderId } }),
    ]);
    if (horses.length !== horseIds.length) throw new RuleError("That horse isn't on this barn's list");
    if (services !== serviceIds.length) throw new RuleError("That service isn't on this braider's list");

    return additions.map((a) => {
        const date = toCalendarDateUTC(a.date);
        if (a.serviceIds.length === 0) throw new RuleError('Choose at least one service');
        if (date < job.show.startDate || date > job.show.endDate) throw new RuleError("Choose a day within the show's dates");
        return { horse: horses.find((h) => h.id === a.horseId)!, serviceIds: [...new Set(a.serviceIds)], date };
    });
}

export async function createJob(data: { braiderId: string; showId: string; assignments: { horseId: string; serviceIds: string[]; date: Date }[] }, timezoneOffset: number = 0) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const barn = await prisma.user.findUnique({ where: { id: session.user.id } });
        if (!barn) return { error: 'User not found' };

        if (!data.braiderId || !data.showId) {
            return { error: 'Missing required fields' };
        }

        const job = await prisma.job.create({
            data: {
                barnId: barn.id,
                braiderId: data.braiderId,
                showId: data.showId,
                status: 'editing',
                assignments: {
                    create: data.assignments.map((assignment) => ({
                        horse: { connect: { id: assignment.horseId } },
                        services: {
                            connect: assignment.serviceIds.map((id) => ({ id })),
                        },
                        assignmentDate: toCalendarDateUTC(assignment.date),
                    })),
                },
            },
            include: { show: true },
        });

        revalidatePath('/dashboard');
        return { success: true, jobId: job.id };
    } catch (error) {
        console.error('Create job error:', error);
        return { error: 'Failed to create job draft' };
    }
}

export async function updateJobDraft(jobId: string, assignments: { horseId: string; serviceIds: string[]; date: Date }[]) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
            include: { barn: true },
        });

        if (!job) return { error: 'Job not found' };
        if (job.status !== 'editing') return { error: 'Cannot edit submitted job' };
        if (job.barn.email !== session.user.email) return { error: 'Unauthorized' };

        await prisma.job.update({
            where: { id: jobId },
            data: {
                assignments: {
                    deleteMany: {},
                    create: assignments.map((assignment) => ({
                        horse: { connect: { id: assignment.horseId } },
                        services: {
                            connect: assignment.serviceIds.map((id) => ({ id })),
                        },
                        assignmentDate: toCalendarDateUTC(assignment.date),
                    })),
                },
            },
        });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Update job draft error:', error);
        return { error: 'Failed to update job draft' };
    }
}

export async function submitJob(jobId: string, timezoneOffset: number = 0) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
            include: {
                barn: true,
                braider: true,
                show: true,
                assignments: true,
            },
        });

        if (!job) return { error: 'Job not found' };

        const { count, limit, period } = await getBraiderUsage(job.braiderId, job.braider.subscriptionTier, new Date());
        const newHorsesCount = job.assignments.length;

        if (period !== 'unlimited' && count + newHorsesCount > limit) {
            await createNotification(
                job.braiderId,
                NotificationType.limit_exceeded,
                `${job.barn.name}'s service request was denied because it exceeds your ${period === 'week' ? 'weekly ' : period === 'day' ? 'daily ' : ''}limit`,
                null,
                job.barn.id,
            );
            return { error: `Request exceeds braider's limit of ${limit} horses per ${period}. Sorry!` };
        }

        await prisma.job.update({
            where: { id: jobId },
            data: { status: 'submitted' },
        });

        await createNotification(job.braiderId, NotificationType.job_request, `${job.barn.name} requested work for ${job.show.name}`, job.id, job.barn.id);

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Submit job error:', error);
        return { error: 'Failed to submit job' };
    }
}

export async function getJobs(userId: string, role: string) {
    if (!userId) return [];

    try {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) return [];

        let whereClause: any = {};
        if (role === 'barn') whereClause = { barnId: user.id };
        else if (role === 'braider') whereClause = { braiderId: user.id, status: { in: ['submitted', 'completed', 'reviewing'] } };
        else if (role === 'subcontractor') whereClause = { subcontractors: { some: { id: user.id } }, status: { in: ['submitted', 'completed', 'reviewing'] } };
        else return [];

        const jobs = await prisma.job.findMany({
            where: whereClause,
            include: {
                barn: true,
                braider: {
                    include: {
                        services: true,
                    },
                },
                subcontractors: true,
                show: {
                    include: {
                        invites: true,
                    },
                },
                assignments: {
                    include: {
                        horse: {
                            include: {
                                client: true,
                            },
                        },
                        job: {
                            include: {
                                barn: true,
                            },
                        },
                        services: true,
                        subcontractor: true,
                        customCharges: true,
                    },
                },
                notes: {
                    include: { author: true },
                    orderBy: { createdAt: 'desc' },
                },
            },
            orderBy: { createdAt: 'desc' },
        });
        return jobs;
    } catch (error) {
        console.error('Get jobs error:', error);
        return [];
    }
}

export async function updateAssignmentStatus(assignmentId: string, status: AssignmentStatus) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const {
            job: originalJob,
            horse,
            assignmentDate,
        } = await prisma.jobAssignment.update({
            where: { id: assignmentId },
            data: { status },
            include: { job: { include: { braider: true, show: true } }, horse: true },
        });

        if (originalJob) {
            await createNotification(
                originalJob.barnId,
                NotificationType.horse_status_change,
                status === 'accepted'
                    ? `${originalJob.braider.name} accepted ${horse.barnName} for ${format(assignmentDate, 'EEE do', { timeZone: 'UTC' })} for ${originalJob.show.name}`
                    : `${originalJob.braider.name} declined ${horse.barnName} for ${format(assignmentDate, 'EEE do', { timeZone: 'UTC' })} for ${originalJob.show.name}`,
                null,
                originalJob.braiderId,
                null,
            );
        }

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Update assignment error:', error);
        return { error: 'Failed to update assignment' };
    }
}

export async function acceptAllPendingAssignments(assignmentIds: string[], jobId?: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        await prisma.jobAssignment.updateMany({
            where: { id: { in: assignmentIds } },
            data: { status: 'accepted' },
        });

        if (assignmentIds.length > 0 && jobId) {
            const originalJob = await prisma.job.findFirst({ where: { id: jobId }, include: { show: true, braider: true } });
            if (originalJob)
                await createNotification(
                    originalJob.barnId,
                    NotificationType.horse_status_change,
                    `${originalJob.braider.name} accepted ${assignmentIds.length} horse${assignmentIds.length !== 1 ? 's' : ''} for ${originalJob.show.name}`,
                    null,
                    originalJob.braiderId,
                    null,
                );
        }

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Update assignment error:', error);
        return { error: 'Failed to update assignment' };
    }
}

export async function toggleServiceCompletion(assignmentId: string, serviceId: string, timezoneOffset: number = 0, whoCompleted: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const assignment = await prisma.jobAssignment.findUnique({
            where: { id: assignmentId },
            include: { services: true, job: { include: { braider: true } } },
        });
        if (!assignment) return { error: 'Assignment not found' };

        let successMessage = '';
        let completedServiceIds = assignment.completedServiceIds || [];
        if (completedServiceIds.includes(serviceId)) {
            completedServiceIds = completedServiceIds.filter((id) => id !== serviceId);
            successMessage = 'Marked as incomplete';
        } else {
            completedServiceIds.push(serviceId);
            successMessage = 'Marked as complete';
        }

        const isComplete =
            assignment.services.filter((s) => !assignment.canceledServiceIds.includes(s.id)).length ===
                [...new Set(completedServiceIds.filter((id) => !assignment.canceledServiceIds.includes(id)))].length && completedServiceIds.length > 0;

        if (isComplete) {
            const { count, limit, period } = await getBraiderUsage(assignment.job.braiderId, assignment.job.braider.subscriptionTier, new Date());
            const newCount = successMessage === 'Marked as incomplete' ? count - 1 : successMessage === 'Marked as complete' ? count + 1 : count;

            if (period !== 'unlimited') {
                if (newCount === 48) {
                    await createNotification(
                        assignment.job.braiderId,
                        NotificationType.limit_approaching,
                        `${whoCompleted === 'braider' ? 'You have' : whoCompleted === 'subcontractor' ? 'Your braider has' : 'You have'} serviced ${newCount} horses out of ${whoCompleted === 'braider' ? 'your' : whoCompleted === 'subcontractor' ? 'their' : 'your'} ${limit} ${period === 'week' ? 'weekly' : period === 'day' ? 'daily' : 'weekly'} limit.`,
                        null,
                        null,
                        null,
                    );
                } else if (newCount > 50) {
                    return {
                        error: `${whoCompleted === 'braider' ? 'You have' : whoCompleted === 'subcontractor' ? 'Your braider has' : 'You have'} reached ${whoCompleted === 'braider' ? 'your' : whoCompleted === 'subcontractor' ? 'their' : 'your'} limit of 50 horses per ${period === 'week' ? 'week' : 'day'}.`,
                    };
                }
            }
        }

        const assignmentInfo = await prisma.jobAssignment.update({
            where: { id: assignmentId },
            data: {
                completedServiceIds,
                completedAt: isComplete ? new Date() : null,
            },
            include: { subcontractor: true, job: { include: { show: true } }, horse: true },
        });

        if (whoCompleted === 'subcontractor' && isComplete) {
            const { subcontractor, job: originalJob, horse, assignmentDate } = assignmentInfo;
            if (subcontractor) {
                await createNotification(
                    originalJob.braiderId,
                    NotificationType.horse_sub_completed,
                    `${subcontractor.name} has finished servicing ${horse.barnName} for ${format(assignmentDate, 'EEE do', { timeZone: 'UTC' })} for ${originalJob.show.name}`,
                    null,
                    subcontractor.id,
                );
            }
        }

        revalidatePath('/dashboard');
        return { success: true, message: successMessage };
    } catch (error) {
        console.error('Toggle completion error:', error);
        return { error: 'Failed to update service completion' };
    }
}
export async function addNote(jobId: string, content: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const user = await prisma.user.findUnique({ where: { id: session.user.id } });
        if (!user) return { error: 'User not found' };

        const note = await prisma.note.create({
            data: {
                jobId,
                authorId: user.id,
                content,
            },
            include: { job: { include: { braider: true, barn: true, subcontractors: true } } },
        });

        const job = await prisma.job.findUnique({ where: { id: jobId }, include: { show: true } });
        const participants = [note.job.braiderId, note.job.barnId, ...note.job.subcontractors.map((s) => s.id)].filter((id) => id && id !== user.id);
        for (const participantId of participants) {
            await createNotification(participantId!, NotificationType.new_message, `New message from ${user.name} ${job ? `on ${job.show.name} job` : ''}`, note.id, user.id);
        }

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Add note error:', error);
        return { error: 'Failed to add note' };
    }
}

export async function markJobReview(jobId: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        await prisma.job.update({
            where: { id: jobId },
            data: { status: 'reviewing' },
        });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Mark review error:', error);
        return { error: 'Failed to mark job as review' };
    }
}

export async function revertJobReview(jobId: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({ where: { id: jobId } });
        if (!job) return { error: 'No job found with that id' };
        if (job.status !== 'reviewing') return { error: 'Job not in review process' };

        await prisma.job.update({
            where: { id: jobId },
            data: { status: 'submitted' },
        });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Mark review error:', error);
        return { error: 'Failed to mark job as review' };
    }
}

export async function markJobCompleted(jobId: string, sendInvoiceTo: 'client' | 'barn' | 'both', thanksMessage?: string): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const existing = await prisma.job.findUnique({ where: { id: jobId } });
        if (!existing || existing.braiderId !== session.user.id) return { error: 'Job not found' };

        const now = new Date();
        await prisma.job.update({
            where: { id: jobId },
            data: {
                status: 'completed',
                invoiceSentAt: now,
                firstInvoiceSentAt: existing.firstInvoiceSentAt ?? now,
                sentTo: sendInvoiceTo === 'both' ? ['barn', 'client'] : [sendInvoiceTo],
                ...(thanksMessage ? { thanksMessage } : {}),
            },
        });

        const job = (await getInvoiceJob(jobId))!;
        await createNotification(
            job.barnId,
            NotificationType.job_completed,
            `Job completed by ${job.braider.name}. ${describeRecipients(sendInvoiceTo)}`,
            job.id,
            job.braiderId,
            job.braider.image,
        );
        const failedEmails = await emailOriginalInvoice(job, sendInvoiceTo);

        revalidatePath('/dashboard');
        return { success: true, failedEmails };
    } catch (error) {
        return toError(error, 'Failed to mark job as completed');
    }
}

const describeRecipients = (sentTo: 'client' | 'barn' | 'both') =>
    ({
        client: 'Client(s) have received the invoice, but the barn did not.',
        barn: 'The barn has received the invoice, but the client(s) did not.',
        both: 'The barn and client(s) have received the invoice',
    })[sentTo];

/**
 * Adjust & Resend. Everything is checked before anything is saved, and it saves together or not at all.
 * Additions to something already paid stay unpaid on their own, so nobody is billed twice.
 */
export async function resendInvoice(options: {
    jobId: string;
    sendInvoiceTo: ('barn' | string)[];
    thanksMessage: string;
    newServices: NewService[];
    newCharges: { horseId: string; name: string; amount: number }[];
    removedCharges: { id: string }[];
    removedServices: { assignmentId: string; serviceId: string }[];
}): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    const { jobId, sendInvoiceTo, thanksMessage } = options;

    try {
        const job = await getInvoiceJob(jobId);
        if (!job || job.braiderId !== session.user.id || !job.invoiceSentAt) return { error: 'Invoice not found' };
        if (!isWithinAdjustWindow(job)) return { error: 'Invoices can only be adjusted for 14 days after they are first sent. Use Follow Up instead.' };
        if (sendInvoiceTo.length === 0) return { error: 'Choose who should get the invoice' };

        const before = getClientBalances(job.assignments);
        const items = getInvoiceItems(job.assignments);
        const additions = await checkNewServices(job, options.newServices);
        const newCharges = options.newCharges.map((charge) => ({ ...cleanCharge(charge), horseId: charge.horseId }));

        const removed = [
            ...options.removedServices.map(({ assignmentId, serviceId }) => items.find((i) => i.kind === 'service' && i.assignmentId === assignmentId && i.id === serviceId)),
            ...options.removedCharges.map(({ id }) => items.find((i) => i.kind !== 'service' && i.id === id)),
        ].map((item) => {
            if (!item) throw new RuleError('Something you removed is no longer on this invoice. Refresh and try again.');
            if (item.paidAt) throw new RuleError(`${item.name} has already been paid for, so it can't be removed`);
            return item;
        });

        const now = new Date();
        await prisma.$transaction(async (tx) => {
            for (const item of removed.filter((i) => i.kind === 'service')) {
                await tx.jobAssignment.update({ where: { id: item.assignmentId }, data: { canceledServiceIds: { push: item.id } } });
            }
            await tx.customCharge.deleteMany({ where: { id: { in: removed.filter((i) => i.kind !== 'service').map((i) => i.id) } } });

            const getRows = () => tx.jobAssignment.findMany({ where: { jobId }, include: { services: true, customCharges: true, horse: true } });

            for (const { horse, serviceIds, date } of additions) {
                const sameDay = (await getRows()).filter((a) => isBillable(a) && a.horseId === horse.id && a.assignmentDate.getTime() === date.getTime());
                const billed = sameDay.flatMap(getLiveServices).find((service) => serviceIds.includes(service.id));
                if (billed) throw new RuleError(`${billed.name} is already on the invoice for ${horse.barnName} that day`);

                const unpaid = sameDay.find((a) => !a.paidAt);
                if (unpaid) {
                    await tx.jobAssignment.update({
                        where: { id: unpaid.id },
                        data: {
                            services: { connect: serviceIds.map((id) => ({ id })) },
                            canceledServiceIds: unpaid.canceledServiceIds.filter((id) => !serviceIds.includes(id)),
                            completedServiceIds: [...new Set([...unpaid.completedServiceIds, ...serviceIds])],
                        },
                    });
                } else {
                    await tx.jobAssignment.create({
                        data: {
                            jobId,
                            horseId: horse.id,
                            assignmentDate: date,
                            status: 'accepted',
                            addedByBraider: true,
                            services: { connect: serviceIds.map((id) => ({ id })) },
                            completedServiceIds: serviceIds,
                            // Counts toward the plan's current cycle, unless this horse and day already did.
                            completedAt: sameDay.length > 0 ? null : now,
                        },
                    });
                }
            }

            const rows = await getRows();
            for (const { horseId, name, amount } of newCharges) {
                const options = rows.filter((a) => isBillable(a) && a.horseId === horseId);
                const target = options.find((a) => !a.paidAt) ?? options[0];
                if (!target) throw new RuleError(`"${name}" needs a horse that's on the invoice`);
                await tx.customCharge.create({ data: { assignmentId: target.id, name, amount } });
            }

            for (const row of rows.filter((a) => removed.some((item) => item.assignmentId === a.id) && getLiveServices(a).length === 0)) {
                if (row.customCharges.length > 0) {
                    const other = rows.find((a) => isBillable(a) && a.horseId === row.horseId);
                    if (!other) throw new RuleError(`Remove ${row.horse.barnName}'s expenses too, or keep at least one service`);
                    await tx.customCharge.updateMany({ where: { assignmentId: row.id }, data: { assignmentId: other.id } });
                }
                await tx.jobAssignment.update({ where: { id: row.id }, data: { status: 'canceled', canceledAt: now } });
            }

            await tx.job.update({ where: { id: jobId }, data: { status: 'completed', invoiceSentAt: now, thanksMessage } });
        });

        const updated = (await getInvoiceJob(jobId))!;
        const sentTo = !sendInvoiceTo.includes('barn') ? 'client' : sendInvoiceTo.length === 1 ? 'barn' : 'both';
        await createNotification(
            job.barnId,
            NotificationType.job_completed,
            `Invoice updated by ${job.braider.name}. ${describeRecipients(sentTo)}`,
            job.id,
            job.braiderId,
            job.braider.image,
        );
        const failedEmails = await emailUpdatedInvoice(updated, before, sendInvoiceTo, removed);

        revalidatePath('/dashboard');
        return { success: true, failedEmails };
    } catch (error) {
        return toError(error, 'Failed to resend invoice');
    }
}

/** Follow Up: replaces Adjust & Resend after 14 days. A reminder for one client, plus late charges. */
export async function sendFollowUp(options: {
    jobId: string;
    clientId: string | null;
    sendTo: ('client' | 'barn')[];
    charge: { name: string; amount: number } | null;
    removedChargeIds: string[];
}): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    const { jobId, clientId, sendTo, removedChargeIds } = options;

    try {
        const job = await getInvoiceJob(jobId);
        if (!job || job.braiderId !== session.user.id || !job.invoiceSentAt) return { error: 'Invoice not found' };
        if (isWithinAdjustWindow(job)) return { error: 'This invoice can still be changed with Adjust & Resend' };

        const client = getClientBalances(job.assignments).find((balance) => balance.clientId === clientId);
        if (!client) return { error: 'That client has nothing on this invoice' };
        if (sendTo.length === 0) return { error: 'Choose who should get the follow-up' };
        if (sendTo.includes('client') && !client.email) return { error: `${client.name} has no email address` };

        const charge = options.charge ? cleanCharge(options.charge) : null;
        const removed: InvoiceChange[] = removedChargeIds.map((id) => {
            const item = client.items.find((i) => i.kind === 'followUp' && i.id === id);
            if (!item) throw new RuleError('Only charges added in Follow Up can be removed here');
            if (item.paidAt) throw new RuleError(`${item.name} has already been paid for, so it can't be removed`);
            return { name: item.name, amount: item.amount };
        });
        if (client.due === 0 && !charge) return { error: `${client.name} has already paid. Add a charge to send a follow-up.` };

        await prisma.$transaction([
            prisma.customCharge.deleteMany({ where: { id: { in: removedChargeIds } } }),
            // Charges live on an assignment, so any of the client's rows can hold one. isFollowUp keeps it out of the horse's total.
            ...(charge ? [prisma.customCharge.create({ data: { ...charge, assignmentId: client.items[0].assignmentId, isFollowUp: true } })] : []),
        ]);

        const updated = (await getInvoiceJob(jobId))!;
        if (charge || removed.length > 0 || sendTo.includes('barn')) {
            const changes = [charge ? `added ${charge.name}` : '', ...removed.map((item) => `removed ${item.name}`)].filter(Boolean).join(' and ');
            await createNotification(
                job.barnId,
                NotificationType.job_completed,
                changes
                    ? `${job.braider.name} ${changes} for ${client.name} at ${job.show.name}`
                    : `${job.braider.name} sent a payment reminder for ${client.name} at ${job.show.name}`,
                job.id,
                job.braiderId,
                job.braider.image,
            );
        }
        const failedEmails = await emailFollowUp(updated, client, sendTo, charge ? [charge] : [], removed);

        revalidatePath('/dashboard');
        return { success: true, failedEmails };
    } catch (error) {
        return toError(error, 'Failed to send follow-up');
    }
}

export async function addCustomCharge(assignmentId: string, name: string, amount: number): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const assignment = await prisma.jobAssignment.findUnique({ where: { id: assignmentId }, include: { job: true } });
        if (!assignment || assignment.job.braiderId !== session.user.id) return { error: 'Horse not found' };
        if (assignment.job.invoiceSentAt) return { error: 'This invoice was already sent. Change it from the Invoices page.' };

        await prisma.customCharge.create({ data: { assignmentId, ...cleanCharge({ name, amount }) } });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        return toError(error, 'Failed to add custom charge');
    }
}

export async function removeCustomCharge(chargeId: string): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const charge = await prisma.customCharge.findUnique({ where: { id: chargeId }, include: { assignment: { include: { job: true } } } });
        if (!charge || charge.assignment.job.braiderId !== session.user.id) return { error: 'Expense not found' };
        if (charge.assignment.job.invoiceSentAt) return { error: 'This invoice was already sent. Change it from the Invoices page.' };

        await prisma.customCharge.delete({ where: { id: chargeId } });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        return toError(error, 'Failed to remove custom charge');
    }
}

/** Adds horses before the invoice is sent. A braider's additions are accepted straight away; a barn's wait for the braider. */
export async function addAssignmentsToJob(jobId: string, assignments: NewService[]): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
            include: { barn: true, braider: true, show: true, assignments: true },
        });

        const isBraider = job?.braiderId === session.user.id;
        if (!job || (!isBraider && job.barnId !== session.user.id)) return { error: 'Job not found' };
        if (job.status === 'completed' || job.invoiceSentAt) {
            return {
                error: isBraider
                    ? 'This invoice was already sent. Add horses with Adjust & Resend on the Invoices page.'
                    : 'This invoice was already sent. Ask your braider to add the horse.',
            };
        }
        if (isBraider && job.status === 'editing') return { error: "The barn hasn't sent this request yet" };
        if (isBraider && job.status === 'reviewing') return { error: 'This invoice is under review. Revert the review to add horses.' };
        if (assignments.length === 0) return { error: 'Choose at least one horse' };

        const additions = await checkNewServices(job, assignments);
        const taken = new Set(
            job.assignments.filter((a) => !a.canceledAt && a.status !== 'denied' && a.status !== 'canceled').map((a) => `${a.horseId} ${a.assignmentDate.getTime()}`),
        );
        for (const { horse, date } of additions) {
            const key = `${horse.id} ${date.getTime()}`;
            if (taken.has(key)) return { error: `${horse.barnName} is already on this job that day. Edit the horse to add a service.` };
            taken.add(key);
        }

        const { count, limit, period } = await getBraiderUsage(job.braiderId, job.braider.subscriptionTier, new Date());
        if (period !== 'unlimited' && count + additions.length > limit) {
            if (isBraider) return { error: `This goes over your limit of ${limit} horses per ${period}.` };
            await createNotification(
                job.braiderId,
                NotificationType.limit_exceeded,
                `${job.barn.name}'s service request was denied because it exceeds your ${period === 'week' ? 'weekly ' : period === 'day' ? 'daily ' : ''}limit`,
                null,
                job.barn.id,
            );
            return { error: `Request exceeds braider's limit of ${limit} horses per ${period}. Sorry!` };
        }

        await prisma.$transaction(
            additions.map(({ horse, serviceIds, date }) =>
                prisma.jobAssignment.create({
                    data: {
                        jobId,
                        horseId: horse.id,
                        assignmentDate: date,
                        status: isBraider ? 'accepted' : 'pending',
                        addedByBraider: isBraider,
                        services: { connect: serviceIds.map((id) => ({ id })) },
                    },
                }),
            ),
        );

        const [author, recipientId] = isBraider ? [job.braider, job.barnId] : [job.barn, job.braiderId];
        await createNotification(
            recipientId,
            NotificationType.job_status_change,
            `${author.name} added ${additions.length} horse${additions.length === 1 ? '' : 's'} to ${job.show.name}`,
            job.id,
            author.id,
            author.image,
        );

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        return toError(error, 'Failed to add assignments');
    }
}

/** The barn's horses, for the barn or the braider on this job. Everyone else gets an empty list. */
export async function getHorsesForJob(jobId: string) {
    const session = await auth();
    if (!session?.user?.id) return [];

    try {
        const job = await prisma.job.findUnique({ where: { id: jobId } });
        if (!job || (job.barnId !== session.user.id && job.braiderId !== session.user.id)) return [];
        return await prisma.horse.findMany({ where: { userId: job.barnId }, include: { client: true }, orderBy: { showName: 'asc' } });
    } catch (error) {
        console.error('Get horses for job error:', error);
        return [];
    }
}

export async function getBraiderData(braiderId: string) {
    try {
        const braider = await prisma.user.findUnique({
            where: { id: braiderId },
            include: {
                shows: {
                    where: { endDate: { gte: getEarliestPastShowDate() } },
                    orderBy: { startDate: 'asc' },
                },
                services: true,
                braiderJobs: { include: { barn: true } },
            },
        });

        return braider;
    } catch (error) {
        return null;
    }
}

export async function getUserById(id: string) {
    const session = await auth();
    if (!session?.user?.id) return null;

    return await prisma.user.findUnique({
        where: { id },
        select: {
            name: true,
            email: true,
            image: true,
            emailVerified: true,
            publicID: true,
            role: true,
            phoneNumber: true,
            venmo: true,
            zelle: true,
            venmoEnabled: true,
            thanksMessage: true,
            allowedNotifications: true,
            autoSendInvoiceTo: true,
        },
    });
}

export async function cancelJob(jobId: string, role: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const deletedJob = await prisma.job.delete({
            where: { id: jobId },
            include: { barn: true, braider: true, show: true },
        });

        if (role === 'braider' || role === 'barn') {
            await createNotification(
                role === 'braider' ? deletedJob.barnId : deletedJob.braiderId,
                NotificationType.job_status_change,
                `${role === 'braider' ? deletedJob.braider.name : deletedJob.barn.name} canceled the job at ${deletedJob.show.name}`,
                deletedJob.id,
                role === 'braider' ? deletedJob.braiderId : deletedJob.barnId,
            );
        }

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Cancel job error:', error);
        return { error: 'Failed to cancel job' };
    }
}

export async function deleteJob(jobId: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        await prisma.job.delete({ where: { id: jobId } });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Delete job error:', error);
        return { error: 'Failed to delete job' };
    }
}

export async function assignSubcontractorToAssignment(assignmentId: string, subcontractorId: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };
    if (subcontractorId.length === 0) return { error: 'Empty subcontractor id' };

    try {
        const currentAssignment = await prisma.jobAssignment.findUnique({
            where: { id: assignmentId },
            select: { subcontractorId: true, jobId: true },
        });

        const previousSubcontractorId = currentAssignment?.subcontractorId || '';

        if (subcontractorId === 'myself-assignment' && currentAssignment) {
            await prisma.jobAssignment.update({
                where: { id: assignmentId },
                data: { subcontractorId: null, subcontractorStatus: 'braider_control' },
            });

            const remainingCount = await prisma.jobAssignment.count({
                where: {
                    jobId: currentAssignment.jobId,
                    subcontractorId: previousSubcontractorId,
                },
            });

            if (remainingCount === 0) {
                await prisma.job.update({
                    where: { id: currentAssignment.jobId },
                    data: { subcontractors: { disconnect: { id: previousSubcontractorId } } },
                });
            }

            revalidatePath('/dashboard');
            return { success: true };
        } else {
            const assignment = await prisma.jobAssignment.update({
                where: { id: assignmentId },
                data: { subcontractorId: subcontractorId, subcontractorStatus: 'pending' },
                include: { job: { include: { braider: true, subcontractors: true } } },
            });

            await prisma.job.update({
                where: { id: assignment.jobId },
                data: { subcontractors: { connect: { id: subcontractorId } } },
            });
            await createNotification(
                subcontractorId,
                NotificationType.job_request,
                `${assignment.job.braider.name} assigned you a horse`,
                assignment.jobId,
                assignment.job.braiderId,
            );

            if (previousSubcontractorId && previousSubcontractorId !== subcontractorId) {
                const remainingCount = await prisma.jobAssignment.count({
                    where: {
                        jobId: assignment.jobId,
                        subcontractorId: previousSubcontractorId,
                    },
                });

                if (remainingCount === 0) {
                    await prisma.job.update({
                        where: { id: assignment.jobId },
                        data: { subcontractors: { disconnect: { id: previousSubcontractorId } } },
                    });
                }
            }

            revalidatePath('/dashboard');
            return { success: true };
        }
    } catch (error) {
        console.error('Assign sub error:', error);
        return { error: 'Failed to assign subcontractor' };
    }
}

export async function respondToSubcontractorAssignment(status: 'accepted' | 'denied' | 'restore', assignmentId: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const data: any = { subcontractorStatus: status === 'accepted' ? 'delegated' : status === 'denied' ? 'redirected' : status === 'restore' ? 'delegated' : 'delegated' };
        if (status === 'denied') data.subcontractorId = null;

        const assignment = await prisma.jobAssignment.update({
            where: { id: assignmentId },
            data,
            include: { job: { include: { braider: true, show: true } }, horse: true },
        });

        let disconnected = false;

        if (status === 'denied') {
            const user = await prisma.user.findUnique({ where: { id: session.user.id } });

            if (user) {
                const remainingCount = await prisma.jobAssignment.count({
                    where: {
                        jobId: assignment.jobId,
                        subcontractorId: user.id,
                    },
                });

                if (remainingCount === 0) {
                    await prisma.job.update({
                        where: { id: assignment.jobId },
                        data: { subcontractors: { disconnect: { id: user.id } } },
                    });
                    disconnected = true;
                }

                await createNotification(
                    assignment.job.braiderId,
                    NotificationType.horse_sub_completed,
                    `${user.name}, your subcontractor, has declined servicing ${assignment.horse.barnName} in ${assignment.job.show.name}`,
                    null,
                    user.id,
                );
            }
        }

        revalidatePath('/dashboard');
        return { success: true, disconnected };
    } catch (error) {
        console.error('Subcontractor response error:', error);
        return { error: 'Failed to respond' };
    }
}

export async function cancelAssignment(assignmentId: string, barn: boolean) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const assignment = await prisma.jobAssignment.findUnique({ where: { id: assignmentId }, include: { services: true } });
        if (!assignment) return { error: 'Assignment not found' };

        const isRestoring = assignment.status === 'denied' || assignment.status === 'canceled' || !!assignment.canceledAt;

        const data: any = {};
        if (isRestoring) {
            data.status = 'accepted';
            data.canceledAt = null;
            data.canceledServiceIds = [];
        } else {
            data.status = 'canceled';
            data.canceledAt = new Date();
            data.completedServiceIds = [];
            data.completedAt = null;
        }

        const {
            job: originalJob,
            horse,
            assignmentDate,
        } = await prisma.jobAssignment.update({
            where: { id: assignmentId },
            data,
            include: { job: { include: { braider: true, show: true } }, horse: true },
        });

        if (isRestoring) {
            await createNotification(
                originalJob.barnId,
                NotificationType.horse_status_change,
                `${originalJob.braider.name} reinstated ${horse.barnName} as a service for ${format(assignmentDate, 'EEE do', { timeZone: 'UTC' })} for ${originalJob.show.name}`,
                null,
                originalJob.braiderId,
                null,
            );
        }

        revalidatePath('/dashboard');
        return { success: true, message: isRestoring ? 'Restored horse to job' : 'Removed horse from job' };
    } catch (error) {
        console.error('Cancel assignment error:', error);
        return { error: 'Failed to update assignment' };
    }
}

export async function cancelAssignmentService(assignmentId: string, serviceId: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const assignment = await prisma.jobAssignment.findUnique({
            where: { id: assignmentId },
            include: { services: true },
        });
        if (!assignment) return { error: 'Assignment not found' };

        let canceledServiceIds = assignment.canceledServiceIds || [];
        let message = '';

        if (canceledServiceIds.includes(serviceId)) {
            // Restore
            canceledServiceIds = canceledServiceIds.filter((id) => id !== serviceId);
            message = 'Service restored';
        } else {
            canceledServiceIds.push(serviceId);

            let completedServiceIds = assignment.completedServiceIds;
            if (completedServiceIds.includes(serviceId)) {
                completedServiceIds = completedServiceIds.filter((id) => id !== serviceId);
                await prisma.jobAssignment.update({
                    where: { id: assignmentId },
                    data: { completedServiceIds },
                });
            }
            message = 'Service canceled';
        }

        const isComplete =
            assignment.services.filter((s) => !canceledServiceIds.includes(s.id)).length ===
                [...new Set(assignment.completedServiceIds.filter((id) => !canceledServiceIds.includes(id)))].length && assignment.completedServiceIds.length > 0;

        const isCanceled = assignment.services.filter((s) => !canceledServiceIds.includes(s.id)).length === 0;

        const data: any = {};
        data.canceledServiceIds = canceledServiceIds;
        if (isComplete) data.completedAt = new Date();
        if (isCanceled) {
            data.canceledAt = new Date();
            data.status = 'canceled';
        }

        await prisma.jobAssignment.update({
            where: { id: assignmentId },
            data,
        });

        revalidatePath('/dashboard');
        return { success: true, message };
    } catch (error) {
        console.error('Cancel service error:', error);
        return { error: 'Failed to update service' };
    }
}
export async function getBraiderUsageAction(userId: string, timezoneOffset: number = 0) {
    if (!userId) return null;
    try {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) return null;

        const { count, limit, period } = await getBraiderUsage(user.id, user.subscriptionTier, new Date());
        return { count, limit, period };
    } catch (error) {
        console.error('Get braider usage error:', error);
        return null;
    }
}

/**
 * Marking paid only stamps what is still unpaid, so earlier payment dates survive.
 * Unmarking undoes the most recent payment only.
 */
export async function markClientPaid(jobId: string, clientId: string | null, markPaid: boolean): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
            include: { assignments: { include: { horse: true, customCharges: true } } },
        });
        if (!job || job.braiderId !== session.user.id) return { error: 'Job not found' };

        const assignments = job.assignments.filter((a) => a.horse.clientId === clientId);
        if (assignments.length === 0) return { error: 'No assignments found for client' };

        const payments = [...assignments, ...assignments.flatMap((a) => a.customCharges)].flatMap((item) => (item.paidAt ? [item.paidAt.getTime()] : []));
        if (!markPaid && payments.length === 0) return { success: true };

        const from = markPaid ? null : new Date(Math.max(...payments));
        const to = markPaid ? new Date() : null;
        const ids = assignments.map((a) => a.id);
        await prisma.$transaction([
            prisma.jobAssignment.updateMany({ where: { id: { in: ids }, paidAt: from }, data: { paidAt: to } }),
            prisma.customCharge.updateMany({ where: { assignmentId: { in: ids }, paidAt: from }, data: { paidAt: to } }),
        ]);

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        return toError(error, 'Failed to update payment status');
    }
}

export async function getEarningsHistory(period: 'day' | 'week' | 'month' | 'year') {
    const session = await auth();
    if (!session?.user?.id) return [];

    try {
        const user = await prisma.user.findUnique({ where: { id: session.user.id } });
        if (!user) return [];

        const assignments = await prisma.jobAssignment.findMany({
            where: {
                job: { braiderId: user.id },
                OR: [{ paidAt: { not: null } }, { customCharges: { some: { paidAt: { not: null } } } }],
            },
            include: { services: true, customCharges: true, horse: true },
        });

        // Services and expenses can be paid on different days, so each counts on its own date.
        const payments = getInvoiceItems(assignments)
            .flatMap((item) => (item.paidAt ? [{ amount: item.amount, paidAt: item.paidAt }] : []))
            .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());

        const data: Record<string, number> = {};

        payments.forEach((payment) => {
            const date = new Date(payment.paidAt);
            let key = '';

            if (period === 'day') {
                key = date.toISOString().split('T')[0];
            } else if (period === 'week') {
                const d = new Date(date);
                const day = d.getDay();
                const diff = d.getDate() - day + (day === 0 ? -6 : 1);
                const monday = new Date(d.setDate(diff));
                key = monday.toISOString().split('T')[0];
            } else if (period === 'month') {
                key = date.toISOString().slice(0, 7);
            } else if (period === 'year') {
                key = date.getFullYear().toString();
            }

            if (!data[key]) data[key] = 0;
            data[key] += payment.amount;
        });

        return Object.entries(data).map(([date, amount]) => ({ date, amount }));
    } catch (error) {
        console.error('Get earnings history error:', error);
        return [];
    }
}

/** Changes the services on a horse before the invoice is sent. The barn or the braider on the job can do this. */
export async function adjustServices(assignmentId: string, newServiceIds: string[]): Promise<ActionResult> {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };
    if (!assignmentId || newServiceIds.length === 0) return { error: 'Invalid parameters' };

    try {
        const assignment = await prisma.jobAssignment.findUnique({
            where: { id: assignmentId },
            include: { services: true, horse: true, job: { include: { braider: true, show: true } } },
        });
        const job = assignment?.job;
        if (!assignment || !job || (job.braiderId !== session.user.id && job.barnId !== session.user.id)) return { error: 'No assignment found with that ID.' };
        if (job.invoiceSentAt || job.status === 'completed') return { error: 'This invoice was already sent, so it can only be changed from the Invoices page.' };
        if (job.status === 'reviewing') return { error: 'This invoice is under review. Revert the review to change services.' };

        const previousIds = assignment.services.map((s) => s.id);
        const addingIds = [...new Set(newServiceIds)].filter((id) => !previousIds.includes(id));
        const removingIds = previousIds.filter((id) => !newServiceIds.includes(id));
        if (addingIds.length === 0 && removingIds.length === 0) return { error: 'No changes made' };
        if ((await prisma.service.count({ where: { id: { in: addingIds }, userId: job.braiderId } })) !== addingIds.length)
            return { error: "That service isn't on this braider's list" };

        const completedServiceIds = assignment.completedServiceIds.filter((id) => !removingIds.includes(id));
        const activeIds = [...new Set(newServiceIds)].filter((id) => !assignment.canceledServiceIds.includes(id));
        const isComplete = activeIds.length > 0 && activeIds.every((id) => completedServiceIds.includes(id));

        if (isComplete && !assignment.completedAt) {
            const { count, limit, period } = await getBraiderUsage(job.braiderId, job.braider.subscriptionTier, new Date());
            if (period !== 'unlimited' && count + 1 > limit) return { error: `You have reached your limit of ${limit} horses per ${period}.` };
            if (period !== 'unlimited' && count + 1 === 48) {
                await createNotification(
                    job.braiderId,
                    NotificationType.limit_approaching,
                    `You have serviced ${count + 1} horses out of your ${limit} ${period === 'day' ? 'daily' : 'weekly'} limit.`,
                );
            }
        }

        await prisma.jobAssignment.update({
            where: { id: assignmentId },
            data: {
                services: { connect: addingIds.map((id) => ({ id })), disconnect: removingIds.map((id) => ({ id })) },
                completedServiceIds,
                completedAt: isComplete ? (assignment.completedAt ?? new Date()) : null,
            },
        });

        if (job.braiderId === session.user.id) {
            await createNotification(
                job.barnId,
                NotificationType.horse_status_change,
                `${job.braider.name} changed the services for ${assignment.horse.barnName} on ${format(assignment.assignmentDate, 'EEE do', { timeZone: 'UTC' })} for ${job.show.name}`,
                null,
                job.braiderId,
            );
        }

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        return toError(error, 'Error adjusting services');
    }
}

export async function getJobById(jobId: string) {
    const session = await auth();
    if (!session?.user?.email) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({
            where: { id: jobId },
            include: {
                barn: true,
                braider: true,
                show: true,
                assignments: {
                    include: {
                        horse: {
                            include: { client: true },
                        },
                        services: true,
                        customCharges: true,
                        job: {
                            include: { barn: true },
                        },
                    },
                },
            },
        });

        return { success: true, job };
    } catch (error) {
        console.error('Error getting job:', error);
        return null;
    }
}
