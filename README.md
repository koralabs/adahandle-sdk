# adahandle-sdk
SDK for ADA Handle

## Example
```ts
import HandleClient, { KoraLabsProvider, HandleClientOptions, HandleClientContext } from "@koralabs/adahandle-sdk"

const options: HandleClientOptions = {
    context: HandleClientContext.MAINNET,
    provider: new KoraLabsProvider(HandleClientContext.MAINNET)
};

const myClient = new HandleClient(options)

// CIP-25
console.log(await myClient.provider().getCardanoAddress("customHandleName")) // addr123...
console.log(await myClient.provider().getBitcoinAddress("customHandleName")) // undefined

// CIP-68
console.log(await myClient.provider().getCardanoAddress("000de14064726f706361707461696e")) // addr123...
console.log(await myClient.provider().getBitcoinAddress("000de14064726f706361707461696e")) // bc123...
```
## Server-side Demeter provider

For server-side chain reads, create a Blockfrost-compatible REST port at Demeter and pass its key to `new DemeterProvider(HandleClientContext.MAINNET, demeterKey)` (or `PREVIEW`). The provider uses fixed network-specific Demeter hosts and sends the key only in the `dmtr-api-key` header. Never ship this key to browsers; browser clients should use `KoraLabsProvider` as above.

- Networks: mainnet and preview only. Any other network (including preprod) throws at construction.
- Lookups try the original Handle policy, then the DeMi policy. `getCardanoAddress` returns the Handle's holder address. BTC/ETH resolved addresses are not decoded from CIP-68 datums by this provider; use `KoraLabsProvider` for them.
- Failures reject: `DemeterRequestError` (with `status`, e.g. 404 for a missing or burned Handle, and Blockfrost's error `body`), or `DemeterRateLimitError` (with `retryAfterMs`) when Demeter states a wait. A stated wait (on a 429 or any other failed response, including a busy 503) blocks that network for the whole process until it passes; header deadlines still apply if reading the body fails. Redirects are refused. The SDK does not retry.

**Upgrading from 1.x?** 2.0 is a breaking release: `BlockfrostProvider` is now a deprecated alias of `DemeterProvider` and needs a Demeter key, not a Blockfrost project ID. See [MIGRATION.md](./MIGRATION.md).
