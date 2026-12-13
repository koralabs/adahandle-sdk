/** @jest-environment node */
import { createServer, Server } from 'http';
import { DemeterProvider, BlockfrostProvider, DemeterRateLimitError } from '../classes/providers';
import { HandleClientContext } from '../types';

let port: number;
let requestedOrigins: string[] = [];
jest.mock('cross-fetch', () => ({
    __esModule: true,
    default: (url: string, options: any) => {
        const parsed = new URL(url);
        requestedOrigins.push(parsed.origin);
        return jest.requireActual('cross-fetch').default(`http://127.0.0.1:${port}${parsed.pathname}`, options);
    }
}));

let server: Server;
let requests: { url?: string; key?: string | string[]; project?: string | string[] }[] = [];
let rateLimit = false;
let mode: 'normal' | 'redirect' | 'signals' | 'headers' | 'broken-body' = 'normal';
beforeAll(async () => {
    server = createServer((req, res) => {
        requests.push({ url: req.url, key: req.headers['dmtr-api-key'], project: req.headers.project_id });
        res.setHeader('content-type', 'application/json');
        if (mode === 'redirect') {
            res.writeHead(302, { location: `http://127.0.0.1:${port}/credential-sink` });
            res.end();
        } else if (mode === 'signals' || mode === 'headers') {
            res.writeHead(429, { 'retry-after': '2', 'x-ratelimit-reset-after': '3', 'ratelimit-reset': '5', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 4) });
            res.end(JSON.stringify(mode === 'signals' ? { retry_after: 6, error: { details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '8s' }] } } : {}));
        } else if (mode === 'broken-body') {
            res.writeHead(429, { 'retry-after': '4', 'content-encoding': 'gzip' });
            res.end('not gzip');
        } else if (rateLimit) {
            res.writeHead(429, { 'retry-after': '1' });
            res.end(JSON.stringify({ error: 'rate limited' }));
        } else if (req.url?.endsWith('/addresses')) {
            res.end(JSON.stringify([{ address: 'addr_owner' }]));
        } else {
            res.end(JSON.stringify({ onchain_metadata: { resolved_addresses: { ada: 'addr_resolved', btc: 'btc_address' } } }));
        }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as any).port;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });
beforeEach(() => { requests = []; requestedOrigins = []; mode = 'normal'; });

it('resolves CIP-68 data and CIP-25 owner using authenticated network-specific REST requests', async () => {
    const provider = new DemeterProvider(HandleClientContext.MAINNET, 'test-secret');
    const cip68 = { value: '000de140616263' };
    // The holder is the resolved ADA address: Blockfrost never puts the datum extra (resolved_addresses) in onchain_metadata.
    expect(await provider.getCardanoAddress(cip68)).toBe('addr_owner');
    expect(await provider.getBitcoinAddress(cip68)).toBe('btc_address');
    expect(await provider.getAllData(cip68)).toEqual({ resolved_addresses: { ada: 'addr_resolved', btc: 'btc_address' } });
    expect(await provider.getCardanoAddress({ value: '616263' })).toBe('addr_owner');
    expect(requestedOrigins).toEqual(Array(4).fill('https://cardano-mainnet.blockfrost-m1.dmtr.host'));
    expect(requests.map((r) => r.url)).toEqual([
        '/assets/f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a000de140616263/addresses',
        '/assets/f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a000de140616263',
        '/assets/f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a000de140616263',
        '/assets/f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a616263/addresses'
    ]);
    expect(requests.every((r) => r.key === 'test-secret' && !r.project)).toBe(true);
    expect(new BlockfrostProvider(HandleClientContext.PREVIEW, 'key').apiUrl).toBe('https://cardano-preview.blockfrost-m1.dmtr.host');
    await expect(provider.getCardanoAddress({ value: '../bad' })).rejects.toThrow('valid HEX');
    expect(() => new DemeterProvider(99 as HandleClientContext, 'key')).toThrow('Unsupported');
    expect(() => new BlockfrostProvider(HandleClientContext.MAINNET, 'mainnet' + 'a'.repeat(32))).toThrow('Blockfrost project ID');
    (global as any).window = {};
    try { expect(() => new DemeterProvider(HandleClientContext.MAINNET, 'key')).toThrow('server-only'); }
    finally { delete (global as any).window; }
});

it('refuses redirects before credentials can be forwarded to the target', async () => {
    mode = 'redirect';
    const provider = new DemeterProvider(HandleClientContext.MAINNET, 'secret');
    await expect(provider.getCardanoAddress({ value: '6162' })).rejects.toThrow('redirect refused');
    expect(requests).toHaveLength(1);
    expect(requests[0].key).toBe('secret');
    expect(requests[0].url).not.toBe('/credential-sink');
});

it('honors the longest header or body delay across providers on the same network, including RetryInfo', async () => {
    let now = Date.now() - 20000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
        mode = 'signals';
        const provider = new DemeterProvider(HandleClientContext.PREVIEW, 'key');
        await expect(provider.getCardanoAddress({ value: '6162' })).rejects.toMatchObject({ retryAfterMs: 8000 });
        now += 7000;
        await expect(new DemeterProvider(HandleClientContext.PREVIEW, 'key').getCardanoAddress({ value: '6162' })).rejects.toMatchObject({ retryAfterMs: 1000 });
        expect(requests).toHaveLength(1);
        now += 1000;
        mode = 'headers';
        await expect(provider.getCardanoAddress({ value: '6162' })).rejects.toMatchObject({ retryAfterMs: 5000 });
        now += 5000;
        mode = 'normal';
        expect(await provider.getCardanoAddress({ value: '6162' })).toBe('addr_owner');
    } finally { clock.mockRestore(); }
});

it('remembers response headers even when reading the body fails', async () => {
    let now = Date.now() - 5000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
        mode = 'broken-body';
        const provider = new DemeterProvider(HandleClientContext.PREVIEW, 'key');
        await expect(provider.getCardanoAddress({ value: '6162' })).rejects.toThrow();
        mode = 'normal';
        await expect(provider.getCardanoAddress({ value: '6162' })).rejects.toMatchObject({ retryAfterMs: 4000 });
        expect(requests).toHaveLength(1);
        now += 4000;
        expect(await provider.getCardanoAddress({ value: '6162' })).toBe('addr_owner');
    } finally { clock.mockRestore(); }
});

it('propagates rate limits and blocks another provider until the indicated delay', async () => {
    rateLimit = true;
    const a = new DemeterProvider(HandleClientContext.PREVIEW, 'key');
    const b = new DemeterProvider(HandleClientContext.PREVIEW, 'key');
    await expect(a.getCardanoAddress({ value: '6162' })).rejects.toBeInstanceOf(DemeterRateLimitError);
    await expect(b.getCardanoAddress({ value: '6162' })).rejects.toBeInstanceOf(DemeterRateLimitError);
    expect(requests).toHaveLength(1);
    rateLimit = false;
    await new Promise((resolve) => setTimeout(resolve, 1050));
    expect(await b.getCardanoAddress({ value: '6162' })).toBe('addr_owner');
});
