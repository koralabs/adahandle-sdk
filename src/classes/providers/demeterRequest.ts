import fetch from 'cross-fetch';

// A limit applies to all providers in this process, not just the request that saw it.
let blockedUntil = 0;

export class DemeterRateLimitError extends Error {
    constructor(public readonly retryAfterMs: number) {
        super(`Demeter rate limit: retry after ${retryAfterMs}ms`);
    }
}

export async function demeterRequest<T>(origin: string, path: string, headers: Headers): Promise<T> {
    const wait = blockedUntil - Date.now();
    if (wait > 0) throw new DemeterRateLimitError(wait);
    const response = await fetch(`${origin}${path}`, { headers });
    const text = await response.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = undefined; }
    const now = Date.now();
    const retry = response.headers.get('retry-after');
    const resetAfter = response.headers.get('x-ratelimit-reset-after') || response.headers.get('ratelimit-reset');
    const reset = response.headers.get('x-ratelimit-reset');
    const remaining = response.headers.get('x-ratelimit-remaining');
    const delays = [0];
    if (retry) delays.push(/^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - now);
    if (resetAfter) delays.push(Number(resetAfter) * 1000);
    if (remaining === '0' && reset) delays.push(Number(reset) * 1000 - now);
    if (typeof body?.retry_after === 'number') delays.push(body.retry_after * 1000);
    const delay = Math.max(...delays.filter(Number.isFinite));
    if (delay > 0) blockedUntil = Math.max(blockedUntil, now + delay);
    if (!response.ok) {
        if (response.status === 429 && delay > 0) throw new DemeterRateLimitError(delay);
        throw new Error(`Demeter request failed with HTTP ${response.status}`);
    }
    if (body === undefined) throw new Error('Demeter returned invalid JSON');
    return body as T;
}
