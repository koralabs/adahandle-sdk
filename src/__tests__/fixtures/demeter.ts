// Response fixtures shaped from the Blockfrost OpenAPI spec (@blockfrost/openapi: schemas `asset`,
// `asset_addresses`, and the documented `{ status_code, error, message }` error responses), which
// Demeter's Blockfrost-compatible REST ports implement. Values are illustrative, not live data.

/** The original Handle policy; the same id on mainnet and preview. */
export const MAINNET_POLICY = 'f0ff48bbb7bbe9d59a40f1ce90e9e9d0ff5002ec48f232b49ca0fb9a';
/** The DeMi (decentralized minting) Handle policy, also the same on every network. */
export const DEMI_POLICY = '6c32db33a422e0bc2cb535bb850b5a6e9a9572222056d6ddc9cbc26e';
/** `$abc` as a CIP-68 (222) asset name. */
export const CIP68_NAME = '000de140616263';
/** `abc` as a CIP-25 asset name. */
export const CIP25_NAME = '616263';

/** GET /assets/{asset} for a CIP-68 Handle. Datum field 0 is `onchain_metadata`; field 2 (extra, holding resolved_addresses) is CBOR only. */
export const cip68Asset = {
    asset: `${MAINNET_POLICY}${CIP68_NAME}`,
    policy_id: MAINNET_POLICY,
    asset_name: CIP68_NAME,
    fingerprint: 'asset1pkpwyknlvul7az0xx8czhl60pyel45rpje4z8w',
    quantity: '1',
    initial_mint_tx_hash: '6804edf9712d2b619edb6ac86861fe93a730693183a262b165fcc1ba1bc99cad',
    mint_or_burn_count: 1,
    onchain_metadata: {
        name: '$abc',
        image: 'ipfs://QmfKyJ4tuvHowwKQCbCHj4L5T3fSj8cjs7Aau8V7BWv226',
        mediaType: 'image/jpeg',
        og: 0,
        og_number: 0,
        rarity: 'basic',
        length: 3,
        characters: 'letters',
        numeric_modifiers: '',
        version: 1
    },
    onchain_metadata_standard: 'CIP68v1',
    onchain_metadata_extra: 'a14e7265736f6c7665645f616464726573736573a1436164614100',
    metadata: null
};

/** GET /assets/{asset} for a CIP-25 Handle (721 metadata). */
export const cip25Asset = {
    ...cip68Asset,
    asset: `${MAINNET_POLICY}${CIP25_NAME}`,
    asset_name: CIP25_NAME,
    onchain_metadata: { name: '$abc', image: 'ipfs://QmfKyJ4tuvHowwKQCbCHj4L5T3fSj8cjs7Aau8V7BWv226', core: { og: 0, prefix: '$', version: 0 } },
    onchain_metadata_standard: 'CIP25v1',
    onchain_metadata_extra: null
};

/** A burned Handle: Blockfrost still knows the asset, but its current quantity is 0. */
export const burnedAsset = { ...cip25Asset, quantity: '0', mint_or_burn_count: 2 };

export const HOLDER = 'addr1qxqs59lphg8g6qndelq8xwqn60ag3aeyfcp33c2kdp46a09re5df3pzwwmyq946axfcejy5n4x0y99wqpgtp2gd0k09qsgy6pz';
/** GET /assets/{asset}/addresses (paged array of { address, quantity }). */
export const assetAddresses = [{ address: HOLDER, quantity: '1' }];

export const notFound404 = { status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' };
export const overLimit429 = { status_code: 429, error: 'Project Over Limit', message: 'Usage is over limit.' };
export const forbidden403 = { status_code: 403, error: 'Forbidden', message: 'Invalid project token.' };
