import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: './tests',
    workers: 1,
    retries: 0,
    use: { baseURL: 'http://127.0.0.1:4173', browserName: 'chromium' },
    webServer: {
        command: 'npm start -- --no-open --host 127.0.0.1 --port 4173',
        url: 'http://127.0.0.1:4173',
        reuseExistingServer: false,
        timeout: 60000,
        env: {
            BLOCKFROST_PROJECT_ID: 'test-blockfrost-secret-must-not-ship',
            DEMETER_API_KEY: 'test-demeter-secret-must-not-ship'
        }
    }
});
