# Migrating from 1.x to 2.0

2.0 replaces hosted Blockfrost (blockfrost.io) with Demeter's Blockfrost-compatible REST API for server-side chain reads.

**Who is affected:** only code that constructs `BlockfrostProvider`. In 1.x that class was not exported from the package root, so this means code that deep-imported `@koralabs/adahandle-sdk/classes/providers/BlockfrostProvider.class`. `KoraLabsProvider` (the public Handles API, and the right choice for browsers) is unchanged. Everyone gets the corrected Handle policy IDs (see [Policy IDs](#policy-ids)).

## Removed

- **Hosted Blockfrost access.** The SDK no longer calls `cardano-*.blockfrost.io` or sends a `project_id` header. A Blockfrost project ID (`mainnet…`, `preview…`, `preprod…`) passed to the constructor throws `A Blockfrost project ID cannot be used as a Demeter key`. Keys are not converted automatically.
- **Mutable `apiUrl` and `network`.** `apiUrl` is now a read-only getter that returns the fixed Demeter origin (with no `/api/v0` suffix), and `network` is `readonly`. You can't point the provider at another host.
- **Browser use of the chain provider.** `DemeterProvider`/`BlockfrostProvider` throw `DemeterProvider is server-only` if `window` is defined. Browsers use `KoraLabsProvider`, which needs no key.

## New: a Demeter key and a network

```ts
import { HandleClient, HandleClientContext, DemeterProvider } from '@koralabs/adahandle-sdk';

// Server-side only. Read the key from your server's secret store; never bundle it.
const provider = new DemeterProvider(HandleClientContext.MAINNET, demeterKey);
const client = new HandleClient({ context: HandleClientContext.MAINNET, provider });
```

- Create a **Blockfrost-compatible REST port** in your Demeter project for each network you use (a UTxO RPC or Ogmios port won't work). Pass that port's key. It is sent only in the `dmtr-api-key` header to `https://cardano-mainnet.blockfrost-m1.dmtr.host` or `https://cardano-preview.blockfrost-m1.dmtr.host`.
- Both `DemeterProvider` and the deprecated `BlockfrostProvider` alias are now exported from the package root. Switch deep imports to the root import and rename to `DemeterProvider` when convenient.
- The network must be `HandleClientContext.MAINNET` or `HandleClientContext.PREVIEW`.

## Preprod is not supported

`HandleClientContext` has never had a preprod value, and the SDK has no preprod Handle policy ID. In 1.x, a JavaScript caller who passed another value got a malformed `cardano-undefined.blockfrost.io` URL. In 2.0, any network other than mainnet or preview throws at construction:

```
Unsupported network for DemeterProvider: use HandleClientContext.MAINNET or HandleClientContext.PREVIEW (preprod is not supported).
```

This SDK has no preprod path in any provider, in 1.x or 2.0. Test against preview instead.

## Errors now reject

In 1.x, a failed request was logged and turned into `{}`, which usually surfaced later as a `TypeError` while destructuring. In 2.0 every provider method rejects:

| Situation | Rejection |
| --- | --- |
| Handle does not exist (HTTP 404), or was burned (quantity `0` / no holder) | `DemeterRequestError` with `status: 404` |
| Other HTTP errors (400, 402 daily limit, 403 bad key, 418 banned, 5xx) | `DemeterRequestError` with `status` and `body` (Blockfrost's `{ status_code, error, message }`) |
| 2xx with a body that isn't JSON, or an unexpected shape | `DemeterRequestError` (`Demeter returned invalid JSON`) |
| Any 3xx redirect | `DemeterRequestError` (`Demeter redirect refused`); the redirect is never followed, so the key isn't forwarded |
| HTTP 429 with a stated wait (`Retry-After`, exhausted `X-RateLimit-*`/`RateLimit-*` headers, `retry_after` or `google.rpc.RetryInfo` in the body) | `DemeterRateLimitError` with `retryAfterMs` |
| HTTP 429 without a stated wait | `DemeterRequestError` with `status: 429` |

A stated wait blocks **every** provider instance in the process for that network until it passes. Calls fail immediately with `DemeterRateLimitError` and send no request. A limit on one network doesn't block the other. The SDK never retries; retry after `retryAfterMs` if you want to.

```ts
import { DemeterRateLimitError, DemeterRequestError } from '@koralabs/adahandle-sdk';

try {
    return await provider.getCardanoAddress(handle);
} catch (e) {
    if (e instanceof DemeterRequestError && e.status === 404) return undefined; // no such Handle
    if (e instanceof DemeterRateLimitError) scheduleRetry(e.retryAfterMs);
    throw e;
}
```

These rejections apply to `DemeterProvider`/`BlockfrostProvider`. `KoraLabsProvider`'s error handling is unchanged.

## What the provider returns

- `getCardanoAddress` returns the address that holds the Handle (`/assets/{asset}/addresses`), for both CIP-25 and CIP-68 Handles. This fixes 1.x, where CIP-68 lookups through `BlockfrostProvider` threw.
- `getBitcoinAddress` / `getEthereumAddress` return `undefined` for Handles. Personalized `resolved_addresses` sit in the CIP-68 datum's extra field, which Blockfrost returns only as CBOR (`onchain_metadata_extra`), and this provider doesn't decode it. Use `KoraLabsProvider` for BTC/ETH addresses.
- `getAllData` returns the asset's `onchain_metadata` (merged with off-chain registry `metadata`, if any) plus `address`, the holder.

## Policy IDs

`HandleClient.policyIds` now lists both Handle policies on both networks, original first:

| Network | 1.x | 2.0 |
| --- | --- | --- |
| mainnet | `f0ff48bb…` | `f0ff48bb…`, `6c32db33…` (DeMi) |
| preview | `8d18d786…` (wrong) | `f0ff48bb…`, `6c32db33…` (DeMi) |

- The 1.x preview ID was stale. Preview Handles use the same `f0ff48bb…` policy as mainnet, so `isADAHandle` said no to real preview Handles, and any lookup by preview policy found nothing.
- Handles minted through DeMi (decentralized minting) use the `6c32db33…` policy. `isADAHandle` now accepts it, and `DemeterProvider` tries the original policy first, then DeMi, when the first answers 404. A DeMi Handle costs one extra request.
- `getPolicyIdsByContext` and `getActivePolicyIds` now return two IDs. Code that read only `[0]` still gets the original policy but misses DeMi Handles.

## Consumers in the koralabs org

A search of the koralabs GitHub org (code and `package.json` files) found no repository that imports `@koralabs/adahandle-sdk`, so no internal consumer needs changes. The in-repo demo uses `KoraLabsProvider` and ships no key. External users of the deep-imported `BlockfrostProvider` need the steps above.
