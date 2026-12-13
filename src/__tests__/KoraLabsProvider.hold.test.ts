/** @jest-environment node */
import { createServer, Server } from 'http';
import { HandlesRateLimitError, KoraLabsProvider } from '../classes/providers';
import { HandleClientContext } from '../types';

let port: number;
let server: Server;
let requests: string[] = [];
let respond: (res: import('http').ServerResponse) => void;
jest.mock('cross-fetch', () => ({
    __esModule: true,
    default: (url: string, options: any) => {
        const parsed = new URL(url);
        if (parsed.origin !== 'https://preview.api.handle.me') throw new Error(`Unexpected provider origin ${parsed.origin}`);
        return jest.requireActual('cross-fetch').default(`http://127.0.0.1:${port}${parsed.pathname}`, options);
    }
}));

beforeAll(async () => {
    server = createServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        respond(res);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

const coin = { value: '000de140616263' };
const theme = { validated_by: 'synthetic' };

// Invariant: a wait stated by the Handles API on any failed response holds every Handles caller in the
// process until its deadline. Failure mode (stock): the busy JSON body was returned as data and the next
// lookup dispatched immediately, or a non-JSON 429 erased the header wait.
it('rejects busy and malformed 429 responses with the longest stated wait and sends nothing before it expires', async () => {
    let now = 1_800_000_000_000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const first = new KoraLabsProvider(HandleClientContext.PREVIEW);
    const second = new KoraLabsProvider(HandleClientContext.PREVIEW);
    const typedWait = (ms: number) => expect.objectContaining({ retryAfterMs: ms });
    try {
        respond = res => { res.writeHead(200); res.end(JSON.stringify(theme)); };
        await expect(first.getPersonalizedData(coin)).resolves.toEqual(theme);

        // Busy 503: Retry-After 7s, reset epoch +8s, body retry_after 9.25s, RetryInfo 10.25s -> the longest wins.
        respond = res => {
            res.writeHead(503, { 'Retry-After': '7', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(now / 1000 + 8) });
            res.end(JSON.stringify({ retry_after: 9.25, error: { details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '10.25s' }] } }));
        };
        await expect(first.getPersonalizedData(coin)).rejects.toEqual(expect.any(HandlesRateLimitError));
        await expect(first.getPersonalizedData(coin)).rejects.toEqual(typedWait(10250));
        expect(requests).toHaveLength(2);
        now += 10249;
        await expect(second.getAllDataBatch([coin])).rejects.toEqual(typedWait(1));
        expect(requests).toHaveLength(2);
        now += 1;
        respond = res => { res.writeHead(200); res.end(JSON.stringify([{ name: 'abc' }])); };
        await expect(second.getAllDataBatch([coin])).resolves.toEqual([{ name: 'abc' }]);
        expect(requests[2]).toBe('POST /handles/list');

        // A plain 404 is an error, not an empty Handle.
        respond = res => { res.writeHead(404); res.end(JSON.stringify({ code: 'not_found' })); };
        await expect(first.getAllData(coin)).rejects.toThrow('Handles API request failed with HTTP 404');

        // A non-JSON 429 keeps the header wait.
        respond = res => { res.writeHead(429, { 'Retry-After': '9', 'RateLimit-Reset-After': '11' }); res.end('proxy returned non-JSON'); };
        await expect(first.getPersonalizedData(coin)).rejects.toEqual(typedWait(11000));
        const dispatched = requests.length;
        now += 10999;
        await expect(second.getPersonalizedData(coin)).rejects.toEqual(typedWait(1));
        expect(requests).toHaveLength(dispatched);

        // Redirects are refused, never followed to another host.
        now += 1;
        respond = res => { res.writeHead(302, { Location: 'https://cardano-preview.blockfrost.io/api/v0/x' }); res.end('{}'); };
        await expect(first.getCardanoAddress(coin)).rejects.toThrow('Handles API redirect refused (HTTP 302)');
    } finally { clock.mockRestore(); }
});
