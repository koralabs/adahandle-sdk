# Ada Handle SDK

Look up Handle addresses and metadata with `@koralabs/adahandle-sdk`. Use the public Handles API from browsers. The optional Demeter provider is for server-side chain reads only; it does not evaluate, sign, or submit transactions.

## Browser and public API usage

No Demeter or hosted Blockfrost credential is needed:

```ts
import HandleClient, { HandleClientContext, KoraLabsProvider } from '@koralabs/adahandle-sdk';

const context = HandleClientContext.MAINNET;
const client = new HandleClient({ context, provider: new KoraLabsProvider(context) });
const address = await client.provider().getCardanoAddress({ value: '64726f706361707461696e' });
```
## Server-side Demeter provider

Provider methods take `{ value: hex }`, not a plain Handle name or a bare hex string. Pass the asset name as hex, with its existing CIP-68 label when applicable (for example `000de14064726f706361707461696e`). Do not prepend the policy ID or add a second label.

`KoraLabsProvider` rejects HTTP, redirect, and decoding failures instead of returning them as Handle data. When the API supplies a wait the runtime can observe, a busy response and subsequent calls from any Handles provider instance reject with `HandlesRateLimitError.retryAfterMs` until the shared deadline. The SDK does not automatically retry or switch providers. A failed read does not prove a Handle is absent.

## Migrating from hosted Blockfrost to 2.0

1. **Select the network explicitly.** This SDK supports `HandleClientContext.PREVIEW` and `HandleClientContext.MAINNET`. It does not support Preprod. Do not derive a network from a key prefix or silently fall back to another network.
2. **Use your application's authorized Demeter Blockfrost-compatible REST port for that network.** A UTxO RPC/Sync or Ogmios credential is not interchangeable. The SDK uses fixed Preview/Mainnet Demeter REST origins, passes the secret only in the `dmtr-api-key` header, and refuses redirects. Do not give it an old `project_id`, reuse a key owned by another application, or expose the secret in browser bundles or logs. The SDK does not convert or provision keys.
3. **Use `DemeterProvider`.** The deprecated `BlockfrostProvider` alias, including its legacy deep import, takes the same explicit network and Demeter key. It no longer contacts hosted Blockfrost. Changing only the import without replacing the old configuration is insufficient.
4. **Update error handling before switching traffic.** HTTP, redirect and decoding failures reject; a failed or incomplete read is not evidence that a Handle is absent. If the provider states a delay, the first busy response and other callers sharing the process hold reject with `DemeterRateLimitError.retryAfterMs`. The SDK does not retry automatically. Do not retry or switch to a sibling lookup before the stated wait expires; defer the work or return the delay to the caller.

```ts
import HandleClient, { DemeterProvider, DemeterRateLimitError, HandleClientContext } from '@koralabs/adahandle-sdk';

export async function lookupOnPreview(demeterRestKey: string, handleAssetNameHex: string) {
    const context = HandleClientContext.PREVIEW;
    const client = new HandleClient({ context, provider: new DemeterProvider(context, demeterRestKey) });
    try {
        return { address: await client.provider().getCardanoAddress({ value: handleAssetNameHex }) };
    } catch (error) {
        if (error instanceof DemeterRateLimitError) return { retryAfterMs: error.retryAfterMs };
        throw error;
    }
}
```

The key parameter comes from server secret configuration for the network shown; it is not a browser or request-supplied value. Before rollout, check the actual port and entitlement with known legacy and CIP-68 Handles, metadata/resolved addresses, errors, and waits. Verify capacity and rollback without hosted Blockfrost. Loopback fixtures are not evidence of live entitlement or provider parity.

### Node.js installation notes

Use a maintained Node.js release with the global Fetch API types (`Headers`). The package has no declared Node.js support range. The 2.0 candidate was verified with clean installations, strict TypeScript and the local provider replay on Node 20.19, 22.23, 24.21 and 26.7. A successful compatibility test is not a support promise for an end-of-life release.

Behavior of the provider:

- Networks: mainnet and preview only. Any other network (including preprod) throws at construction.
- Lookups try the original Handle policy, then the DeMi policy. `getCardanoAddress` returns the Handle's holder address. BTC/ETH resolved addresses are not decoded from CIP-68 datums by this provider; use `KoraLabsProvider` for them.
- Failures reject: `DemeterRequestError` (with `status`, e.g. 404 for a missing or burned Handle, and Blockfrost's error `body`), or `DemeterRateLimitError` (with `retryAfterMs`) when Demeter states a wait. A stated wait (on a 429 or any other failed response, including a busy 503) blocks that network for the whole process until it passes; header deadlines still apply if reading the body fails. Redirects are refused. The SDK does not retry.

See [MIGRATION.md](./MIGRATION.md) for the full upgrade guide.
