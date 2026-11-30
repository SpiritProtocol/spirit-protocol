// ArtworkPassport: one NFT item (TEP-62) per physical artwork.
// Standard part follows the reference NFT item; Spirit fields are verification,
// identity and the event chain. Service operations are accepted only from the
// registry (the collection). Spec: docs/release-v1.2.0.md, block A.

tolk 1.5

import "common"

// ---------- storage ----------

// Before the registry initializes the item, storage holds only index and collection.
struct PassportStorageNotInitialized {
    itemIndex: uint64
    collectionAddress: address
}

struct PassportStorage {
    itemIndex: uint64
    collectionAddress: address
    ownerAddress: address
    content: cell
    identity: Cell<PassportIdentity>
    verification: Cell<PassportVerification>
    eventCount: uint32
    lastEventHash: uint256      // sha256(previous lastEventHash ++ event cell hash)
}

fun PassportStorage.save(self) {
    contract.setData(self.toCell())
}

// The initialized storage has refs (content, identity, verification); the empty one has none.
fun isInitialized(): bool {
    return contract.getData().beginParse().remainingRefsCount() != 0
}

// ---------- events (external out messages) ----------

struct (0x53504501) EvMinted {
    eventIndex: uint32
    at: uint32
    ownerAddress: address
    verifierAddress: address
    chipUidHash: uint256
}

struct (0x53504502) EvVerificationChanged {
    eventIndex: uint32
    at: uint32
    status: uint8
    verifierAddress: address
    evidenceHash: uint256
}

struct (0x53504503) EvMetadataUpdated {
    eventIndex: uint32
    at: uint32
    metadataHash: uint256
    actorAddress: address
}

struct (0x53504504) EvChipRebound {
    eventIndex: uint32
    at: uint32
    chipUidHash: uint256
    verifierAddress: address
}

struct (0x53504505) EvTransferred {
    eventIndex: uint32
    at: uint32
    fromAddress: address
    toAddress: address
}

type PassportEvent = EvMinted | EvVerificationChanged | EvMetadataUpdated | EvChipRebound | EvTransferred

// Emits the event and extends the hash chain. The caller fills eventIndex with
// `storage.eventCount + 1`.
fun PassportStorage.recordEvent(mutate self, event: PassportEvent) {
    val eventCell = event.toCell();
    self.eventCount += 1;
    self.lastEventHash = beginCell()
        .storeUint(self.lastEventHash, 256)
        .storeUint(eventCell.hash(), 256)
        .endCell()
        .beginParse()
        .bitsHash();
    val log = createExternalLogMessage({
        dest: createAddressNone(),
        body: eventCell,
    });
    log.send(SEND_MODE_REGULAR);
}

// ---------- messages ----------

type PassportMessage =
    | InitPassport
    | ApplyVerification
    | ApplyMetadata
    | ApplyChip
    | AskToChangeOwnership
    | RequestStaticData

