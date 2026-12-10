/**
 * Live block height of Commonworld Testnet (src/testnet-block.ts; served as GET /v1/testnet/block).
 *
 * The read is tested against a fake fetch: the route must never depend on the network in a test, and a node that
 * cannot answer must never turn into a number.
 */
import { describe, expect, it } from 'vitest';
import { parseBlockHex, testnetBlock, TESTNET_CHAIN_ID, TESTNET_RPC_URL } from '../src/testnet-block';

interface Call { url: string; init?: RequestInit }

function fakeFetch(answer: () => Response | Promise<Response>, calls: Call[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return answer();
  }) as unknown as typeof fetch;
}

const rpc = (body: unknown, status = 200) =>
  fakeFetch(() => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

const AT = new Date('2026-12-10T20:00:00.000Z');

describe('parseBlockHex', () => {
  it('reads a hex quantity as a number and keeps the node value', () => {
    expect(parseBlockHex('0x5da77')).toEqual({ block: 383607, block_hex: '0x5da77' });
    expect(parseBlockHex('0x0')).toEqual({ block: 0, block_hex: '0x0' });
  });

  it('refuses anything that is not a block number', () => {
    for (const bad of [undefined, null, 383607, '', '383607', '0x', '0xzz', '0x' + 'f'.repeat(16), { result: '0x1' }]) {
      expect(() => parseBlockHex(bad), String(bad)).toThrow('rpc_result_not_a_block_number');
    }
  });
});

describe('testnetBlock', () => {
  it('asks the public testnet RPC for eth_blockNumber over POST and names the chain and the time', async () => {
    const calls: Call[] = [];
    const f = fakeFetch(() => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x5da77' })), calls);
    expect(await testnetBlock(f, () => AT)).toEqual({
      chain_id: TESTNET_CHAIN_ID, block: 383607, block_hex: '0x5da77', as_of: AT.toISOString(),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(TESTNET_RPC_URL);
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] });
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('fails on a JSON-RPC error instead of returning a number', async () => {
    await expect(testnetBlock(rpc({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'nope' } }), () => AT))
      .rejects.toThrow('rpc_error');
  });

  it('fails on a non-200 answer', async () => {
    await expect(testnetBlock(rpc({ result: '0x1' }, 503), () => AT)).rejects.toThrow('rpc_status_503');
  });

  it('fails on a result that is not a block number', async () => {
    await expect(testnetBlock(rpc({ jsonrpc: '2.0', id: 1, result: 'latest' }), () => AT))
      .rejects.toThrow('rpc_result_not_a_block_number');
  });
});
