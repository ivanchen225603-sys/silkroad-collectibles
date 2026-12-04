const crypto = require('crypto');
const { ethers } = require('ethers');

async function reserveStock(db, spuId) {
  return db.get(`
    UPDATE nft_spu
    SET available_stock = available_stock - 1, last_serial = last_serial + 1
    WHERE id = ? AND available_stock > 0
    RETURNING last_serial AS serialNo
  `, [spuId]);
}

class AsyncMintQueue {
  constructor(transaction, worker) {
    this.transaction = transaction;
    this.worker = worker;
    this.active = null;
    this.timer = null;
    this.running = false;
  }

  start() {
    this.running = true;
    this.timer = setInterval(() => this.kick(), 500);
    this.timer.unref();
    this.kick();
  }

  kick() {
    if (!this.running || this.active) return;
    this.active = this.drain()
      .catch((err) => console.error('[AsyncMintQueue]', err.message))
      .finally(() => { this.active = null; });
  }

  async stop() {
    this.running = false;
    clearInterval(this.timer);
    await this.active;
  }

  async drain() {
    while (this.running) {
      const now = Date.now();
      const claim = crypto.randomUUID();
      const order = await this.transaction((db) => db.get(`
        UPDATE trade_order SET mint_claim = ?, mint_retry_at = ?
        WHERE id = (
          SELECT id FROM trade_order WHERE status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NOT NULL
          AND mint_retry_at <= ? ORDER BY id LIMIT 1
        )
        RETURNING *
      `, [claim, now + 30000, now]));
      if (!order) return;

      try {
        await this.worker(order);
      } catch (err) {
        console.error('[AsyncMintQueue]', order.order_no, err.message);
        await this.transaction((db) => db.run(`
          UPDATE trade_order SET mint_retry_at = ?, mint_claim = NULL
          WHERE id = ? AND status = 'QUEUED_FOR_MINT' AND payment_tx_id IS NOT NULL AND mint_claim = ?
        `, [Date.now() + 5000, order.id, claim]));
      }
    }
  }
}

class HighAvailabilityChainGateway {
  constructor(config) {
    this.submit = config.submit || ((work) => work());
    this.contractAddress = config.contractAddress;
    this.rpcUrls = (config.rpcUrls || '').split(',').map((u) => u.trim()).filter(Boolean);
    this.privateKey = config.privateKey || '';
    this.isLive = this.rpcUrls.length > 0 && Boolean(this.privateKey);
    this.blockHeight = 18520400;

    if (this.isLive) {
      const providers = this.rpcUrls.map((url, idx) => ({
        provider: new ethers.JsonRpcProvider(url, undefined, { cacheTimeout: -1 }),
        priority: idx + 1,
        stallTimeout: 1500
      }));
      this.provider = new ethers.FallbackProvider(providers, undefined, { quorum: 1, cacheTimeout: -1 });
      this.wallet = new ethers.Wallet(this.privateKey, this.provider);
      this.contract = new ethers.Contract(this.contractAddress, config.abi, this.wallet);
    }
  }

  async findOrderReceipt(orderNo) {
    const hash = ethers.id(orderNo);
    if (!await this.contract.processedOrders(hash)) return null;
    const events = await this.contract.queryFilter(this.contract.filters.OrderProcessed(hash));
    if (events.length === 0) throw new Error('找不到已处理订单的链上事件');
    return events[0].getTransactionReceipt();
  }

  async findBadgeReceipt({ to, badgeTokenId }) {
    if (await this.contract.balanceOf(to, badgeTokenId) === 0n) return null;
    const events = await this.contract.queryFilter(this.contract.filters.SoulboundBadgeAwarded(to, badgeTokenId));
    if (events.length === 0) throw new Error('找不到已发放勋章的链上事件');
    return events[0].getTransactionReceipt();
  }

  async assetChainRef() {
    const expected = process.env.ASSET_CHAIN_EXPECTED_ID;
    if (expected && (!/^\d+$/.test(expected) || !this.isLive)) throw new Error('链 ID 校验需要真实链配置和有效的 ASSET_CHAIN_EXPECTED_ID');
    if (!this.isLive) return 'simulated';
    const [network, version] = await Promise.all([this.provider.getNetwork(), this.contract.ASSET_OPERATION_VERSION()]);
    if (expected && network.chainId !== BigInt(expected)) throw new Error('RPC 链 ID 与 ASSET_CHAIN_EXPECTED_ID 不一致');
    if (version !== 1n) throw new Error('合约不支持合成与转赠的操作幂等');
    const confirmations = Number(process.env.ASSET_CHAIN_CONFIRMATIONS ?? 1);
    if (!Number.isSafeInteger(confirmations) || confirmations < 1) throw new Error('ASSET_CHAIN_CONFIRMATIONS 必须是正整数');
    this.assetConfirmations = confirmations;
    this.assetNetworkId = network.chainId;
    return `${network.chainId}:${this.contractAddress.toLowerCase()}`;
  }

