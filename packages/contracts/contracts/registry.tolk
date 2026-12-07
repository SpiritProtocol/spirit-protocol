// SpiritRegistry: the Spirit NFT collection (TEP-62, TEP-64, TEP-66).
// Verifiers mint passports and change verification; the authority manages
// metadata, the verifier list and its own role. Every chip can be bound to
// one passport only. Spec: docs/release-v1.2.0.md, block A.

tolk 1.5

import "common"

// ---------- storage ----------

struct RoyaltyParams {
    numerator: uint16
    denominator: uint16
    royaltyAddress: address
}

struct CollectionContent {
    collectionMetadata: cell    // TEP-64 collection content
    commonContent: cell         // prefix of every item's off-chain content (snake string)
}

// Rarely changing parts, in one ref to keep the root cell small.
struct RegistryConfig {
    content: Cell<CollectionContent>
    itemCode: cell
    royaltyParams: Cell<RoyaltyParams>
}

struct RegistryStorage {
    authorityAddress: address
    nextItemIndex: uint64
    verifiers: map<address, bool>
    chipBindings: map<uint256, uint64>      // chip_uid_hash -> item_index
    config: Cell<RegistryConfig>
}

fun RegistryStorage.load() {
    return RegistryStorage.fromCell(contract.getData())
}

fun RegistryStorage.save(self) {
    contract.setData(self.toCell())
}

// Mirrors PassportStorageNotInitialized in passport.tolk: the initial data of
// a passport is its index and the registry address.
struct PassportInitialData {
    itemIndex: uint64
    collectionAddress: address
}

fun calcPassportDeployment(itemIndex: uint64, itemCode: cell): AutoDeployAddress {
    val data: PassportInitialData = {
        itemIndex,
        collectionAddress: contract.getAddress(),
    };
    return {
        stateInit: {
            code: itemCode,
            data: data.toCell(),
        }
    };
}

// ---------- incoming messages ----------

struct MintExtra {
    metadataHash: uint256
    evidenceHash: uint256
    content: cell               // TEP-64 individual content (relative metadata path)
}

struct (0x53500001) MintPassport {
    queryId: uint64
    ownerAddress: address
    artistAddress: address
    chipUidHash: uint256
    extra: Cell<MintExtra>
}

struct (0x53500002) SetVerification {
    queryId: uint64
    itemIndex: uint64
    status: uint8               // APPROVED, REJECTED or REVOKED
    evidenceHash: uint256
}

struct (0x53500003) RebindChip {
    queryId: uint64
    itemIndex: uint64
    oldChipUidHash: uint256
    newChipUidHash: uint256
}

struct (0x53500004) UpdateMetadata {
    queryId: uint64
    itemIndex: uint64
    metadataHash: uint256
    content: cell
}

struct (0x53500005) AddVerifier {
    queryId: uint64
    verifierAddress: address
}

struct (0x53500006) RemoveVerifier {
    queryId: uint64
    verifierAddress: address
}

struct (0x53500007) ChangeAuthority {
    queryId: uint64
    newAuthorityAddress: address
}

// TEP-66
struct (0x693d3950) RequestRoyaltyParams {
    queryId: uint64
}

struct (0xa8cb00ad) ResponseRoyaltyParams {
    queryId: uint64
    royaltyParams: RoyaltyParams
}

type RegistryMessage =
    | MintPassport
    | SetVerification
    | RebindChip
    | UpdateMetadata
    | AddVerifier
    | RemoveVerifier
    | ChangeAuthority
    | RequestRoyaltyParams

fun RegistryStorage.isVerifier(self, addr: address): bool {
    return self.verifiers.exists(addr)
}

