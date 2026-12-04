const { HighAvailabilityChainGateway } = require('../../infra/distributed_engine');
const { RedisDeployment } = require('../../infra/redis_deployment');
const { AssetOperations } = require('../../infra/asset_operations');

const crashPoint = process.argv[2];
const execute = HighAvailabilityChainGateway.prototype.executeTx;
const command = RedisDeployment.prototype.command;
const broadcastAsset = HighAvailabilityChainGateway.prototype.ensureAssetBroadcast;

// Stall only the chosen worker at a reproducible point so the parent can kill it.
if (crashPoint === 'chain') {
  HighAvailabilityChainGateway.prototype.executeTx = function (action, payload) {
    if (action !== 'MINT') return execute.call(this, action, payload);
    process.send({ type: 'stalled', orderNo: payload.orderNo });
    return new Promise(() => {});
  };
} else if (crashPoint === 'ack') {
  RedisDeployment.prototype.command = function (...args) {
    if (args[0] !== 'EVAL' || !args[1].includes('XACK')) return command.apply(this, args);
    process.send({ type: 'stalled', messageId: args.at(-1) });
    return new Promise(() => {});
  };
} else if (crashPoint === 'asset-broadcast' || crashPoint === 'asset-signed') {
  HighAvailabilityChainGateway.prototype.ensureAssetBroadcast = async function (raw, hash) {
    if (crashPoint === 'asset-broadcast') await broadcastAsset.call(this, raw, hash);
    process.send({ type: 'stalled', txHash: hash });
    return new Promise(() => {});
  };
} else if (crashPoint === 'asset-standby') {
  const startAssetReconciliation = AssetOperations.prototype.start;
  AssetOperations.prototype.start = function () {
    const enable = message => {
      if (message !== 'start-asset-reconciliation') return;
      process.off('message', enable);
      startAssetReconciliation.call(this);
    };
    process.on('message', enable);
  };
}

const { commerce, testSecret } = require('./commerce');
process.env.SESSION_SECRET = testSecret;
const { server, initDB, closeDB } = require('../../server');

async function start() {
  const assetLeaseMs = process.env.ASSET_CHAIN_EXPECTED_ID === '11155111' ? 30000 : 4200;
  await initDB({ startWorker: crashPoint !== 'http', leaseMs: 1600, assetLeaseMs, ...commerce });
  server.listen(0, '127.0.0.1', () => process.send({ type: 'ready', port: server.address().port }));
  let closing = false;
  async function stop() {
    if (closing) return;
    closing = true;
    if (['ack', 'chain', 'asset-broadcast', 'asset-signed'].includes(crashPoint)) process.exit(0);
    server.close(async () => {
      await closeDB();
      if (process.connected) process.disconnect();
    });
  }
  process.on('message', message => { if (message === 'stop') stop(); });
  process.on('disconnect', stop);
}

start().catch((err) => {
  console.error(err);
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
