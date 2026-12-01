import { IHandle } from '@koralabs/handles-public-api-interfaces';
import { demeterRequest } from './demeterRequest';
import type { components } from '@blockfrost/openapi';

import { HandleClient } from '../HandleClient.class';
import { HandleClientProvider } from './HandleClientProvider.abstract.class';
import { HEX, HandleClientContext } from '../../types';

export type BlockfrostHandle =
    | ((components['schemas']['onchain_metadata_cip25'] | components['schemas']['onchain_metadata_cip68_nft_222']) & {
          address: string;
      })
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
        if (!origin) throw new Error('Unsupported Demeter network');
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
     * Retrieves the Cardano address for a given handle.
     *
     * @param {HEX} handle - The handle to lookup.
     * @returns {Promise<string>} - A promise that resolves to the Cardano address.
     */
    getCardanoAddress = async (handle: HEX): Promise<string> => {
        const asset = this.asset(handle);
        if (HandleClient.isCIP68(handle)) {
            const data = await this.request<BlockfrostHandle>(`/assets/${asset}`);
            const ada = (data.onchain_metadata as unknown as IHandle | undefined)?.resolved_addresses?.ada;
            if (ada) return ada;
        }
        const addresses = await this.request<components['schemas']['asset_addresses']>(`/assets/${asset}/addresses`);
        return addresses[0].address;
    };

    getBitcoinAddress = async (handle: HEX): Promise<string | undefined> => {
        if (!HandleClient.isCIP68(handle)) return undefined;
        const data = await this.request<BlockfrostHandle>(`/assets/${this.asset(handle)}`);
        return (data.onchain_metadata as unknown as IHandle | undefined)?.resolved_addresses?.btc;
    };

    getEthereumAddress = async (handle: HEX): Promise<string | undefined> => {
        if (!HandleClient.isCIP68(handle)) return undefined;
        const data = await this.request<BlockfrostHandle>(`/assets/${this.asset(handle)}`);
        return (data.onchain_metadata as unknown as IHandle | undefined)?.resolved_addresses?.eth;
    };

    getAllData = async (handle: HEX): Promise<BlockfrostHandle> => {
        const asset = this.asset(handle);
        const data = await this.request<BlockfrostHandle>(`/assets/${asset}`);
        const result: BlockfrostHandle = {
            ...(data?.onchain_metadata as unknown as Partial<IHandle>),
            ...(data?.metadata as {})
        };
        if (!result.resolved_addresses) {
            const addresses = await this.request<components['schemas']['asset_addresses']>(`/assets/${asset}/addresses`);
            result.address = addresses?.[0]?.address;
        }
        return result;
    };

    private asset(handle: HEX): string {
        HandleClient.getNormalizedName(handle);
        return `${HandleClient.policyIds[this.network][0]}${handle.value}`;
    }

}

/** @deprecated Use DemeterProvider with a Demeter key, not a Blockfrost project ID. */
export class BlockfrostProvider extends DemeterProvider {}
export type DemeterHandle = BlockfrostHandle;
