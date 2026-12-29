import { vi } from 'vitest';

const url = process.env.CHECKS_DATABASE_URL;
if (!url || new URL(url).hostname !== '127.0.0.1') throw new Error('Checks may only run against the throwaway local database.');

process.env.DATABASE_URL = url;
process.env.DIRECT_URL = url;
process.env.SES_FROM_EMAIL = 'checks@example.test';
process.env.AWS_REGION = 'us-east-1';
process.env.AWS_ACCESS_KEY_ID = 'none';
process.env.AWS_SECRET_ACCESS_KEY = 'none';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth', async () => {
    const { currentSession } = await import('./world');
    return { auth: async () => currentSession() };
});
vi.mock('@aws-sdk/client-ses', async () => {
    const { outbox } = await import('./world');
    class SendEmailCommand {
        constructor(public input: any) {}
    }
    class SendRawEmailCommand {
        constructor(public input: any) {}
    }
    class SESClient {
        async send(command: any) {
            const input = command.input;
            if (input.Message) outbox.push({ to: input.Destination.ToAddresses[0], subject: input.Message.Subject.Data, html: input.Message.Body.Html.Data });
            else {
                // Calendar invites go out as a raw message, so read the headers.
                const raw = Buffer.from(input.RawMessage.Data).toString();
                outbox.push({ to: raw.match(/^To: (.+?)\r?$/m)![1], subject: raw.match(/^Subject: (.+?)\r?$/m)![1], html: raw });
            }
            return {};
        }
    }
    return { SESClient, SendEmailCommand, SendRawEmailCommand };
});
