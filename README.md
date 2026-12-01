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
## Server-side Demeter provider and migration

For server-side chain reads, create a Blockfrost-compatible REST port at Demeter and pass its key to `new DemeterProvider(HandleClientContext.MAINNET, demeterKey)` (or `PREVIEW`). The provider uses fixed network-specific Demeter hosts and sends the key only in the `dmtr-api-key` header. Never ship this key to browsers; browser clients should use `KoraLabsProvider` as above.

Version 2.0 is a breaking migration: `BlockfrostProvider` remains as a deprecated alias for deep-import callers, but now requires a **Demeter** key, not a hosted Blockfrost project ID. It no longer contacts blockfrost.io. There is no automatic key conversion. The SDK currently supports mainnet and preview only. Provider methods accept hex-encoded asset names as `{ value: hex }`. HTTP and JSON errors now reject instead of being silently converted to empty results. Redirects are rejected rather than forwarding credentials. When Demeter specifies rate-limit delays, the longest observed delay blocks requests in this process until it expires, even if reading the response body fails; `DemeterRateLimitError.retryAfterMs` tells callers how long to wait. The SDK does not retry automatically. Demeter endpoint and metadata compatibility should be verified against your own port before migration.
