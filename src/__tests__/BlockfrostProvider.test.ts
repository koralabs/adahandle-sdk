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
beforeAll(async () => {
    server = createServer((req, res) => {
        requests.push({ url: req.url, key: req.headers['dmtr-api-key'], project: req.headers.project_id });
        res.setHeader('content-type', 'application/json');
        if (rateLimit) {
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
beforeEach(() => { requests = []; requestedOrigins = []; });

it('resolves CIP-68 data and CIP-25 owner using authenticated network-specific REST requests', async () => {
    const provider = new DemeterProvider(HandleClientContext.MAINNET, 'test-secret');
    const cip68 = { value: '000de140616263' };
    expect(await provider.getCardanoAddress(cip68)).toBe('addr_resolved');
    expect(await provider.getBitcoinAddress(cip68)).toBe('btc_address');
    expect(await provider.getAllData(cip68)).toEqual({ resolved_addresses: { ada: 'addr_resolved', btc: 'btc_address' } });
    expect(await provider.getCardanoAddress({ value: '616263' })).toBe('addr_owner');
    expect(requestedOrigins).toEqual(Array(4).fill('https://cardano-mainnet.blockfrost-m1.dmtr.host'));
    expect(requests.map((r) => r.url)).toEqual([
        '/assets/f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a000de140616263',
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
