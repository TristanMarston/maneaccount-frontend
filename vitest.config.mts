import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
    test: {
        environment: 'node',
        include: ['tests/**/*.test.ts'],
        globalSetup: ['tests/setup/database.ts'],
        setupFiles: ['tests/setup/env.ts'],
        // Every file shares one throwaway database, so run them one at a time.
        fileParallelism: false,
        testTimeout: 20_000,
        hookTimeout: 60_000,
    },
});
