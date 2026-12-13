# Spirit Protocol

Investor-facing MVP of a **Telegram Mini App** for verification, provenance, ownership and
trading of physical artworks.

The MVP demonstrates the end-to-end concept:

> Physical Artwork → Spirit Identity → Verification → Digital Artwork Passport → Provenance
> → Ownership → Marketplace → Purchase → New Ownership

Since release v1.2.0 the Digital Artwork Passport is a real NFT on **TON testnet**: a verified
artwork gets a passport in its owner's wallet, and an artwork with a passport is sold through
a sale contract that hands the NFT to the buyer and pays the seller, the artist and Spirit in
one transaction. The buyer pays from a TON Connect wallet (Tonkeeper / Keeper in testnet mode).
Spec: [docs/release-v1.2.0.md](docs/release-v1.2.0.md).

Mainnet, NFC hardware and other financial infrastructure are still **out of scope**. Everything
that would need them is implemented as a clean mock behind a service interface that a real
implementation can later replace without touching business logic. Artworks without a passport
(the demo data) are still sold through the mock purchase flow.

---

## Tech stack

| Layer      | Choice |
|------------|--------|
| Monorepo   | pnpm workspaces (`apps/*`, `packages/*`), TypeScript project references |
| Backend    | Fastify 5, Prisma 6, PostgreSQL 16, `@fastify/jwt`, Zod |
| Frontend   | React 19, Vite, React Router 7, TanStack Query, Tailwind CSS 4, `lucide-react` |
| Shared     | `@spirit/shared` — Zod schemas, DTO types and enums used by both sides |
| Contracts  | `@spirit/contracts` — Tolk 1.5 contracts, `@ton/sandbox` emulator tests, wrappers used by the API |
| TON        | `@ton/ton` + toncenter (API), `@tonconnect/ui-react` (web), testnet only |
| Runtime    | Node >= 20 (developed on Node 24), pnpm 11 |

---

## Repository layout

```
apps/
  api/                    Fastify backend
    prisma/               schema, migrations, seed
    src/
      app.ts              app builder (plugins + route registration + error handler)
      env.ts              Zod-validated environment
      plugins/            prisma, auth (JWT), services (swappable), domain (business services)
      services/           swappable infrastructure — each has index.ts / types.ts / mock.ts
        blockchain/       mock ownership anchoring (artworks without a passport)
        passport-chain/   TON testnet: mint passports, deploy and read sale contracts (ton.ts / mock.ts)
        hardware-verification/  mock NFC / chip verification
        payment/          mock payment processing
      modules/            business logic, one folder per domain area
        auth/ artworks/ verifications/ provenance/
        listings/ purchases/ collection/ users/ demo/
        passports/        mint queue, metadata JSON (TEP-64), owner sync
        sales/            contract sales: listing, purchase request, chain sync
        wallet/           TON Connect manifest, ton_proof wallet linking
      chain-worker.ts     background loop: mint queue, confirmations, owner and sale sync
  web/                    React Telegram Mini App
    src/
      routes/             collector screens + routes/admin/* panel
      components/          UI components (+ components/admin/*)
      context/            AuthContext, AdminAuthContext
      lib/                apiClient, telegram bridge, formatting
packages/
  shared/                 @spirit/shared — schemas, types, enums
  contracts/              @spirit/contracts — SpiritRegistry, ArtworkPassport, SpiritSale (Tolk)
docker-compose.yml        local PostgreSQL (port 5433)
```

---

## Architecture

Follows the principles in `CLAUDE.md`:

1. **Backend owns business logic.** The frontend is never trusted for status, ownership or
   money-moving operations.
2. **Status, verification status and ownership are separate concepts** — separate columns,
   separate state machines (`ArtworkStatus`, `VerificationStatus`, ownership via
   `currentOwnerId`).
3. **Provenance is an append-only event log** (`ProvenanceEvent`), written by services
   whenever something meaningful happens (created, verified, listed, sold…).
4. **Infrastructure is isolated behind interfaces.** `services/*` each expose
   `create<Thing>Service()` returning an interface; only a `mock` implementation exists, and
   `*_MODE=real` throws `not implemented`. Swapping in a real service is a one-file change.
