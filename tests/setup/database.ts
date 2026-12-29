import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const freePort = () =>
    new Promise<number>((resolve, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as { port: number };
            server.close(() => resolve(port));
        });
    });

/**
 * Starts a brand-new Postgres in a temp folder, applies every migration to it, and deletes it afterwards.
 * The project's .env points at the live database, so the checks must never read a connection string from there.
 */
export default async function setup() {
    if (spawnSync('initdb', ['--version']).status !== 0) {
        throw new Error('These checks need a local Postgres install (macOS: `brew install postgresql`).');
    }

    const dir = mkdtempSync(path.join(tmpdir(), 'maneaccount-checks-'));
    const data = path.join(dir, 'data');
    const port = await freePort();
    const url = `postgresql://checks@127.0.0.1:${port}/postgres`;

    execFileSync('initdb', ['-D', data, '-U', 'checks', '-A', 'trust', '-E', 'UTF8', '--locale=C'], { stdio: 'ignore' });
    execFileSync('pg_ctl', ['-D', data, '-w', '-l', path.join(dir, 'log'), '-o', `-p ${port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, 'start'], {
        stdio: 'ignore',
    });

    const teardown = () => {
        spawnSync('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
        rmSync(dir, { recursive: true, force: true });
    };

    try {
        execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    } catch (error) {
        teardown();
        throw error;
    }

    process.env.CHECKS_DATABASE_URL = url;
    return teardown;
}
