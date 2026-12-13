/** @jest-environment node */
import { createServer, Server } from 'http';
import { DemeterProvider, DemeterRateLimitError } from '../classes/providers';
import { HandleClient } from '../classes/HandleClient.class';
import { HandleClientContext } from '../types';

let port: number;
let server: Server;
let requests: string[] = [];
let respond: (res: import('http').ServerResponse) => void;
jest.mock('cross-fetch', () => ({
    __esModule: true,
    default: (url: string, options: any) => {
        const parsed = new URL(url);
        if (!['https://cardano-preview.blockfrost-m1.dmtr.host', 'https://cardano-mainnet.blockfrost-m1.dmtr.host'].includes(parsed.origin)) {
            throw new Error(`Unexpected provider origin ${parsed.origin}`);
        }
        return jest.requireActual('cross-fetch').default(`http://127.0.0.1:${port}${parsed.pathname}`, options);
    }
}));

beforeAll(async () => {
    server = createServer((req, res) => {
        requests.push(req.url!);
        respond(res);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

// A wait on a busy (not 429) response must be typed on the first call and block siblings
// until the exact advertised deadline. Treating an epoch as a duration prevents recovery;
// ignoring structured RetryInfo makes the sibling send too soon.
it('uses absolute resets and structured RetryInfo in a busy response without dispatching a sibling early', async () => {
    let now = 1_800_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const a = new DemeterProvider(HandleClientContext.PREVIEW, 'synthetic-client-a');
    // Same network: holds are per network (a stated Preview wait must not block Mainnet), so the sibling shares the origin.
    const b = new DemeterProvider(HandleClientContext.PREVIEW, 'synthetic-client-b');
    const asset = { value: '616263' };
    try {
        const cases: { headers: Record<string, string>; body: object; duration: number }[] = [
            { headers: { 'ratelimit-reset': String(now / 1000 + 7) }, body: {}, duration: 7000 },
            { headers: { 'x-ratelimit-reset-after': '2' }, body: { error: { details: [
                { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: { seconds: '8', nanos: 250_000_000 } }
            ] } }, duration: 8250 }
        ];
        for (const { headers, body, duration } of cases) {
            requests = [];
            respond = res => { res.writeHead(503, headers); res.end(JSON.stringify(body)); };
            await expect(a.getCardanoAddress(asset)).rejects.toBeInstanceOf(DemeterRateLimitError);
            now += duration - 1;
            await expect(b.getCardanoAddress(asset)).rejects.toMatchObject({ retryAfterMs: 1 });
            expect(requests).toEqual([`/assets/${HandleClient.policyIds[HandleClientContext.PREVIEW][0]}616263/addresses`]);
            now++;
            respond = res => { res.end(JSON.stringify([{ address: 'addr_exact_owner' }])); };
            await expect(b.getCardanoAddress(asset)).resolves.toBe('addr_exact_owner');
            expect(requests.slice(1)).toEqual([`/assets/${HandleClient.policyIds[HandleClientContext.PREVIEW][0]}616263/addresses`]);
        }
    } finally { clock.mockRestore(); }
});