5. **Dependency wiring** happens in `plugins/domain.ts` (request-time services) and mirrored
   in `prisma/seed.ts` (seed-time). Business services receive their collaborators via the
   constructor.

### On-chain passport and sales (TON testnet)

The backend stays the source of truth for business rules; the chain is the source of truth for
who holds the NFT and where the money went. The frontend only signs requests the backend
prepared, and the backend never trusts the wallet's answer: it waits until the chain shows the
result.

- **Wallet.** The collector connects a wallet in *Wallet* via TON Connect; the API checks the
  `ton_proof` signature and links the address to the user. Mainnet wallets are rejected.
- **Mint.** When a verification is approved and both the owner's and the artist's wallets are
  known, the chain worker sends `mint_passport` to `SpiritRegistry` from the Spirit service
  wallet. The passport NFT lands in the owner's wallet. Metadata is served by the API at
  `/metadata/:spiritId.json`; its SHA-256 is stored in the passport.
- **Owner sync.** If the NFT moves outside the app (e.g. a transfer in Tonkeeper to another
  linked wallet), the worker updates the owner and writes `OWNERSHIP_TRANSFERRED`.
- **Sale.** The owner sets a price in TON; the API deploys a `SpiritSale` contract with fixed
  shares (first sale: Spirit 12%, artist 8%, seller 80%; resale: 2% / 2% / 96%) and the owner
  moves the passport to it from their wallet. The buyer sends price + 0.1 TON; the contract
  gives them the NFT and pays the three addresses in the same transaction. The worker sees the
  result and changes the owner, the listing and the transaction in the database.
- **Cancel.** The seller (or Spirit) cancels; the contract returns the NFT to the seller.

Contracts, operations and the deploy procedure: [packages/contracts/README.md](packages/contracts/README.md).
Environment variables and Railway setup: [DEPLOY.md](DEPLOY.md).

### Request pipeline

```
Fastify
  → cors
  → prismaPlugin        (fastify.prisma)
  → authPlugin          (fastify.authenticate, fastify.requireRole)
  → servicesPlugin      (fastify.services — blockchain/hardware/payment mocks)
  → domainPlugin        (fastify.domain — ArtworksService, VerificationsService, …)
  → module routes       (Zod-parse input → call domain service → return DTO)
  → setErrorHandler     (AppError → typed body, ZodError → 400 VALIDATION_ERROR)
```

---

## Data model (Prisma)

`User`, `Artwork`, `ArtworkImage`, `VerificationRecord`, `ProvenanceEvent`, `Listing`,
`Transaction`, `DemoOperationLog`, `WalletProofPayload`.

Key enums: `UserRole`, `ArtworkStatus`, `VerificationStatus`, `ChainStatus`,
`ProvenanceEventType`, `ListingStatus`, `SaleKind`, `TransactionStatus`.

On-chain state lives next to the business state, never instead of it: `User.walletAddress`,
`Artwork.artistWalletAddress`, `Artwork.chainStatus` / `passportAddress` / `chainOwnerAddress`,
and `Listing.saleContractAddress` / `saleKind` / shares for contract sales. Addresses are stored
in raw form (`0:<hex>`).

---

## API surface

All routes require a JWT (`Authorization: Bearer …`) unless noted. Admin routes additionally
require `role = ADMIN`.

