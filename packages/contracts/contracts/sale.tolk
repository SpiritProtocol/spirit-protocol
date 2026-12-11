// SpiritSale: one contract per listing of an Artwork Passport.
// The seller transfers the passport to this contract, a buyer pays the price,
// and in one transaction the contract hands the passport to the buyer and
// splits the money between Spirit, the artist and the seller.
// Shares and recipients are fixed at deployment. Spec: docs/release-v1.2.0.md, block D.

tolk 1.5

import "common"

// ---------- constants ----------

const BPS_DENOMINATOR = 10000

// The buyer pays this on top of the price; what is not spent comes back as change.
const BUY_GAS_RESERVE = ton("0.1")
// Sent with the passport transfer to the buyer or back to the seller.
const NFT_TRANSFER_VALUE = ton("0.05")
// A cancel message must carry at least this much to move the passport back.
const MIN_CANCEL_VALUE = ton("0.1")

const STATE_AWAITING_NFT = 0
const STATE_ACTIVE = 1
const STATE_SOLD = 2
const STATE_CANCELLED = 3

const ERR_NOT_SELLER_OR_AUTHORITY = 401
const ERR_WRONG_NFT = 405
const ERR_INVALID_SALE_STATE = 411

// ---------- storage ----------

// Who gets the commissions; never changes after deployment.
struct SaleFees {
    spiritAddress: address
    spiritBps: uint16
    artistAddress: address
    artistBps: uint16
}

struct SaleParties {
    registryAddress: address
    authorityAddress: address   // Spirit service wallet, may cancel
    saleId: uint64              // backend listing nonce, makes the address unique
}

struct SaleStorage {
    state: uint8
    price: coins
    nftAddress: address
    sellerAddress: address
    buyerAddress: address?      // set when sold
    soldAt: uint32
    fees: Cell<SaleFees>
    parties: Cell<SaleParties>
}

fun SaleStorage.load() {
    return SaleStorage.fromCell(contract.getData())
}

fun SaleStorage.save(self) {
    contract.setData(self.toCell())
}

fun SaleFees.isValid(self) {
    return self.spiritBps + self.artistBps <= BPS_DENOMINATOR
}

// ---------- messages ----------

// Sent by the service wallet together with the state init.
struct (0x53505300) DeploySale {
    queryId: uint64
}

struct (0x53505301) Buy {
    queryId: uint64
}

struct (0x53505302) CancelSale {
    queryId: uint64
}

type SaleMessage =
    | DeploySale
    | Buy
    | CancelSale
    | NotificationForNewOwner

// ---------- helpers ----------

fun sendNft(nftAddress: address, newOwner: address, queryId: uint64, value: coins, mode: int) {
    val transfer = createMessage({
        bounce: true,
        value,
        dest: nftAddress,
        body: AskToChangeOwnership {
            queryId,
            newOwnerAddress: newOwner,
            sendExcessesTo: newOwner,
            customPayload: null,
            forwardTonAmount: 0,
            forwardPayload: beginCell().endCell().beginParse(),
        },
    });
    transfer.send(mode);
}

fun pay(to: address, amount: coins) {
    if (amount == 0) {
        return;
    }
    val payout = createMessage({
        bounce: false,
        value: amount,
        dest: to,
    });
    payout.send(SEND_MODE_PAY_FEES_SEPARATELY);
}

// Sends the whole incoming value back (minus the fees of this transaction).
fun refund(to: address, queryId: uint64) {
    val back = createMessage({
        bounce: false,
        value: 0,
        dest: to,
        body: ReturnExcessesBack { queryId },
    });
    back.send(SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE | SEND_MODE_IGNORE_ERRORS);
}

