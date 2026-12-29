import { calendarDay, daysAgo, type World } from './world';

/** Uses up `count` horses of the current plan cycle on a separate job. */
export async function fillPlan(w: World, count: number) {
    const show = await w.prisma.show.create({ data: { userId: w.braider.id, name: 'Busy', country: 'USA', city: 'Ocala', startDate: calendarDay(0), endDate: calendarDay(0) } });
    await w.prisma.job.create({
        data: {
            barnId: w.barn.id,
            braiderId: w.braider.id,
            showId: show.id,
            status: 'submitted',
            assignments: {
                create: Array.from({ length: count }, () => ({
                    horseId: w.hal.id,
                    services: { connect: [{ id: w.mane.id }] },
                    assignmentDate: calendarDay(0),
                    status: 'accepted' as const,
                    completedServiceIds: [w.mane.id],
                    completedAt: daysAgo(0),
                })),
            },
        },
    });
}
