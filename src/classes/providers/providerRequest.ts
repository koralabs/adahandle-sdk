import fetch from 'cross-fetch';

const seconds = (raw: string | null): number | null => {
    if (raw === null || raw.trim() === '') return null;
    const value = Number(raw.trim());
    return Number.isFinite(value) && value >= 0 ? value : null;
};

/** Epoch milliseconds, epoch seconds, or delta seconds, told apart by size; returned as a delay in ms. */
const resetDelay = (value: number, now: number): number => (value > 1e12 ? value - now : value > 1e9 ? value * 1000 - now : value * 1000);

/**
 * The longest wait (ms) a provider response states in its headers, or 0. Reset headers describe the
 * quota window and are often sent on every response; they only mean "wait" once the quota is exhausted
 * or the request was refused.
 */
export function statedWaitFromHeaders(headers: Headers, status: number, now: number): number {
    const delays: number[] = [];
    const retry = headers.get('retry-after');
    if (retry) {
        const s = seconds(retry);
        delays.push(s !== null ? s * 1000 : Date.parse(retry) - now);
    }
    const exhausted = status === 429 || headers.get('x-ratelimit-remaining')?.trim() === '0' || headers.get('ratelimit-remaining')?.trim() === '0';
    if (exhausted || status < 200 || status >= 300) {
        for (const name of ['x-ratelimit-reset-after', 'ratelimit-reset-after']) {
            const s = seconds(headers.get(name));
            if (s !== null) delays.push(s * 1000);
        }
        // The IETF RateLimit-Reset is delta seconds, but some gateways send an epoch.
        const standardReset = seconds(headers.get('ratelimit-reset'));
        if (standardReset !== null) delays.push(resetDelay(standardReset, now));
        const legacyReset = seconds(headers.get('x-ratelimit-reset'));
        if (exhausted && legacyReset !== null) delays.push(resetDelay(legacyReset, now));
    }
    return Math.max(0, ...delays.filter(Number.isFinite));
}

/** Google `RetryInfo.retryDelay`: a `"8.25s"` string or a protobuf `{ seconds, nanos }` duration. */
function retryInfoDelay(duration: unknown): number {
    if (typeof duration === 'string') {
        const match = /^(\d+(?:\.\d+)?)s$/.exec(duration);
        return match ? Number(match[1]) * 1000 : 0;
    }
    if (!duration || typeof duration !== 'object') return 0;
    const { seconds: sec = 0, nanos = 0 } = duration as { seconds?: string | number; nanos?: number };
    const whole = Number(sec);
    return Number.isSafeInteger(whole) && whole >= 0 && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9 ? whole * 1000 + nanos / 1e6 : 0;
}

/** The longest wait (ms) a provider JSON error body states (`retry_after`, Google `RetryInfo`), or 0. */
export function statedWaitFromBody(body: unknown): number {
    const payload = body as { retry_after?: unknown; error?: { details?: { '@type'?: unknown; retryDelay?: unknown }[] } } | null | undefined;
    const delays: number[] = [];
    if (typeof payload?.retry_after === 'number' || typeof payload?.retry_after === 'string') delays.push(Number(payload.retry_after) * 1000);
    const details = payload?.error?.details;
    if (Array.isArray(details)) {
        for (const detail of details) {
            if (typeof detail?.['@type'] === 'string' && detail['@type'].endsWith('/google.rpc.RetryInfo')) delays.push(retryInfoDelay(detail.retryDelay));
        }
    }
    return Math.max(0, ...delays.filter(Number.isFinite));
}

// Each provider family creates one transport shared by its instances, not across independent quotas.
export function createProviderRequest(provider: string, RateLimitError: new (retryAfterMs: number) => Error) {
    let blockedUntil = 0;
    const remember = (delay: number, now: number): void => {
        if (delay > 0) blockedUntil = Math.max(blockedUntil, now + delay);
    };

    return async function request<T>(url: string, options: RequestInit): Promise<T> {
        const wait = blockedUntil - Date.now();
        if (wait > 0) throw new RateLimitError(wait);
        const response = await fetch(url, { ...options, redirect: 'manual' });
        remember(statedWaitFromHeaders(response.headers, response.status, Date.now()), Date.now());
        if (response.status >= 300 && response.status < 400) {
            throw new Error(`${provider} redirect refused (HTTP ${response.status})`);
        }
        let text: string;
        try { text = await response.text(); } catch (error) {
            const remaining = blockedUntil - Date.now();
            if (!response.ok && remaining > 0) throw new RateLimitError(remaining);
            throw error;
        }
        let body: unknown;
        try { body = JSON.parse(text); } catch { body = undefined; }
        remember(statedWaitFromBody(body), Date.now());
        if (!response.ok) {
            const remaining = blockedUntil - Date.now();
            if (remaining > 0) throw new RateLimitError(remaining);
            throw new Error(`${provider} request failed with HTTP ${response.status}`);
        }
        if (body === undefined) throw new Error(`${provider} returned invalid JSON`);
        return body as T;
    };
}
