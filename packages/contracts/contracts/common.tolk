// Shared types of SpiritRegistry and ArtworkPassport.
// Spec: docs/release-v1.2.0.md, block A.

// ---------- errors ----------

const ERR_NOT_AUTHORITY = 401
const ERR_NOT_OWNER = 401
const ERR_NOT_VERIFIER = 403
const ERR_NOT_FROM_REGISTRY = 405
const ERR_INVALID_ITEM_INDEX = 402
const ERR_CHIP_ALREADY_BOUND = 409
const ERR_CHIP_NOT_BOUND_TO_ITEM = 410
const ERR_INVALID_STATUS = 411
const ERR_ALREADY_INITIALIZED = 412
const ERR_NOT_INITIALIZED = 413
const ERR_NOT_ENOUGH_VALUE = 414
const ERR_INVALID_WORKCHAIN = 333
const ERR_UNKNOWN_OP = 0xFFFF

// ---------- TON amounts ----------

// Every contract keeps at least this much for storage rent.
const MIN_STORAGE_BALANCE = ton("0.05")
// A registry operation that reaches a passport must carry at least this much:
// it covers the passport's storage reserve (on mint), gas and the excess message.
const MIN_PASSPORT_OP_VALUE = ton("0.1")
// Gas and forwarding reserve for a direct transfer, on top of forwardTonAmount.
const MIN_TRANSFER_VALUE = ton("0.03")

// ---------- verification status ----------

const STATUS_PENDING = 0
const STATUS_APPROVED = 1
const STATUS_REJECTED = 2
const STATUS_REVOKED = 3

// ---------- passport data ----------

// What the passport proves about the physical artwork.
struct PassportIdentity {
    metadataHash: uint256       // SHA-256 of the TEP-64 metadata JSON
    chipUidHash: uint256        // SHA-256 of the NFC chip UID
    artistAddress: address      // artist wallet, receives commissions in the sale contract
}

// The latest verification decision.
struct PassportVerification {
    status: uint8               // STATUS_*
    verifierAddress: address    // who set the status
    verifiedAt: uint32          // unix time of the status change
    evidenceHash: uint256       // hash of the verification evidence, 0 when none
}

// ---------- messages: registry -> passport (accepted only from the registry) ----------

struct (0x53500101) InitPassport {
    queryId: uint64
    ownerAddress: address
    content: cell               // TEP-64 individual content (relative metadata path)
    identity: Cell<PassportIdentity>
    verification: Cell<PassportVerification>
    responseAddress: address    // receives the excess TON
}

struct (0x53500102) ApplyVerification {
    queryId: uint64
    status: uint8
    verifierAddress: address
    evidenceHash: uint256
    responseAddress: address
}

struct (0x53500103) ApplyMetadata {
    queryId: uint64
    metadataHash: uint256
    content: cell
    actorAddress: address
    responseAddress: address
}

struct (0x53500104) ApplyChip {
    queryId: uint64
    chipUidHash: uint256
    verifierAddress: address
    responseAddress: address
}

// ---------- standard NFT messages (TEP-62) ----------

struct (0x5fcc3d14) AskToChangeOwnership {
    queryId: uint64
    newOwnerAddress: address
    sendExcessesTo: address?
    customPayload: dict
    forwardTonAmount: coins
    forwardPayload: RemainingBitsAndRefs
}

struct (0x05138d91) NotificationForNewOwner {
    queryId: uint64
    oldOwnerAddress: address
    payload: RemainingBitsAndRefs
}

struct (0xd53276db) ReturnExcessesBack {
    queryId: uint64
}

struct (0x2fcb26a2) RequestStaticData {
    queryId: uint64
}

struct (0x8b771735) ResponseStaticData {
    queryId: uint64
    itemIndex: uint256
    collectionAddress: address
}

// ---------- excess handling ----------

// Keeps max(MIN_STORAGE_BALANCE, balance before this message) on the contract
// and returns everything else that came with the message to `to`.
fun returnExcess(to: address, queryId: uint64, incomingValue: coins) {
    val balanceBefore = contract.getOriginalBalance() - incomingValue;
    reserveToncoinsOnBalance(max(MIN_STORAGE_BALANCE, balanceBefore), RESERVE_MODE_EXACT_AMOUNT);
    val excess = createMessage({
        bounce: false,
        value: 0,
        dest: to,
        body: ReturnExcessesBack { queryId },
    });
    excess.send(SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_IGNORE_ERRORS);
}
