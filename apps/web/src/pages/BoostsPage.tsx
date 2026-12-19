import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import {
  buildClaimRewardsTx,
  buildStakeTx,
  type BoostDto,
  type BoostPositionDto,
  type LpOrderPoolDto,
} from '@ripsi/sdk';
import { getBoostPositions, getBoosts, getLpOpenPools } from '../lib/api';
import { sendAndConfirmWalletTx } from '../lib/chain';
import { formatUnits, formatUsd, shortenAddress } from '../lib/format';
import { Stat } from '../components/Stat';
import { Badge } from '../components/Badge';
import { Countdown } from '../components/Countdown';
import { AddressPill } from '../components/AddressPill';
import { EmptyState } from '../components/EmptyState';
import { useToast } from '../context/ToastContext';

export function BoostsPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [boosts, setBoosts] = useState<BoostDto[]>([]);
  const [positions, setPositions] = useState<BoostPositionDto[]>([]);
  const [lpPools, setLpPools] = useState<LpOrderPoolDto[]>([]);
  const [tab, setTab] = useState<'boosts' | 'lp-orderbook'>('boosts');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [stakeAmtByBoost, setStakeAmtByBoost] = useState<Record<string, string>>({});

  const loadData = useCallback(async () => {
    const [bRes, lpRes] = await Promise.all([
      getBoosts().catch(() => null),
      getLpOpenPools().catch(() => null),
    ]);
    if (bRes) setBoosts(bRes.boosts);
    if (lpRes) setLpPools(lpRes.pools);

    if (wallet.publicKey) {
      const pRes = await getBoostPositions(wallet.publicKey.toBase58()).catch(() => null);
      if (pRes) setPositions(pRes.positions);
    } else {
      setPositions([]);
    }
  }, [wallet.publicKey]);

  useEffect(() => {
    loadData();
  }, [loadData, lastStreamTick]);

  async function handleStakeBoost(b: BoostDto) {
    if (!wallet.publicKey) return;
    const raw = BigInt(Math.floor((Number(stakeAmtByBoost[b.id] || '0') || 0) * 1e9));
    if (raw <= 0n) return;
    setBusyId(b.id);
    try {
      const tx = buildStakeTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(b.stakePoolAddress),
        stakeMint: new PublicKey(b.lpMint),
        amount: raw,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'LP Boost staked',
        detail: `Staked LP into boost ${shortenAddress(b.id, 4, 4)}.`,
        txSignature: sig,
      });
      setStakeAmtByBoost((m) => ({ ...m, [b.id]: '' }));
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Boost stake failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleClaimBoost(b: BoostDto) {
    if (!wallet.publicKey) return;
    setBusyId(b.id);
    try {
      const tx = buildClaimRewardsTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(b.stakePoolAddress),
        rewardMint: new PublicKey(b.rewardMint),
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Boost rewards claimed',
        txSignature: sig,
      });
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Claim failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <Stat label="Active Boosts" value={String(boosts.filter((b) => b.active).length)} />
        <Stat label="Your Boost Positions" value={wallet.connected ? String(positions.length) : '—'} />
        <Stat label="Open LP Pools" value={String(lpPools.filter((p) => p.eligible).length)} />
        <Stat
          label="Active Range Bands"
          value={String(lpPools.reduce((a, p) => a + p.activeBands, 0))}
        />
      </div>

      <div className="surface-card p-2.5 flex items-center justify-between">
        <div className="inline-flex rounded border border-[var(--line)] bg-[var(--ink-0)] p-0.5">
          <button
            type="button"
            onClick={() => setTab('boosts')}
            className={`rounded px-3 py-1 text-xs font-semibold cursor-pointer ${
              tab === 'boosts'
                ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
                : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
            }`}
          >
            LP Boosts ({boosts.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('lp-orderbook')}
            className={`rounded px-3 py-1 text-xs font-semibold cursor-pointer ${
              tab === 'lp-orderbook'
                ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
                : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
            }`}
          >
            LP Order Book ({lpPools.length})
          </button>
        </div>
      </div>

      {tab === 'boosts' ? (
        boosts.length === 0 ? (
          <EmptyState
            kind="no-positions"
            title="No LP Boost campaigns indexed"
            description="Initialize a reward-funded LP staking pool to launch a Boost."
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {boosts.map((b) => {
              const pos = positions.find((p) => p.boostId === b.id);
              return (
                <article key={b.id} className="surface-card p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-[var(--text-1)]">
                        LP Boost · {b.rewardSymbol}
                      </div>
                      <AddressPill address={b.stakePoolAddress} />
                    </div>
                    <Badge variant={b.active ? 'live' : 'offline'}>
                      {b.active ? 'ACTIVE' : 'ENDED'}
                    </Badge>
                  </div>

                  {b.riskTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {b.riskTags.map((tag) => (
                        <Badge key={tag} variant="tier-5">
                          {tag.replace('_', ' ')}
                        </Badge>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 border-y border-[var(--line)] py-2 text-xs">
                    <div>
                      <div className="text-[10px] uppercase tracking-widest text-[var(--text-3)]">
                        APR
                      </div>
                      <div className="font-num text-sm font-bold text-[var(--brand)]">
                        {b.aprPct != null ? `${b.aprPct.toFixed(1)}%` : '—'}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] uppercase tracking-widest text-[var(--text-3)]">
                        Ends In
                      </div>
                      <Countdown to={b.endAt} />
                    </div>
                  </div>

                  {wallet.connected && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={stakeAmtByBoost[b.id] ?? ''}
                        onChange={(e) =>
                          setStakeAmtByBoost((m) => ({ ...m, [b.id]: e.target.value }))
                        }
                        placeholder="LP amount"
                        className="h-7 flex-1 rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 font-num text-xs text-[var(--text-1)]"
                      />
                      <button
                        type="button"
                        disabled={busyId === b.id}
                        onClick={() => handleStakeBoost(b)}
                        className="h-7 rounded bg-[var(--brand)] px-2.5 text-xs font-bold text-[var(--on-brand)] cursor-pointer"
                      >
                        Stake
                      </button>
                      {pos && BigInt(pos.rewardsOwed) > 0n && (
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => handleClaimBoost(b)}
                          className="h-7 rounded border border-[var(--brand-line)] px-2 text-xs font-bold text-[var(--brand)] cursor-pointer"
                        >
                          Claim
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )
      ) : (
        <div className="surface-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-[var(--ink-1)] border-b border-[var(--line)]">
                <tr className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                  <th className="py-2 pl-3 pr-2">Pool</th>
                  <th className="py-2 px-2 text-right">Liquidity</th>
                  <th className="py-2 px-2 text-right">24h Vol</th>
                  <th className="py-2 px-2 text-right">Squeeze</th>
                  <th className="py-2 px-2 text-right">Active Bands</th>
                  <th className="py-2 pl-2 pr-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {lpPools.map((p) => (
                  <tr key={p.poolAddress} className="h-9 hover:bg-[var(--ink-2)]/70">
                    <td className="pl-3 pr-2 font-bold">
                      <Link
                        to={`/pool/${p.poolAddress}`}
                        className="text-[var(--text-1)] hover:text-[var(--brand)]"
                      >
                        {p.symbol}/{p.quoteSymbol}
                      </Link>
                    </td>
                    <td className="px-2 text-right font-num text-[var(--text-1)]">
                      {formatUsd(p.liquidityUsd)}
                    </td>
                    <td className="px-2 text-right font-num text-[var(--text-2)]">
                      {formatUsd(p.volume24hUsd)}
                    </td>
                    <td className="px-2 text-right font-num text-[var(--brand)]">
                      {p.squeeze.toFixed(2)}
                    </td>
                    <td className="px-2 text-right font-num text-[var(--text-1)]">
                      {p.activeBands}
                    </td>
                    <td className="pl-2 pr-3 text-right">
                      <Badge variant={p.eligible ? 'verified' : 'offline'}>
                        {p.eligible ? 'ELIGIBLE' : p.reasons[0] ?? 'RESTRICTED'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
