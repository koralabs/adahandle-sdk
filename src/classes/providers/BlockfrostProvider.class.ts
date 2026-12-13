import { IHandle } from '@koralabs/handles-public-api-interfaces';
import { DemeterRequestError, demeterRequest } from './demeterRequest';

import { HandleClient } from '../HandleClient.class';
import { HandleClientProvider } from './HandleClientProvider.abstract.class';
import { HEX, HandleClientContext } from '../../types';

// Blockfrost-format asset and holder rows, as far as this provider reads them.
type DemeterAsset = { quantity?: string; onchain_metadata?: unknown; metadata?: unknown } & Record<string, unknown>;
type DemeterAssetAddresses = { address: string; quantity: string }[];

// The CIP-25 and CIP-68 (222) metadata shapes exposed by the previous OpenAPI-based declaration.
type NftMetadata<Text> = {
    name: string;
    image: Text;
    description?: Text;
    mediaType?: string;
    files?: ({ name?: string; mediaType: string; src: string | string[] } & Record<string, unknown>)[];
} & Record<string, unknown>;

export type BlockfrostHandle =
    | ((NftMetadata<string | string[]> | NftMetadata<string>) & { address: string })
    | (Partial<IHandle> & { [key: string]: any });

/** Demeter's Blockfrost-compatible REST API, for server-side use only. */
export class DemeterProvider extends HandleClientProvider<BlockfrostHandle> {
    private readonly headers: Headers;
    private readonly origin: string;
    public get apiUrl(): string { return this.origin; }

    constructor(public readonly network: HandleClientContext, apiKey: string) {
        super();
        if (typeof window !== 'undefined') throw new Error('DemeterProvider is server-only; use KoraLabsProvider in browsers.');
        const origins: Partial<Record<HandleClientContext, string>> = {
            [HandleClientContext.MAINNET]: 'https://cardano-mainnet.blockfrost-m1.dmtr.host',
            [HandleClientContext.PREVIEW]: 'https://cardano-preview.blockfrost-m1.dmtr.host'
        };
        const origin = origins[network];
        if (!origin) {
            throw new Error(
                'Unsupported network for DemeterProvider: use HandleClientContext.MAINNET or HandleClientContext.PREVIEW (preprod is not supported).'
            );
        }
        if (!apiKey || !apiKey.trim()) throw new Error('A Demeter API key is required');
        if (/^(mainnet|preview|preprod)[a-zA-Z0-9]{32}$/.test(apiKey)) {
            throw new Error('A Blockfrost project ID cannot be used as a Demeter key');
        }
        this.origin = origin;
        this.headers = new Headers({ 'dmtr-api-key': apiKey, 'Content-Type': 'application/json' });
    }

    private async request<T>(path: string): Promise<T> {
        return demeterRequest<T>(this.origin, path, this.headers);
    }

    /**
     * Retrieves the Cardano address holding the Handle (from `/assets/{asset}/addresses`).
     *
     * Blockfrost's `onchain_metadata` carries only CIP-68 datum field 0 (name, image, ...). A Handle's
     * `resolved_addresses` live in the datum's extra field, which Blockfrost returns only as CBOR
     * (`onchain_metadata_extra`), so the holder address is the resolved ADA address here.
     *
     * @param {HEX} handle - The handle to lookup.
     * @returns {Promise<string>} - A promise that resolves to the Cardano address.
     * @throws {DemeterRequestError} status 404 when the Handle does not exist or has been burned.
     */
    getCardanoAddress = async (handle: HEX): Promise<string> => this.acrossPolicies(handle, (asset) => this.holder(asset));

    /**
     * Returns `resolved_addresses.btc` only if it appears in `onchain_metadata`. Personalized (CIP-68
     * extra) addresses are not decoded by this provider; use `KoraLabsProvider` for BTC/ETH addresses.
     */
    getBitcoinAddress = async (handle: HEX): Promise<string | undefined> => {
        if (!HandleClient.isCIP68(handle)) return undefined;
        const data = await this.acrossPolicies(handle, (asset) => this.assetInfo(asset));
        return (data.onchain_metadata as unknown as IHandle | undefined)?.resolved_addresses?.btc;
    };

    /** See `getBitcoinAddress`: ETH addresses in the CIP-68 extra field are not decoded by this provider. */
    getEthereumAddress = async (handle: HEX): Promise<string | undefined> => {
        if (!HandleClient.isCIP68(handle)) return undefined;
        const data = await this.acrossPolicies(handle, (asset) => this.assetInfo(asset));
        return (data.onchain_metadata as unknown as IHandle | undefined)?.resolved_addresses?.eth;
    };

    /** `onchain_metadata` and off-chain `metadata` merged, plus `address` (the holder) when no resolved addresses are present. */
    getAllData = async (handle: HEX): Promise<BlockfrostHandle> =>
        this.acrossPolicies(handle, async (asset) => {
            const data = await this.assetInfo(asset);
            const result: BlockfrostHandle = {
                ...(data.onchain_metadata as unknown as Partial<IHandle>),
                ...(data.metadata as {})
            };
            if (!result.resolved_addresses) result.address = await this.holder(asset);
            return result;
        });

    /** Runs `lookup` under each Handle policy in order (original, then DeMi); a 404 moves on to the next policy. */
    private async acrossPolicies<T>(handle: HEX, lookup: (asset: string) => Promise<T>): Promise<T> {
        HandleClient.getNormalizedName(handle);
        let missing: unknown;
        for (const policy of HandleClient.policyIds[this.network]) {
            try {
                return await lookup(`${policy}${handle.value}`);
            } catch (e) {
                if (!(e instanceof DemeterRequestError && e.status === 404)) throw e;
                missing ??= e; // report the original policy's answer (e.g. burned) rather than the fallback's
            }
        }
        throw missing;
    }

    private async assetInfo(asset: string): Promise<DemeterAsset> {
        const data = await this.request<DemeterAsset>(`/assets/${asset}`);
        if (String(data?.quantity) === '0') throw notFound();
        return data;
    }

    private async holder(asset: string): Promise<string> {
        // An NFT has at most one holder, so the first page (default count=100) is enough.
        const addresses = await this.request<DemeterAssetAddresses>(`/assets/${asset}/addresses`);
        if (!Array.isArray(addresses)) throw new DemeterRequestError('Demeter returned an unexpected asset addresses response', 200);
        const held = addresses.find((entry) => typeof entry?.address === 'string' && entry.quantity !== '0');
        if (!held) throw notFound();
        return held.address;
    }


}

const notFound = () =>
    new DemeterRequestError('Handle not found', 404, { status_code: 404, error: 'Not Found', message: 'Handle not found' });

/** @deprecated Use DemeterProvider with a Demeter key, not a Blockfrost project ID. */
export class BlockfrostProvider extends DemeterProvider {}
export type DemeterHandle = BlockfrostHandle;
