import { expect, test } from '@playwright/test';

test('searches the public Handles API without exposing credentials and clears the results', async ({ page }) => {
    const requests: { url: string; headers: Record<string, string> }[] = [];
    const requestChecks: Promise<void>[] = [];
    const scripts: Promise<string>[] = [];
    page.on('request', (request) => {
        requestChecks.push(request.allHeaders().then((headers) => { requests.push({ url: request.url(), headers }); }));
    });
    page.on('response', (response) => {
        if (response.url().startsWith('http://127.0.0.1:4173/') && response.request().resourceType() === 'script') {
            scripts.push(response.text());
        }
    });

    await page.goto('/');
    await expect(page.getByText('No results.')).toBeVisible();
    await page.getByPlaceholder('Type a name to search.').fill('$handle');
    const details = page.waitForResponse((response) => response.url() === 'https://api.handle.me/handles/handle');
    const personalized = page.waitForResponse((response) => response.url() === 'https://api.handle.me/handles/handle/personalized');
    await page.getByRole('button', { name: 'Search' }).click();
    expect((await details).ok()).toBe(true);
    expect((await personalized).ok()).toBe(true);
    await expect(page.getByRole('heading', { name: 'Kora Labs Result' })).toBeVisible();
    await expect(page.locator('.react-json-view').first()).toContainText('handle');
    await expect(page.getByRole('heading', { name: 'Personalized Result' })).toBeVisible();

    await page.getByRole('button', { name: 'Clear' }).click();
    await expect(page.getByPlaceholder('Type a name to search.')).toHaveValue('');
    await expect(page.getByText('No results.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Personalized Result' })).toHaveCount(0);

    await Promise.all(requestChecks);
    const publicRequests = requests.filter(({ url }) => url.startsWith('https://api.handle.me/handles/'));
    expect(publicRequests.map(({ url }) => url)).toEqual([
        'https://api.handle.me/handles/handle',
        'https://api.handle.me/handles/handle/personalized'
    ]);
    for (const { url, headers } of requests) {
        expect(url).not.toMatch(/blockfrost|dmtr\.host|test-(blockfrost|demeter)-secret/);
        expect(headers).not.toHaveProperty('project_id');
        expect(headers).not.toHaveProperty('dmtr-api-key');
        expect(headers).not.toHaveProperty('handle_me_api_key');
        expect(JSON.stringify(headers)).not.toMatch(/test-(blockfrost|demeter)-secret/);
    }
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of await Promise.all(scripts)) {
        expect(script).not.toContain('test-blockfrost-secret-must-not-ship');
        expect(script).not.toContain('test-demeter-secret-must-not-ship');
    }
});