  async signAssetOperation(kind, operationId, payload) {
    const request = kind === 'SYNTHESIZE'
      ? await this.contract.synthesizeOnce.populateTransaction(operationId, payload.user, payload.burnIds, payload.burnAmounts, payload.targetId)
      : await this.contract.platformTransferOnce.populateTransaction(operationId, payload.from, payload.to, payload.tokenId);
    const transaction = await this.wallet.populateTransaction(request);
    if (transaction.chainId !== this.assetNetworkId) throw new Error('资产交易的链 ID 与启动时校验结果不一致');
    const raw = await this.wallet.signTransaction(transaction);
    return { raw, hash: ethers.keccak256(raw), nonce: transaction.nonce };
  }

  async ensureAssetBroadcast(raw, hash) {
    if (await this.provider.getTransactionReceipt(hash) || await this.provider.getTransaction(hash)) return;
    try {
      await this.provider.broadcastTransaction(raw);
    } catch (err) {
      // A previous sender can have lost the RPC response after acceptance.
      if (!await this.provider.getTransaction(hash)) throw err;
    }
  }

  async assetReceipt(operationId, hash) {
    const receipt = await this.provider.getTransactionReceipt(hash);
    if (!receipt) return null;
    if (this.assetConfirmations > 1 && await this.provider.getBlockNumber() - receipt.blockNumber + 1 < this.assetConfirmations) return null;
    const block = await this.provider.getBlock(receipt.blockNumber);
    if (block?.hash !== receipt.blockHash) return null;
    if (receipt.status === 0) return { reverted: true, txHash: receipt.hash, blockHeight: receipt.blockNumber };
    const event = this.contract.interface.getEvent('AssetOperationProcessed');
    const verified = receipt.status === 1 && receipt.logs.some(log => log.address.toLowerCase() === this.contractAddress.toLowerCase() &&
      log.topics[0] === event.topicHash && log.topics[1] === operationId);
    if (!verified) throw new Error('链上回执缺少匹配的资产操作事件');
    return { txHash: receipt.hash, blockHeight: receipt.blockNumber, nodeStatus: 'LIVE_FALLBACK_OK' };
  }

  async executeTx(action, payload) {
    if (this.isLive) {
      const findReceipt = () => {
        if (payload.orderNo) return this.findOrderReceipt(payload.orderNo);
        if (action === 'SBT_BADGE') return this.findBadgeReceipt(payload);
        return null;
      };
      let receipt = await findReceipt();
      if (!receipt) {
        try {
          const tx = await this.submit(() => {
            if (action === 'MINT') return this.contract.mintCollectible(payload.to, payload.tokenId, payload.serialNo, payload.orderNo);
            if (action === 'OPEN_BOX') return this.contract.openBlindBox(payload.to, payload.boxTokenId, payload.tokenId, payload.serialNo, payload.orderNo);
            if (action === 'SBT_BADGE') return this.contract.mintSoulboundBadge(payload.to, payload.badgeTokenId, payload.albumMask);
            throw new Error(`Unsupported chain action: ${action}`);
          });
          receipt = await tx.wait(1, 15000);
        } catch (err) {
          receipt = await findReceipt();
          if (!receipt) throw err;
        }
      }
      return { txHash: receipt.hash, blockHeight: receipt.blockNumber, nodeStatus: 'LIVE_FALLBACK_OK' };
    }

    await new Promise((resolve) => setTimeout(resolve, 150));
    this.blockHeight += 1;
    const raw = payload.orderNo
      ? `${action}:${JSON.stringify(payload)}`
      : `${action}:${JSON.stringify(payload)}:${crypto.randomUUID()}`;
    return {
      txHash: ethers.id(raw),
      blockHeight: this.blockHeight,
      nodeStatus: 'SIMULATED_HA_OK'
    };
  }
}

module.exports = { reserveStock, AsyncMintQueue, HighAvailabilityChainGateway };
