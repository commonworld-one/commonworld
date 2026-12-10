/**
 * The newest block of Commonworld Testnet, read from the public testnet RPC.
 *
 * The RPC speaks JSON-RPC over POST only, and a shields.io dynamic badge can only GET a JSON document, so
 * GET /v1/testnet/block (src/routes/testnet-block.ts) turns one eth_blockNumber call into a small public JSON
 * that the testnet README badge reads, the same way raise.commonworld.one/api/v1/pulse feeds the RAISEs and
 * Muses badges.
 *
 * Read-only: one eth_blockNumber call, no keys, no state. A failure is reported as a failure
 * (503 testnet_rpc_unavailable), never as a made-up or last-seen number.
 */
export const TESTNET_CHAIN_ID = 11111327;
export const TESTNET_RPC_URL = 'https://rpc-testnet.commonworld.one/';
/** A dead or slow node must not hold the request: the badge can retry on its next cache window. */
export const RPC_TIMEOUT_MS = 5000;

export interface TestnetBlock {
  chain_id: number;
  block: number;
  block_hex: string;
  as_of: string;
}

/** eth_blockNumber returns a hex quantity ("0x5d877"); anything else is not a block height. */
export function parseBlockHex(value: unknown): { block: number; block_hex: string } {
  const hex = typeof value === 'string' ? value : '';
  if (!/^0x[0-9a-fA-F]{1,15}$/.test(hex)) throw new Error('rpc_result_not_a_block_number');
  const block = Number.parseInt(hex.slice(2), 16);
  if (!Number.isSafeInteger(block) || block < 0) throw new Error('rpc_result_not_a_block_number');
  return { block, block_hex: `0x${block.toString(16)}` };
}

export async function testnetBlock(
  f: typeof fetch = fetch,
  now: () => Date = () => new Date(),
  rpcUrl: string = TESTNET_RPC_URL
): Promise<TestnetBlock> {
  const res = await f(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`rpc_status_${res.status}`);
  const body = (await res.json()) as { result?: unknown; error?: unknown };
  if (body?.error) throw new Error('rpc_error');
  const { block, block_hex } = parseBlockHex(body?.result);
  return { chain_id: TESTNET_CHAIN_ID, block, block_hex, as_of: now().toISOString() };
}
