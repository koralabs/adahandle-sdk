import fetch from 'cross-fetch';

// A limit applies to all providers in this process, not just the request that saw it.
let blockedUntil = 0;

export class DemeterRateLimitError extends Error {
    constructor(public readonly retryAfterMs: number) {
        super(`Demeter rate limit: retry after ${retryAfterMs}ms`);
    }
}

function rememberDelay(delay: number, now: number): void {
    if (Number.isFinite(delay) && delay > 0) blockedUntil = Math.max(blockedUntil, now + delay);
}

function rememberHeaders(headers: Headers, now: number): void {
    const retry = headers.get('retry-after');
    if (retry) rememberDelay(/^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - now, now);
    for (const name of ['x-ratelimit-reset-after', 'ratelimit-reset']) {
        const value = headers.get(name);
        if (value) rememberDelay(Number(value) * 1000, now);
    }
    const reset = headers.get('x-ratelimit-reset');
    if (headers.get('x-ratelimit-remaining') === '0' && reset) rememberDelay(Number(reset) * 1000 - now, now);
}

function rememberBody(body: any, now: number): void {
    if (typeof body?.retry_after === 'number') rememberDelay(body.retry_after * 1000, now);
    const details = body?.error?.details;
    if (Array.isArray(details)) {
        for (const detail of details) {
            if (typeof detail?.['@type'] === 'string' && detail['@type'].endsWith('/google.rpc.RetryInfo')) {
                const duration = /^(\d+(?:\.\d+)?)s$/.exec(detail.retryDelay || '');
                if (duration) rememberDelay(Number(duration[1]) * 1000, now);
            }
        }
    }
}

export async function demeterRequest<T>(origin: string, path: string, headers: Headers): Promise<T> {
    const wait = blockedUntil - Date.now();
    if (wait > 0) throw new DemeterRateLimitError(wait);
    const response = await fetch(`${origin}${path}`, { headers, redirect: 'manual' });
    const receivedAt = Date.now();
    rememberHeaders(response.headers, receivedAt);
    if (response.status >= 300 && response.status < 400) {
        throw new Error(`Demeter redirect refused (HTTP ${response.status})`);
    }
    const text = await response.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = undefined; }
    rememberBody(body, receivedAt);
    if (!response.ok) {
        const remaining = blockedUntil - Date.now();
        if (response.status === 429 && remaining > 0) throw new DemeterRateLimitError(remaining);
        throw new Error(`Demeter request failed with HTTP ${response.status}`);
    }
    if (body === undefined) throw new Error('Demeter returned invalid JSON');
    return body as T;
}