| Method | Path | Notes |
|--------|------|-------|
| GET  | `/health` | public |
| POST | `/auth/telegram` | public — exchanges Telegram `initData` for a JWT |
| POST | `/auth/admin/login` | public — username / password |
| GET  | `/auth/me` | current user |
| GET  | `/artworks` · `/artworks/:id` | catalog + detail (filter by `status`, `ownerId`, `excludeOwnerId`) |
| POST/PATCH | `/artworks`, `/artworks/:id`, `/artworks/:id/status`, `/artworks/:id/owner` | admin |
| POST | `/verifications` | submit an artwork for verification |
| GET  | `/verifications/pending` | admin queue |
| GET  | `/verifications/artwork/:artworkId` | history |
| POST | `/verifications/:id/approve` · `/reject` | admin |
| GET  | `/provenance/:artworkId` | provenance timeline |
| GET/POST/PATCH | `/listings`, `/listings/:id` | marketplace listings; for an artwork with a passport, `POST` deploys a sale contract and the response carries the TON Connect request |
| POST | `/purchases` | mock: initiate; contract sale: returns the TON Connect payment request |
| POST | `/purchases/confirm` | mock purchase only |
| GET  | `/wallet` · POST `/wallet/proof-payload` · POST/DELETE `/wallet/link` | TON Connect wallet linking (`ton_proof`) and the caller's passports |
| GET  | `/tonconnect-manifest.json` | public — TON Connect manifest |
| GET  | `/metadata/:spiritId.json` | public — passport metadata (TEP-64) |
| POST | `/artworks/:id/chain-sync` · `/artworks/:id/mint/retry` | admin — re-read the chain, retry a failed mint |
| GET  | `/admin/transactions` | admin |
| GET  | `/collection` | caller's owned artworks + transactions |
| GET  | `/admin/users` | admin |
| POST | `/admin/demo/seed` · `/reset` · `/clear` · GET `/admin/demo/logs` | demo dataset control |

---

## Frontend

**Collector app** (`max-w-lg`, bottom nav):

| Route | Screen |
|-------|--------|
| `/` | Collection (owned artworks) |
| `/store` | Catalog / marketplace (owned artworks hidden) |
| `/artworks/:id` | Artwork detail — passport (on-chain block with Tonviewer link), provenance timeline, sale panel for the owner, purchase panel for others |
| `/wallet` | TON Connect wallet (testnet) and the passports it holds |
| `/profile` | Profile |

**Admin panel** (`/admin/*`, separate `AdminAuthContext`): login, artworks + create form,
verification queue, transactions, demo data control. The artwork row shows the passport status
(minting / minted / failed) and takes the artist's TON wallet, which is required for minting.

Auth: on launch the app reads Telegram `initData` via `lib/telegram.ts`, posts it to
`/auth/telegram`, and stores the JWT. The UI is pinned to a **fixed light theme** (the
Telegram native header/background are forced white) so a client's dark theme doesn't bleed
into the Mini App chrome.

---

## Running locally

### 1. Prerequisites

- Node >= 20, pnpm 11
- Docker (for PostgreSQL) — or a local Postgres on `localhost:5433`

### 2. Install

```bash
pnpm install
```

### 3. Database

```bash
docker compose up -d          
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
pnpm --filter @spirit/api db:generate
pnpm --filter @spirit/api db:migrate:dev
pnpm db:seed                  
```

### 4. Run

```bash
pnpm dev:api
pnpm dev:web
```

## Scripts

Root (`package.json`):

| Script | Action |
|--------|--------|
| `pnpm dev:api` / `pnpm dev:web` | run one app in watch mode |
| `pnpm build` | `pnpm -r build` |
| `pnpm lint` | `pnpm -r lint` |
| `pnpm test` | `pnpm -r test` (Vitest) |
| `pnpm test:e2e` | web E2E |
| `pnpm db:migrate` / `pnpm db:seed` | Prisma migrate deploy / seed |
| `pnpm format` | Prettier |

## Tests

API tests are integration tests: they boot the Fastify app with mock services and talk to a
real Postgres database. Every test file wipes all tables, so the database name must end in
`_test` (the harness refuses anything else).

```bash
docker compose up -d postgres          # Postgres on localhost:5433
pnpm --filter @spirit/api test          # creates/migrates spirit_test, then runs Vitest
```

To use another database, set `TEST_DATABASE_URL`, e.g.
`TEST_DATABASE_URL=postgresql://spirit:spirit@localhost:5432/spirit_test`.

Smart contract tests need no database or network: they run the Tolk contracts in the
local TON emulator (`@ton/sandbox`). See [packages/contracts/README.md](packages/contracts/README.md).

```bash
pnpm --filter @spirit/contracts test    # compiles .tolk, then runs Vitest
```

CI (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `master`:
install, Prisma generate, API typecheck, build of all packages and `pnpm test` against a
Postgres service container. Lint is not in CI yet because the repo has no ESLint config.