fun SaleStorage.buy(mutate self, buyer: address, queryId: uint64, value: coins) {
    val fees = self.fees.load();
    if (self.state != STATE_ACTIVE || value < self.price + BUY_GAS_RESERVE || !fees.isValid()) {
        // Not for sale or not enough money: everything goes back, the passport stays.
        refund(buyer, queryId);
        return;
    }

    self.state = STATE_SOLD;
    self.buyerAddress = buyer;
    self.soldAt = blockchain.now();
    self.save();

    val spiritAmount = self.price * fees.spiritBps / BPS_DENOMINATOR;
    val artistAmount = self.price * fees.artistBps / BPS_DENOMINATOR;
    // The seller gets the rest, including whatever rounding left over.
    val sellerAmount = self.price - spiritAmount - artistAmount;

    sendNft(self.nftAddress, buyer, queryId, NFT_TRANSFER_VALUE, SEND_MODE_PAY_FEES_SEPARATELY);
    pay(fees.spiritAddress, spiritAmount);
    pay(fees.artistAddress, artistAmount);
    pay(self.sellerAddress, sellerAmount);

    // Change: everything above the storage reserve goes back to the buyer.
    reserveToncoinsOnBalance(MIN_STORAGE_BALANCE, RESERVE_MODE_AT_MOST);
    val change = createMessage({
        bounce: false,
        value: 0,
        dest: buyer,
        body: ReturnExcessesBack { queryId },
    });
    change.send(SEND_MODE_CARRY_ALL_BALANCE | SEND_MODE_IGNORE_ERRORS);
}

// ---------- entry points ----------

fun onInternalMessage(in: InMessage) {
    var storage = SaleStorage.load();

    if (in.body.isEmpty()) {
        // A plain transfer is treated as a purchase, so a payment without a
        // payload is never kept by mistake.
        storage.buy(in.senderAddress, 0, in.valueCoins);
        return;
    }

    val msg = lazy SaleMessage.fromSlice(in.body);

    match (msg) {
        DeploySale => {
            // Keeps the value for storage rent; nothing else to do.
        }

        Buy => {
            storage.buy(in.senderAddress, msg.queryId, in.valueCoins);
        }

        NotificationForNewOwner => {
            // Only our passport can tell us we own it.
            assert (in.senderAddress == storage.nftAddress) throw ERR_WRONG_NFT;
            val fees = storage.fees.load();
            if (storage.state != STATE_AWAITING_NFT || msg.oldOwnerAddress != storage.sellerAddress || !fees.isValid()) {
                // Not from the seller, or this sale is over: give the passport back.
                sendNft(storage.nftAddress, msg.oldOwnerAddress, msg.queryId, 0, SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
                return;
            }
            storage.state = STATE_ACTIVE;
            storage.save();
            // The forwarded TON is not needed: back to the seller.
            returnExcess(storage.sellerAddress, msg.queryId, in.valueCoins);
        }

        CancelSale => {
            val parties = storage.parties.load();
            assert (in.senderAddress == storage.sellerAddress || in.senderAddress == parties.authorityAddress) throw ERR_NOT_SELLER_OR_AUTHORITY;
            assert (storage.state == STATE_AWAITING_NFT || storage.state == STATE_ACTIVE) throw ERR_INVALID_SALE_STATE;
            val hadNft = storage.state == STATE_ACTIVE;
            storage.state = STATE_CANCELLED;
            storage.save();
            if (hadNft) {
                assert (in.valueCoins >= MIN_CANCEL_VALUE) throw ERR_NOT_ENOUGH_VALUE;
                sendNft(storage.nftAddress, storage.sellerAddress, msg.queryId, 0, SEND_MODE_CARRY_ALL_REMAINING_MESSAGE_VALUE);
            } else {
                refund(in.senderAddress, msg.queryId);
            }
        }

        else => {
            throw ERR_UNKNOWN_OP;
        }
    }
}

fun onBouncedMessage(in: InMessageBounced) {
    // Payouts and change are sent non-bounceable. A bounced passport transfer
    // would mean the passport rejected a transfer from its owner, which it
    // does not do with NFT_TRANSFER_VALUE; the value simply stays here.
}

// ---------- get methods ----------

struct SaleData {
    state: int
    nftAddress: address
    registryAddress: address
    sellerAddress: address
    price: coins
    spiritAddress: address
    spiritBps: int
    artistAddress: address
    artistBps: int
    authorityAddress: address
    buyerAddress: address?
    soldAt: int
    saleId: int
}

get fun get_sale_data(): SaleData {
    val storage = SaleStorage.load();
    val fees = storage.fees.load();
    val parties = storage.parties.load();
    return {
        state: storage.state,
        nftAddress: storage.nftAddress,
        registryAddress: parties.registryAddress,
        sellerAddress: storage.sellerAddress,
        price: storage.price,
        spiritAddress: fees.spiritAddress,
        spiritBps: fees.spiritBps,
        artistAddress: fees.artistAddress,
        artistBps: fees.artistBps,
        authorityAddress: parties.authorityAddress,
        buyerAddress: storage.buyerAddress,
        soldAt: storage.soldAt,
        saleId: parties.saleId,
    };
}
