import fetch from 'cross-fetch';
import { statedWaitFromBody, statedWaitFromHeaders } from './providerRequest';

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

function remember(origin: string, delay: number, now: number): void {
    if (delay > 0) blockedUntil.set(origin, Math.max(blockedUntil.get(origin) ?? 0, now + delay));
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
    remember(origin, statedWaitFromHeaders(response.headers, response.status, receivedAt), receivedAt);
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
    remember(origin, statedWaitFromBody(body), receivedAt);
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
