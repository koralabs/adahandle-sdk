import fetch from 'cross-fetch';

// A stated limit blocks every provider in this process that uses the same Demeter origin (network),
// not just the request that saw it. Ports are per network, so one network's limit does not block another.
const blockedUntil = new Map<string, number>();

/** Blockfrost-format error body: `{ status_code, error, message }`. */
export interface DemeterErrorBody {
    status_code?: number;
    error?: string;
    message?: string;
}

/** A Demeter response that was not a usable 2xx JSON body (HTTP error, redirect, or invalid JSON). */
export class DemeterRequestError extends Error {
    constructor(message: string, public readonly status: number, public readonly body?: DemeterErrorBody) {
        super(message);
        this.name = 'DemeterRequestError';
    }
}

/** Demeter stated a wait; no request is sent to that network until `retryAfterMs` has passed. */
export class DemeterRateLimitError extends Error {
    constructor(public readonly retryAfterMs: number) {
        super(`Demeter rate limit: retry after ${retryAfterMs}ms`);
        this.name = 'DemeterRateLimitError';
    }
}

const seconds = (raw: string | null): number | null => {
    if (raw === null || raw.trim() === '') return null;
    const value = Number(raw.trim());
    return Number.isFinite(value) && value >= 0 ? value : null;
};

function remember(origin: string, delay: number | null, now: number): void {
    if (delay !== null && Number.isFinite(delay) && delay > 0) {
        blockedUntil.set(origin, Math.max(blockedUntil.get(origin) ?? 0, now + delay));
    }
}

function rememberHeaders(origin: string, headers: Headers, status: number, now: number): void {
    const retry = headers.get('retry-after');
    if (retry) {
        const s = seconds(retry);
        remember(origin, s !== null ? s * 1000 : Date.parse(retry) - now, now);
    }
    // Reset headers describe the quota window and are often sent on every response; they only mean
    // "wait" once the quota is exhausted or the request was refused.
    const exhausted = status === 429 || headers.get('x-ratelimit-remaining')?.trim() === '0' || headers.get('ratelimit-remaining')?.trim() === '0';
    if (!exhausted && status >= 200 && status < 300) return;
    for (const name of ['x-ratelimit-reset-after', 'ratelimit-reset-after']) {
        const s = seconds(headers.get(name));
        if (s !== null) remember(origin, s * 1000, now);
    }
    // The IETF RateLimit-Reset is delta seconds, but some gateways send an epoch (seconds or ms).
    const rateLimitReset = seconds(headers.get('ratelimit-reset'));
    if (rateLimitReset !== null) remember(origin, rateLimitReset > 1e12 ? rateLimitReset - now : rateLimitReset > 1e9 ? rateLimitReset * 1000 - now : rateLimitReset * 1000, now);
    const reset = seconds(headers.get('x-ratelimit-reset'));
    if (exhausted && reset !== null) {
        // Epoch milliseconds, epoch seconds, or delta seconds, told apart by size.
        remember(origin, reset > 1e12 ? reset - now : reset > 1e9 ? reset * 1000 - now : reset * 1000, now);
    }
}

/** Google `RetryInfo.retryDelay`: a `"8.25s"` string or a protobuf `{ seconds, nanos }` duration. */
function retryInfoDelay(duration: unknown): number | null {
    if (typeof duration === 'string') {
        const match = /^(\d+(?:\.\d+)?)s$/.exec(duration);
        return match ? Number(match[1]) * 1000 : null;
    }
    if (!duration || typeof duration !== 'object') return null;
    const { seconds: sec = 0, nanos = 0 } = duration as { seconds?: string | number; nanos?: number };
    const whole = Number(sec);
    return Number.isSafeInteger(whole) && whole >= 0 && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9 ? whole * 1000 + nanos / 1e6 : null;
}

function rememberBody(origin: string, body: any, now: number): void {
    if (typeof body?.retry_after === 'number' || typeof body?.retry_after === 'string') remember(origin, Number(body.retry_after) * 1000, now);
    const details = body?.error?.details;
    if (Array.isArray(details)) {
        for (const detail of details) {
            if (typeof detail?.['@type'] === 'string' && detail['@type'].endsWith('/google.rpc.RetryInfo')) {
                remember(origin, retryInfoDelay(detail.retryDelay), now);
            }
        }
    }
}

const errorBody = (body: any): DemeterErrorBody | undefined =>
    body && typeof body === 'object' && !Array.isArray(body) && (typeof body.error === 'string' || typeof body.message === 'string')
        ? { status_code: body.status_code, error: body.error, message: body.message }
        : undefined;

export async function demeterRequest<T>(origin: string, path: string, headers: Headers): Promise<T> {
    const wait = (blockedUntil.get(origin) ?? 0) - Date.now();
    if (wait > 0) throw new DemeterRateLimitError(wait);
    const response = await fetch(`${origin}${path}`, { headers, redirect: 'manual' });
    const receivedAt = Date.now();
    rememberHeaders(origin, response.headers, response.status, receivedAt);
    if (response.status >= 300 && response.status < 400) {
        throw new DemeterRequestError(`Demeter redirect refused (HTTP ${response.status})`, response.status);
    }
    let text: string;
    try { text = await response.text(); } catch (error) {
        const remaining = (blockedUntil.get(origin) ?? 0) - Date.now();
        if (!response.ok && remaining > 0) throw new DemeterRateLimitError(remaining);
        throw error;
    }
    let body: any;
    try { body = JSON.parse(text); } catch { body = undefined; }
    rememberBody(origin, body, receivedAt);
    if (!response.ok) {
        const remaining = (blockedUntil.get(origin) ?? 0) - Date.now();
        if (remaining > 0) throw new DemeterRateLimitError(remaining);
        const detail = errorBody(body);
        const reason = detail ? `: ${[detail.error, detail.message].filter(Boolean).join(' - ')}` : '';
        throw new DemeterRequestError(`Demeter request failed with HTTP ${response.status}${reason}`, response.status, detail);
    }
    if (body === undefined) throw new DemeterRequestError('Demeter returned invalid JSON', response.status);
    return body as T;
}
