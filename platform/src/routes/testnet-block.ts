/**
 * Live block height of Commonworld Testnet (src/testnet-block.ts holds the read and its rules).
 *
 *   GET /v1/testnet/block   the newest block number from the public testnet RPC, as one small JSON document.
 *                           Public, no key, cached briefly like other public reads. The testnet README badge
 *                           reads it with shields.io dynamic/json, which can only GET.
 */
import type { Ctx } from '../context';
import { HttpError, json } from '../http';
import { testnetBlock as readBlock } from '../testnet-block';

export async function testnetBlock(c: Ctx): Promise<Response> {
  try {
    return json(200, await readBlock());
  } catch {
    // A node that cannot answer is reported as such; the badge shows a miss, never a stale or invented height.
    throw new HttpError(503, 'testnet_rpc_unavailable');
  }
}
