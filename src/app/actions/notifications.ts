'use server';

import { auth } from '@/lib/auth';
import { sendConnectionRequestEmail } from '@/lib/email';
import { getBraiderUsage } from '@/lib/limits';
import { prisma } from '@/lib/prisma';
import { NotificationType } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { calendarDateToLocal } from '@/lib/date-utils';

export async function getNotifications() {
    const session = await auth();
    if (!session?.user?.id) return [];

    try {
        return await prisma.notification.findMany({
            where: { user: { id: session.user.id } },
            include: { sender: true },
            orderBy: { createdAt: 'desc' },
            take: 20,
        });
    } catch (error) {
        console.error('Get notifications error:', error);
        return [];
    }
}

export async function getUnreadNotificationCount() {
    const session = await auth();
    if (!session?.user?.id) return { total: 0, byType: {} };

    try {
        const counts = await prisma.notification.groupBy({
            by: ['type', 'targetId'],
            where: {
                user: { id: session.user.id },
                isRead: false,
            },
            _count: {
                _all: true,
            },
        });

        const byType = await counts.reduce(async (acc: any, curr) => {
            if (curr.type === NotificationType.new_message) {
                const note = await prisma.note.findUnique({
                    where: { id: curr.targetId || '' },
                    select: { jobId: true },
                });
                if (!note) return acc;
                acc[`${curr.type}_${note.jobId}`] = curr._count._all;
                return acc;
            } else {
                acc[curr.type] = curr._count._all;
                return acc;
            }
        }, {});

        const total = counts.reduce((acc, curr) => acc + curr._count._all, 0);

        return { total, byType };
    } catch (error) {
        console.error('Get unread count error:', error);
        return { total: 0, byType: {} };
    }
}

export async function markAsRead(notificationId: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        await prisma.notification.update({
            where: { id: notificationId },
            data: { isRead: true },
        });
        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Mark as read error:', error);
        return { error: 'Failed to mark as read' };
    }
}

export async function markAllAsRead() {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        await prisma.notification.updateMany({
            where: {
                user: { id: session.user.id },
                isRead: false,
            },
            data: { isRead: true },
        });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Mark all as read error:', error);
        return { error: 'Failed to mark all as read' };
    }
}

export async function markAllTypeAsRead(type: NotificationType, targetId?: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        await prisma.notification.updateMany({
            where: {
                user: { id: session.user.id },
                type,
                targetId,
                isRead: false,
            },
            data: { isRead: true },
        });
        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Mark all type as read error:', error);
        return { error: 'Failed to mark notifications as read' };
    }
}

export async function markAllMessagesAsRead(targetId: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        const job = await prisma.job.findUnique({ where: { id: targetId }, include: { notes: true } });
        if (!job) return { error: 'Job not found' };

        const noteIds = job.notes.map((note) => note.id);

        await prisma.notification.updateMany({
            where: {
                user: { id: session.user.id },
                type: NotificationType.new_message,
                targetId: { in: noteIds },
                isRead: false,
            },
            data: { isRead: true },
        });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Mark all type as read error:', error);
        return { error: 'Failed to mark notifications as read' };
    }
}

export async function deleteNotification(notificationId: string) {
    const session = await auth();
    if (!session?.user?.id) return { error: 'Unauthorized' };

    try {
        await prisma.notification.delete({
            where: { id: notificationId },
        });

        revalidatePath('/dashboard');
        return { success: true };
    } catch (error) {
        console.error('Delete notification error:', error);
        return { error: 'Failed to delete notification' };
    }
}

