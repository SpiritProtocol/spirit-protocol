# @spirit/contracts

TON smart contracts of release v1.2.0, written in [Tolk](https://docs.ton.org/languages/tolk) 1.5.
**Testnet only** in this release. Spec: [docs/release-v1.2.0.md](../../docs/release-v1.2.0.md), blocks A and C.

| Contract | File | Standard |
| --- | --- | --- |
| `SpiritRegistry` — the Spirit NFT collection: verifiers, chip bindings, minting | `contracts/registry.tolk` | TEP-62 collection, TEP-64 content, TEP-66 royalty (0%) |
| `ArtworkPassport` — one NFT per artwork: owner, verification, event chain | `contracts/passport.tolk` | TEP-62 item |
| `SpiritSale` — one contract per listing: holds the passport, takes the payment, splits it | `contracts/sale.tolk` | TEP-62 `ownership_assigned` receiver |
| Shared types, errors, amounts | `contracts/common.tolk` | |

## Commands

```bash
pnpm --filter @spirit/contracts build      # compile .tolk → build/*.json (gitignored)
pnpm --filter @spirit/contracts test       # compile + Vitest in the @ton/sandbox emulator
pnpm --filter @spirit/contracts typecheck
pnpm --filter @spirit/contracts wallet:new     # new testnet service wallet (prints 24 words + address)
```

Tooling: `@ton/tolk-js` (the official Tolk compiler as WASM) + `@ton/sandbox` + Vitest, the same
test runner as the rest of the monorepo. Blueprint is not used: it brings Jest and its own
project layout, and we need only its compiler and emulator, which these packages provide.

## Who can do what

| Operation | Sender | Effect |
| --- | --- | --- |
| `mint_passport` | verifier | Deploys passport `next_item_index` for the owner with status APPROVED; a chip hash can be bound once |
| `set_verification` | verifier | APPROVED / REJECTED / REVOKED + `evidence_hash` |
| `rebind_chip` | verifier | Moves the chip binding (old hash must belong to the item); status → PENDING |
| `update_metadata` | authority | New content and `metadata_hash`; status → PENDING |
| `add_verifier`, `remove_verifier`, `change_authority` | authority | Role management |
| `transfer` (TEP-62) | passport owner | Direct transfer; `ownership_assigned` and `excesses` per standard |

The passport accepts service operations only from the registry. Operations that reach a passport
need at least 0.1 TON; the passport keeps 0.05 TON for storage and returns the rest to the sender
(`excesses`). Registry role operations return the excess too.

Error codes are in `contracts/common.tolk` and mirrored in `wrappers/constants.ts`.

## Sale contract

The API deploys one `SpiritSale` per listing from the service wallet (0.06 TON). The price, the
seller, the three payout addresses and their shares are fixed in the initial data and cannot be
changed; the address is derived from them and a sale id, so the API knows it before deploying.

| State | How it gets there |
| --- | --- |
| `AWAITING_NFT` | Deployed; waits for the seller to transfer the passport to it |
| `ACTIVE` | The passport arrived from the seller (`ownership_assigned` from the expected NFT); excess TON goes back to the seller |
| `SOLD` | `buy` (op `0x53505301`, or an empty body) with value ≥ price + 0.1 TON |
| `CANCELLED` | `cancel` from the seller or the Spirit authority; the passport goes back to the seller |

On `buy` the contract, in one transaction, transfers the passport to the buyer and pays
Spirit `price × spirit_bps / 10000`, the artist `price × artist_bps / 10000` and the seller the
rest; the change returns to the buyer and 0.05 TON stays for storage. A payment below the
minimum, a second buyer, or an NFT from the wrong sender or in the wrong state is refunded.
Shares used by the API: first sale 1200 / 800 bps (12% / 8% / 80%), resale 200 / 200
(2% / 2% / 96%). Getter: `get_sale_data`.

`wrappers/saleCode.ts` holds the compiled code for the API; `pnpm --filter @spirit/contracts build`
regenerates it and CI fails if it is out of date.

## Event chain

Every change of a passport (mint, verification, metadata, chip, transfer) sends an external
message with the event and updates two fields:

```
event_count     += 1
last_event_hash  = sha256(last_event_hash ‖ cell_hash(event))   // 32 + 32 bytes; starts at 0
```

The backend can rebuild the chain from the external messages and compare it with
`get_passport_data`. Event layouts (op, `event_index`, `at`, …) are in `contracts/passport.tolk`.

## Deploy to testnet

The service wallet of Spirit becomes the registry authority and the first verifier.

1. Create the service wallet locally (no wallet app needed) and fund it:
   ```bash
   pnpm --filter @spirit/contracts wallet:new
   ```
   It prints 24 words and a testnet address (`0Q…`). Keep the words in a password manager,
   send the address to the faucet bot [@testgiver_ton_bot](https://t.me/testgiver_ton_bot)
   (2 test TON, once an hour). A Tonkeeper testnet wallet works too if your Tonkeeper
   version still offers testnet.
2. Choose one way to run the deploy:
   - **GitHub Actions (recommended):** add the repository secret `TON_SERVICE_WALLET_MNEMONIC`
     (24 words) and optionally `TON_API_KEY` (toncenter testnet key), then run
     *Actions → Deploy registry to testnet → Run workflow* with the metadata base URL
     (`https://<api-host>/metadata/`).
   - **Locally:**
     ```bash
     TON_SERVICE_WALLET_MNEMONIC="word1 … word24" \
     SPIRIT_METADATA_BASE_URL="https://<api-host>/metadata/" \
     pnpm --filter @spirit/contracts deploy:testnet
     ```
     Add `TON_WALLET_VERSION=v4` for a v4 wallet and `TON_API_KEY=…` to avoid rate limits.
3. The script prints the registry address and a Tonviewer link. Put the address into the API
   secrets as `SPIRIT_REGISTRY_ADDRESS` (used from step 4 of the release).

The deploy is idempotent: the address depends only on the code and the initial config, so a
second run reports the existing registry. Changing the contract code or the metadata URL gives
a new address. The mnemonic is read from the environment only; never commit it.