// Sends a service message to an existing passport with all the remaining value;
// the passport keeps its storage reserve and returns the excess to the sender.
fun sendToPassport<TBody>(itemIndex: uint64, itemCode: cell, body: TBody) {
    val msg = createMessage({
        bounce: true,
        value: 0,
        dest: calcPassportDeployment(itemIndex, itemCode).calculateAddress(),
        body: body,
    });
    msg.send(SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
}

fun onInternalMessage(in: InMessage) {
    val msg = lazy RegistryMessage.fromSlice(in.body);

    match (msg) {
        MintPassport => {
            var storage = RegistryStorage.load();
            assert (storage.isVerifier(in.senderAddress)) throw ERR_NOT_VERIFIER;
            assert (in.valueCoins >= MIN_PASSPORT_OP_VALUE) throw ERR_NOT_ENOUGH_VALUE;
            assert (msg.ownerAddress.getWorkchain() == BASECHAIN) throw ERR_INVALID_WORKCHAIN;

            val itemIndex = storage.nextItemIndex;
            val isNewChip = storage.chipBindings.addIfNotExists(msg.chipUidHash, itemIndex);
            assert (isNewChip) throw ERR_CHIP_ALREADY_BOUND;
            storage.nextItemIndex += 1;

            val extra = msg.extra.load();
            val config = storage.config.load();
            val identity: PassportIdentity = {
                metadataHash: extra.metadataHash,
                chipUidHash: msg.chipUidHash,
                artistAddress: msg.artistAddress,
            };
            val verification: PassportVerification = {
                status: STATUS_APPROVED,
                verifierAddress: in.senderAddress,
                verifiedAt: blockchain.now(),
                evidenceHash: extra.evidenceHash,
            };
            val deploy = createMessage({
                bounce: true,
                value: 0,
                dest: calcPassportDeployment(itemIndex, config.itemCode),
                body: InitPassport {
                    queryId: msg.queryId,
                    ownerAddress: msg.ownerAddress,
                    content: extra.content,
                    identity: identity.toCell(),
                    verification: verification.toCell(),
                    responseAddress: in.senderAddress,
                },
            });
            deploy.send(SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
            storage.save();
        }

        SetVerification => {
            val storage = RegistryStorage.load();
            assert (storage.isVerifier(in.senderAddress)) throw ERR_NOT_VERIFIER;
            assert (in.valueCoins >= MIN_PASSPORT_OP_VALUE) throw ERR_NOT_ENOUGH_VALUE;
            assert (msg.itemIndex < storage.nextItemIndex) throw ERR_INVALID_ITEM_INDEX;
            assert (msg.status == STATUS_APPROVED || msg.status == STATUS_REJECTED || msg.status == STATUS_REVOKED) throw ERR_INVALID_STATUS;

            sendToPassport(msg.itemIndex, storage.config.load().itemCode, ApplyVerification {
                queryId: msg.queryId,
                status: msg.status,
                verifierAddress: in.senderAddress,
                evidenceHash: msg.evidenceHash,
                responseAddress: in.senderAddress,
            });
        }

        RebindChip => {
            var storage = RegistryStorage.load();
            assert (storage.isVerifier(in.senderAddress)) throw ERR_NOT_VERIFIER;
            assert (in.valueCoins >= MIN_PASSPORT_OP_VALUE) throw ERR_NOT_ENOUGH_VALUE;
            assert (msg.itemIndex < storage.nextItemIndex) throw ERR_INVALID_ITEM_INDEX;

            val bound = storage.chipBindings.get(msg.oldChipUidHash);
            assert (bound.isFound && bound.loadValue() == msg.itemIndex) throw ERR_CHIP_NOT_BOUND_TO_ITEM;
            val isNewChip = storage.chipBindings.addIfNotExists(msg.newChipUidHash, msg.itemIndex);
            assert (isNewChip) throw ERR_CHIP_ALREADY_BOUND;
            storage.chipBindings.delete(msg.oldChipUidHash);
            storage.save();

            sendToPassport(msg.itemIndex, storage.config.load().itemCode, ApplyChip {
                queryId: msg.queryId,
                chipUidHash: msg.newChipUidHash,
                verifierAddress: in.senderAddress,
                responseAddress: in.senderAddress,
            });
        }

        UpdateMetadata => {
            val storage = RegistryStorage.load();
            assert (in.senderAddress == storage.authorityAddress) throw ERR_NOT_AUTHORITY;
            assert (in.valueCoins >= MIN_PASSPORT_OP_VALUE) throw ERR_NOT_ENOUGH_VALUE;
            assert (msg.itemIndex < storage.nextItemIndex) throw ERR_INVALID_ITEM_INDEX;

            sendToPassport(msg.itemIndex, storage.config.load().itemCode, ApplyMetadata {
                queryId: msg.queryId,
                metadataHash: msg.metadataHash,
                content: msg.content,
                actorAddress: in.senderAddress,
                responseAddress: in.senderAddress,
            });
        }

        AddVerifier => {
            var storage = RegistryStorage.load();
            assert (in.senderAddress == storage.authorityAddress) throw ERR_NOT_AUTHORITY;
            storage.verifiers.set(msg.verifierAddress, true);
            storage.save();
            returnExcess(in.senderAddress, msg.queryId, in.valueCoins);
        }

        RemoveVerifier => {
            var storage = RegistryStorage.load();
            assert (in.senderAddress == storage.authorityAddress) throw ERR_NOT_AUTHORITY;
            storage.verifiers.delete(msg.verifierAddress);
            storage.save();
            returnExcess(in.senderAddress, msg.queryId, in.valueCoins);
        }

        ChangeAuthority => {
            var storage = RegistryStorage.load();
            assert (in.senderAddress == storage.authorityAddress) throw ERR_NOT_AUTHORITY;
            storage.authorityAddress = msg.newAuthorityAddress;
            storage.save();
            returnExcess(in.senderAddress, msg.queryId, in.valueCoins);
        }

        RequestRoyaltyParams => {
            val storage = RegistryStorage.load();
            val reply = createMessage({
                bounce: false,
                value: 0,
                dest: in.senderAddress,
                body: ResponseRoyaltyParams {
                    queryId: msg.queryId,
                    royaltyParams: storage.config.load().royaltyParams.load(),
                },
            });
            reply.send(SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
        }

        else => {
            // Plain TON top-ups (empty body) are accepted; unknown ops are not.
            assert (in.body.isEmpty()) throw ERR_UNKNOWN_OP;
        }
    }
}

fun onBouncedMessage(in: InMessageBounced) {
    // A bounced passport message returns its value to the registry; the
    // registry state is not rolled back because every check happens before sending.
}

// ---------- get methods ----------

struct CollectionData {
    nextItemIndex: int
    collectionContent: cell
    ownerAddress: address
}

// TEP-62. The collection owner is the authority.
get fun get_collection_data(): CollectionData {
    val storage = RegistryStorage.load();
    return {
        nextItemIndex: storage.nextItemIndex,
        collectionContent: storage.config.load().content.load().collectionMetadata,
        ownerAddress: storage.authorityAddress,
    };
}

get fun get_nft_address_by_index(itemIndex: int): address {
    val storage = RegistryStorage.load();
    return calcPassportDeployment(itemIndex, storage.config.load().itemCode).calculateAddress();
}

// TEP-64 off-chain content: 0x01 + common prefix + individual content.
get fun get_nft_content(itemIndex: int, individualContent: cell): cell {
    val storage = RegistryStorage.load();
    val content = storage.config.load().content.load();
    return beginCell()
        .storeUint(0x01, 8)
        .storeSlice(content.commonContent.beginParse())
        .storeRef(individualContent)
        .endCell();
}

// TEP-66
get fun royalty_params(): RoyaltyParams {
    val storage = RegistryStorage.load();
    return storage.config.load().royaltyParams.load();
}

get fun is_verifier(addr: address): bool {
    return RegistryStorage.load().isVerifier(addr);
}

// Item index bound to the chip, or -1 when the chip is free.
get fun get_item_by_chip(chipUidHash: uint256): int {
    val bound = RegistryStorage.load().chipBindings.get(chipUidHash);
    return bound.isFound ? bound.loadValue() : -1;
}

get fun get_authority(): address {
    return RegistryStorage.load().authorityAddress;
}