export async function createNotification(userId: string, type: NotificationType, message: string, targetId?: string | null, senderId?: string | null, image?: string | null) {
    try {
        await prisma.notification.create({
            data: {
                userId,
                type,
                message,
                targetId,
                senderId,
                image,
            },
        });

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user?.email) return { error: 'No email provided' };

        // job_completed has no email here: invoices are sent by lib/invoice-emails.
        if (user.emailVerified) {
            if (
                (type === NotificationType.team_invite && user.allowedNotifications.includes('team_invite')) ||
                (type === NotificationType.barn_invite && user.allowedNotifications.includes('barn_invite'))
            ) {
                await sendConnectionRequestEmail({
                    to: user.email,
                    message,
                    image,
                });
            } else if (
                (type === NotificationType.barn_status_change && user.allowedNotifications.includes('barn_status_change')) ||
                (type === NotificationType.team_status_change && user.allowedNotifications.includes('team_status_change'))
            ) {
                const { sendStatusChangeEmail } = await import('@/lib/email');
                await sendStatusChangeEmail({
                    to: user.email,
                    message,
                    connection: true,
                    image,
                    link: 'https://maneaccount.com/dashboard',
                });
            } else if (type === NotificationType.calendar_invite && user.allowedNotifications.includes('calendar_invite')) {
                if (targetId) {
                    const show = await prisma.show.findUnique({ where: { id: targetId } });
                    if (show) {
                        const { sendCalendarInviteEmail } = await import('@/lib/email');
                        let inviterName = 'A user';
                        if (senderId) {
                            const sender = await prisma.user.findUnique({ where: { id: senderId } });
                            if (sender?.name) inviterName = sender.name;
                        }

                        await sendCalendarInviteEmail({
                            to: user.email,
                            eventName: show.name,
                            startDate: calendarDateToLocal(show.startDate),
                            endDate: calendarDateToLocal(show.endDate),
                            location: `${show.city}, ${show.state || show.country}`,
                            inviterName,
                            message,
                        });
                    }
                }
            } else if (type === NotificationType.job_request && user.allowedNotifications.includes('job_request')) {
                if (targetId) {
                    const job = await prisma.job.findUnique({
                        where: { id: targetId },
                        include: {
                            show: true,
                            barn: true,
                            braider: true,
                            assignments: {
                                include: {
                                    horse: true,
                                    services: true,
                                },
                            },
                        },
                    });

                    if (job) {
                        const { sendJobRequestEmail } = await import('@/lib/email');
                        const isSubcontractor = user.role === 'subcontractor';

                        let assignedHorses: string[] = [];
                        let earnings = job.assignments.reduce((acc, a) => acc + a.services.reduce((acc, s) => acc + s.priceUSD, 0), 0);
                        let serviceCount = job.assignments.reduce((acc, a) => acc + a.services.length, 0);
                        if (isSubcontractor) {
                            assignedHorses = job.assignments.filter((a) => a.subcontractorId === userId).map((a) => a.horse.showName);
                            earnings = job.assignments.filter((a) => a.subcontractorId === userId).reduce((acc, a) => acc + a.services.reduce((acc, s) => acc + s.priceUSD, 0), 0);
                            serviceCount = job.assignments.filter((a) => a.subcontractorId === userId).reduce((acc, a) => acc + a.services.length, 0);
                        }

                        await sendJobRequestEmail({
                            to: user.email,
                            showName: job.show.name,
                            barnName: job.barn.name || 'Barn',
                            braiderName: job.braider.name || 'Braider',
                            horseCount: isSubcontractor ? assignedHorses.length : job.assignments.length,
                            serviceCount,
                            isSubcontractor,
                            assignedHorses,
                            earnings,
                        });
                    }
                }
            } else if (type === NotificationType.job_status_change && user.allowedNotifications.includes('job_status_change')) {
                if (targetId) {
                    const job = await prisma.job.findUnique({ where: { id: targetId } });

                    if (job) {
                        const { sendStatusChangeEmail } = await import('@/lib/email');

                        await sendStatusChangeEmail({
                            to: user.email,
                            message,
                            connection: false,
                            image,
                            link: 'https://maneaccount.com/dashboard',
                        });
                    }
                }
            } else if (type === NotificationType.new_message && user.allowedNotifications.includes('new_message')) {
                const { sendNewMessageEmail } = await import('@/lib/email');
                let senderName = 'A user';
                let senderImage: any | null = null;
                if (senderId) {
                    const sender = await prisma.user.findUnique({ where: { id: senderId } });
                    if (sender?.name) senderName = sender.name;
                    senderImage = sender?.image;
                }

                let message = '';

                const note = targetId ? await prisma.note.findUnique({ where: { id: targetId }, include: { job: { include: { show: true } } } }) : null;
                if (note) message = note?.content || '';

                await sendNewMessageEmail({
                    to: user.email,
                    senderName,
                    message,
                    senderImage,
                    showName: note?.job?.show.name || '',
                });
            } else if (type === NotificationType.limit_approaching && user.allowedNotifications.includes('limit_approaching')) {
                const { sendLimitEmail } = await import('@/lib/email');

                const { count, limit, period } = await getBraiderUsage(user.id, user.subscriptionTier, new Date());

                await sendLimitEmail({
                    to: user.email,
                    count: count + 1,
                    limit: limit,
                    period: period,
                    type: 'approaching',
                });
            } else if (type === NotificationType.limit_exceeded && user.allowedNotifications.includes('limit_exceeded')) {
                const { sendLimitEmail } = await import('@/lib/email');

                const { count, limit, period } = await getBraiderUsage(user.id, user.subscriptionTier, new Date());

                const barn = await prisma.user.findUnique({ where: { id: senderId || '' } });

                await sendLimitEmail({
                    to: user.email,
                    count: count,
                    limit: limit,
                    period: period,
                    type: 'exceeded',
                    barnName: barn?.name,
                });
            }
        }

        return { success: true };
    } catch (error) {
        console.error('Create notification error:', error);
        return { error: 'Failed to create notification' };
    }
}