fun onInternalMessage(in: InMessage) {
    if (!isInitialized()) {
        // The only message an empty passport accepts is InitPassport from the registry.
        val empty = PassportStorageNotInitialized.fromCell(contract.getData());
        assert (in.senderAddress == empty.collectionAddress) throw ERR_NOT_FROM_REGISTRY;
        val init = InitPassport.fromSlice(in.body);
        var storage: PassportStorage = {
            itemIndex: empty.itemIndex,
            collectionAddress: empty.collectionAddress,
            ownerAddress: init.ownerAddress,
            content: init.content,
            identity: init.identity,
            verification: init.verification,
            eventCount: 0,
            lastEventHash: 0,
        };
        val identity = init.identity.load();
        val verification = init.verification.load();
        storage.recordEvent(EvMinted {
            eventIndex: storage.eventCount + 1,
            at: blockchain.now(),
            ownerAddress: init.ownerAddress,
            verifierAddress: verification.verifierAddress,
            chipUidHash: identity.chipUidHash,
        });
        storage.save();
        returnExcess(init.responseAddress, init.queryId, in.valueCoins);
        return;
    }

    val msg = lazy PassportMessage.fromSlice(in.body);
    var storage = PassportStorage.fromCell(contract.getData());

    match (msg) {
        InitPassport => {
            throw ERR_ALREADY_INITIALIZED;
        }

        ApplyVerification => {
            assert (in.senderAddress == storage.collectionAddress) throw ERR_NOT_FROM_REGISTRY;
            val now = blockchain.now();
            storage.verification = PassportVerification {
                status: msg.status,
                verifierAddress: msg.verifierAddress,
                verifiedAt: now,
                evidenceHash: msg.evidenceHash,
            }.toCell();
            storage.recordEvent(EvVerificationChanged {
                eventIndex: storage.eventCount + 1,
                at: now,
                status: msg.status,
                verifierAddress: msg.verifierAddress,
                evidenceHash: msg.evidenceHash,
            });
            storage.save();
            returnExcess(msg.responseAddress, msg.queryId, in.valueCoins);
        }

        ApplyMetadata => {
            assert (in.senderAddress == storage.collectionAddress) throw ERR_NOT_FROM_REGISTRY;
            val now = blockchain.now();
            var identity = storage.identity.load();
            identity.metadataHash = msg.metadataHash;
            storage.identity = identity.toCell();
            storage.content = msg.content;
            // New metadata must be verified again.
            storage.verification = PassportVerification {
                status: STATUS_PENDING,
                verifierAddress: msg.actorAddress,
                verifiedAt: now,
                evidenceHash: 0,
            }.toCell();
            storage.recordEvent(EvMetadataUpdated {
                eventIndex: storage.eventCount + 1,
                at: now,
                metadataHash: msg.metadataHash,
                actorAddress: msg.actorAddress,
            });
            storage.save();
            returnExcess(msg.responseAddress, msg.queryId, in.valueCoins);
        }

        ApplyChip => {
            assert (in.senderAddress == storage.collectionAddress) throw ERR_NOT_FROM_REGISTRY;
            val now = blockchain.now();
            var identity = storage.identity.load();
            identity.chipUidHash = msg.chipUidHash;
            storage.identity = identity.toCell();
            // A new chip must be verified again.
            storage.verification = PassportVerification {
                status: STATUS_PENDING,
                verifierAddress: msg.verifierAddress,
                verifiedAt: now,
                evidenceHash: 0,
            }.toCell();
            storage.recordEvent(EvChipRebound {
                eventIndex: storage.eventCount + 1,
                at: now,
                chipUidHash: msg.chipUidHash,
                verifierAddress: msg.verifierAddress,
            });
            storage.save();
            returnExcess(msg.responseAddress, msg.queryId, in.valueCoins);
        }

        AskToChangeOwnership => {
            assert (in.senderAddress == storage.ownerAddress) throw ERR_NOT_OWNER;
            assert (msg.newOwnerAddress.getWorkchain() == BASECHAIN) throw ERR_INVALID_WORKCHAIN;
            assert (in.valueCoins >= msg.forwardTonAmount + MIN_TRANSFER_VALUE) throw ERR_NOT_ENOUGH_VALUE;

            val oldOwner = storage.ownerAddress;
            storage.ownerAddress = msg.newOwnerAddress;
            storage.recordEvent(EvTransferred {
                eventIndex: storage.eventCount + 1,
                at: blockchain.now(),
                fromAddress: oldOwner,
                toAddress: msg.newOwnerAddress,
            });
            storage.save();

            if (msg.forwardTonAmount > 0) {
                val notify = createMessage({
                    bounce: false,
                    value: msg.forwardTonAmount,
                    dest: msg.newOwnerAddress,
                    body: NotificationForNewOwner {
                        queryId: msg.queryId,
                        oldOwnerAddress: oldOwner,
                        payload: msg.forwardPayload,
                    },
                });
                notify.send(SEND_MODE_PAY_FEES_SEPARATELY);
            }
            if (msg.sendExcessesTo != null) {
                returnExcess(msg.sendExcessesTo, msg.queryId, in.valueCoins);
            }
        }

        RequestStaticData => {
            val reply = createMessage({
                bounce: false,
                value: 0,
                dest: in.senderAddress,
                body: ResponseStaticData {
                    queryId: msg.queryId,
                    itemIndex: storage.itemIndex as uint256,
                    collectionAddress: storage.collectionAddress,
                },
            });
            reply.send(SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
        }

        else => {
            // Plain TON transfers (empty body) are accepted; unknown ops are not.
            assert (in.body.isEmpty()) throw ERR_UNKNOWN_OP;
        }
    }
}

fun onBouncedMessage(in: InMessageBounced) {
    // Nothing to roll back: the passport never sends value it depends on.
}

// ---------- get methods ----------

struct NftData {
    isInitialized: bool
    itemIndex: int
    collectionAddress: address
    ownerAddress: address?
    individualContent: cell?
}

// TEP-62
get fun get_nft_data(): NftData {
    if (!isInitialized()) {
        val empty = PassportStorageNotInitialized.fromCell(contract.getData());
        return {
            isInitialized: false,
            itemIndex: empty.itemIndex,
            collectionAddress: empty.collectionAddress,
            ownerAddress: null,
            individualContent: null,
        };
    }
    val storage = PassportStorage.fromCell(contract.getData());
    return {
        isInitialized: true,
        itemIndex: storage.itemIndex,
        collectionAddress: storage.collectionAddress,
        ownerAddress: storage.ownerAddress,
        individualContent: storage.content,
    };
}

struct PassportData {
    metadataHash: uint256
    chipUidHash: uint256
    artistAddress: address
    verificationStatus: uint8
    verifierAddress: address
    verifiedAt: uint32
    evidenceHash: uint256
    eventCount: uint32
    lastEventHash: uint256
}

get fun get_passport_data(): PassportData {
    assert (isInitialized()) throw ERR_NOT_INITIALIZED;
    val storage = PassportStorage.fromCell(contract.getData());
    val identity = storage.identity.load();
    val verification = storage.verification.load();
    return {
        metadataHash: identity.metadataHash,
        chipUidHash: identity.chipUidHash,
        artistAddress: identity.artistAddress,
        verificationStatus: verification.status,
        verifierAddress: verification.verifierAddress,
        verifiedAt: verification.verifiedAt,
        evidenceHash: verification.evidenceHash,
        eventCount: storage.eventCount,
        lastEventHash: storage.lastEventHash,
    };
}
