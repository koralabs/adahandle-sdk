/** @jest-environment node */
// Documented-response fixture tests for DemeterProvider. No real provider is contacted: cross-fetch is
// redirected to a local server that replays fixtures shaped from the Blockfrost OpenAPI spec.
import { createServer, Server } from 'http';
import { DemeterProvider, DemeterRateLimitError, DemeterRequestError } from '../classes/providers';
import { HandleClientContext } from '../types';
import * as fx from './fixtures/demeter';

type Reply = { status: number; headers?: Record<string, string>; body: string };
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({ status, headers, body: JSON.stringify(body) });

let port: number;
let server: Server;
let routes: Record<string, Reply> = {};
let seen: { origin: string; path: string; key?: string }[] = [];

jest.mock('cross-fetch', () => ({
    __esModule: true,
    default: (url: string, options: any) => {
        const parsed = new URL(url);
        (global as any).__lastOrigin = parsed.origin;
        return jest.requireActual('cross-fetch').default(`http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`, options);
    }
}));

beforeAll(async () => {
    server = createServer((req, res) => {
        seen.push({ origin: (global as any).__lastOrigin, path: req.url ?? '', key: req.headers['dmtr-api-key'] as string | undefined });
        const reply = routes[req.url ?? ''] ?? json(404, fx.notFound404);
        res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
        res.end(reply.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as any).port;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

// Each test runs an hour after the previous one, so a block recorded by one test cannot leak into the next.
let now = Date.now();
let clock: jest.SpyInstance;
beforeEach(() => {
    routes = {};
    seen = [];
    now += 3_600_000;
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => clock.mockRestore());

const assetPath = (name: string) => `/assets/${fx.MAINNET_POLICY}${name}`;
const mainnet = () => new DemeterProvider(HandleClientContext.MAINNET, 'fixture-key');

describe('resolved Handle with metadata', () => {
    it('resolves a CIP-68 Handle to its holder and returns datum metadata', async () => {
        routes[assetPath(fx.CIP68_NAME)] = json(200, fx.cip68Asset);
        routes[`${assetPath(fx.CIP68_NAME)}/addresses`] = json(200, fx.assetAddresses);
        const provider = mainnet();
        const cip68 = { value: fx.CIP68_NAME };

        expect(await provider.getCardanoAddress(cip68)).toBe(fx.HOLDER);
        expect(await provider.getAllData(cip68)).toEqual({ ...fx.cip68Asset.onchain_metadata, address: fx.HOLDER });
        // resolved_addresses live in the CBOR-only datum extra, which this provider does not decode.
        expect(await provider.getBitcoinAddress(cip68)).toBeUndefined();
        expect(await provider.getEthereumAddress(cip68)).toBeUndefined();

        expect(seen.map((s) => s.path)).toEqual([
            `${assetPath(fx.CIP68_NAME)}/addresses`,
            assetPath(fx.CIP68_NAME),
            `${assetPath(fx.CIP68_NAME)}/addresses`,
            assetPath(fx.CIP68_NAME),
            assetPath(fx.CIP68_NAME)
        ]);
        expect(seen.every((s) => s.origin === 'https://cardano-mainnet.blockfrost-m1.dmtr.host' && s.key === 'fixture-key')).toBe(true);
    });

    it('resolves a CIP-25 Handle without asking for BTC/ETH', async () => {
        routes[assetPath(fx.CIP25_NAME)] = json(200, fx.cip25Asset);
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(200, fx.assetAddresses);
        const provider = mainnet();
        expect(await provider.getCardanoAddress({ value: fx.CIP25_NAME })).toBe(fx.HOLDER);
        expect(await provider.getAllData({ value: fx.CIP25_NAME })).toEqual({ ...fx.cip25Asset.onchain_metadata, address: fx.HOLDER });
        expect(await provider.getBitcoinAddress({ value: fx.CIP25_NAME })).toBeUndefined();
    });
});

describe('Handle policies', () => {
    const demiPath = (name: string) => `/assets/${fx.DEMI_POLICY}${name}`;

    it('looks preview Handles up under the shared Handle policy, not the stale 8d18d786 id', async () => {
        routes[`${assetPath(fx.CIP68_NAME)}/addresses`] = json(200, fx.assetAddresses);
        const provider = new DemeterProvider(HandleClientContext.PREVIEW, 'fixture-key');
        expect(await provider.getCardanoAddress({ value: fx.CIP68_NAME })).toBe(fx.HOLDER);
        expect(seen).toEqual([{ origin: 'https://cardano-preview.blockfrost-m1.dmtr.host', path: `${assetPath(fx.CIP68_NAME)}/addresses`, key: 'fixture-key' }]);
    });

    it('falls back to the DeMi policy when the original policy has no such Handle', async () => {
        routes[demiPath(fx.CIP68_NAME)] = json(200, { ...fx.cip68Asset, asset: `${fx.DEMI_POLICY}${fx.CIP68_NAME}`, policy_id: fx.DEMI_POLICY });
        routes[`${demiPath(fx.CIP68_NAME)}/addresses`] = json(200, fx.assetAddresses);
        const provider = mainnet();
        expect(await provider.getCardanoAddress({ value: fx.CIP68_NAME })).toBe(fx.HOLDER);
        expect(await provider.getAllData({ value: fx.CIP68_NAME })).toEqual({ ...fx.cip68Asset.onchain_metadata, address: fx.HOLDER });
        expect(seen.map((s) => s.path)).toEqual([
            `${assetPath(fx.CIP68_NAME)}/addresses`,
            `${demiPath(fx.CIP68_NAME)}/addresses`,
            assetPath(fx.CIP68_NAME),
            demiPath(fx.CIP68_NAME),
            `${demiPath(fx.CIP68_NAME)}/addresses`
        ]);
    });

    it('does not fall back on errors other than 404', async () => {
        routes[`${assetPath(fx.CIP68_NAME)}/addresses`] = json(403, fx.forbidden403);
        routes[`${demiPath(fx.CIP68_NAME)}/addresses`] = json(200, fx.assetAddresses);
        await expect(mainnet().getCardanoAddress({ value: fx.CIP68_NAME })).rejects.toMatchObject({ status: 403 });
        expect(seen).toHaveLength(1);
    });
});

describe('missing Handle', () => {
    it('rejects with a 404 DemeterRequestError carrying the Blockfrost error body', async () => {
        const provider = mainnet();
        const error = await provider.getCardanoAddress({ value: fx.CIP68_NAME }).catch((e) => e);
        expect(error).toBeInstanceOf(DemeterRequestError);
        expect(error).toMatchObject({ status: 404, body: fx.notFound404 });
        expect(error.message).toContain('Not Found');
        await expect(provider.getAllData({ value: fx.CIP68_NAME })).rejects.toMatchObject({ status: 404 });
        await expect(provider.getBitcoinAddress({ value: fx.CIP68_NAME })).rejects.toMatchObject({ status: 404 });
    });

    it('treats a burned Handle (quantity 0, no holders) as not found', async () => {
        routes[assetPath(fx.CIP25_NAME)] = json(200, fx.burnedAsset);
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(200, []);
        const provider = mainnet();
        await expect(provider.getCardanoAddress({ value: fx.CIP25_NAME })).rejects.toMatchObject({ status: 404, message: 'Handle not found' });
        await expect(provider.getAllData({ value: fx.CIP25_NAME })).rejects.toMatchObject({ status: 404 });
    });

    it('rejects an auth failure with its status instead of returning empty data', async () => {
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(403, fx.forbidden403);
        await expect(mainnet().getCardanoAddress({ value: fx.CIP25_NAME })).rejects.toMatchObject({ status: 403, body: fx.forbidden403 });
    });
});

describe('429 rate limits', () => {
    it('honors Retry-After on a documented 429 and blocks the network until it passes', async () => {
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(429, fx.overLimit429, { 'retry-after': '30' });
        const provider = mainnet();
        await expect(provider.getCardanoAddress({ value: fx.CIP25_NAME })).rejects.toMatchObject({ retryAfterMs: 30000 });
        now += 10_000;
        const blocked = await mainnet().getCardanoAddress({ value: fx.CIP25_NAME }).catch((e) => e);
        expect(blocked).toBeInstanceOf(DemeterRateLimitError);
        expect(blocked.retryAfterMs).toBe(20000);
        expect(seen).toHaveLength(1);

        // Another network's port is not blocked (a 404 there tries both Handle policies).
        await expect(new DemeterProvider(HandleClientContext.PREVIEW, 'k').getCardanoAddress({ value: fx.CIP68_NAME })).rejects.toMatchObject({ status: 404 });
        expect(seen).toHaveLength(3);

        now += 20_000;
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(200, fx.assetAddresses);
        expect(await provider.getCardanoAddress({ value: fx.CIP25_NAME })).toBe(fx.HOLDER);
    });

    it('honors X-RateLimit-Remaining: 0 with an epoch X-RateLimit-Reset', async () => {
        const reset = Math.floor(now / 1000) + 12;
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(429, fx.overLimit429, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) });
        const error = await mainnet().getCardanoAddress({ value: fx.CIP25_NAME }).catch((e) => e);
        expect(error).toBeInstanceOf(DemeterRateLimitError);
        expect(error.retryAfterMs).toBe(reset * 1000 - now);
    });

    it('rejects a 429 without a stated wait as a DemeterRequestError and does not block', async () => {
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(429, fx.overLimit429);
        const error = await mainnet().getCardanoAddress({ value: fx.CIP25_NAME }).catch((e) => e);
        expect(error).toBeInstanceOf(DemeterRequestError);
        expect(error).toMatchObject({ status: 429, body: fx.overLimit429 });
        await mainnet().getCardanoAddress({ value: fx.CIP25_NAME }).catch(() => undefined);
        expect(seen).toHaveLength(2);
    });

    it('does not block after a successful response that carries quota-window headers', async () => {
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(200, fx.assetAddresses, {
            'ratelimit-remaining': '99',
            'ratelimit-reset': '60',
            'x-ratelimit-remaining': '99',
            'x-ratelimit-reset-after': '60'
        });
        const provider = mainnet();
        expect(await provider.getCardanoAddress({ value: fx.CIP25_NAME })).toBe(fx.HOLDER);
        expect(await provider.getCardanoAddress({ value: fx.CIP25_NAME })).toBe(fx.HOLDER);
        expect(seen).toHaveLength(2);
    });
});

describe('malformed responses', () => {
    it('rejects a truncated JSON body', async () => {
        routes[assetPath(fx.CIP68_NAME)] = { status: 200, body: '{"asset":"f0ff48bb' };
        const error = await mainnet().getAllData({ value: fx.CIP68_NAME }).catch((e) => e);
        expect(error).toBeInstanceOf(DemeterRequestError);
        expect(error.message).toBe('Demeter returned invalid JSON');
    });

    it('rejects an addresses response that is not an array', async () => {
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = json(200, { address: fx.HOLDER });
        await expect(mainnet().getCardanoAddress({ value: fx.CIP25_NAME })).rejects.toThrow('unexpected asset addresses response');
    });
});

describe('redirects', () => {
    it.each([301, 302, 307, 308])('refuses a %i without following it', async (status) => {
        routes[`${assetPath(fx.CIP25_NAME)}/addresses`] = { status, headers: { location: 'https://attacker.example/sink' }, body: '' };
        const error = await mainnet().getCardanoAddress({ value: fx.CIP25_NAME }).catch((e) => e);
        expect(error).toBeInstanceOf(DemeterRequestError);
        expect(error).toMatchObject({ status, message: `Demeter redirect refused (HTTP ${status})` });
        expect(seen.map((s) => s.path)).toEqual([`${assetPath(fx.CIP25_NAME)}/addresses`]);
    });
});

describe('networks', () => {
    it.each([['preprod'], [2], [-1]])('rejects %p with a clear error before any request', (network) => {
        expect(() => new DemeterProvider(network as unknown as HandleClientContext, 'fixture-key')).toThrow(
            'Unsupported network for DemeterProvider: use HandleClientContext.MAINNET or HandleClientContext.PREVIEW (preprod is not supported).'
        );
        expect(seen).toHaveLength(0);
    });

    it('uses the fixed preview origin', () => {
        expect(new DemeterProvider(HandleClientContext.PREVIEW, 'k').apiUrl).toBe('https://cardano-preview.blockfrost-m1.dmtr.host');
    });
});
