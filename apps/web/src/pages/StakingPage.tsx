import { useCallback, useEffect, useRef, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import { getMint } from '@solana/spl-token';
import {
  buildClaimRewardsTx,
  buildStakeTx,
  buildUnstakeTx,
  computePendingStakingRewards,
  type StakePoolDto,
  type UserStakeDto,
} from '@juice-clone/sdk';
import { getStakePools, getStakePositions } from '../lib/api';
import {
  fetchOnChainStakePoolMath,
  fetchOnChainUserStake,
  fetchWalletBalances,
  sendAndConfirmWalletTx,
  type WalletBalances,
} from '../lib/chain';
import { formatDurationSecs, formatUnits, formatUsd, parseUnits, shortenAddress } from '../lib/format';
import { AddressPill } from '../components/AddressPill';
import { useToast } from '../context/ToastContext';

export function StakingPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [pools, setPools] = useState<StakePoolDto[]>([]);
  const [totals, setTotals] = useState<{ usd: number | null; stakers: number }>({
    usd: null,
    stakers: 0,
  });
  const [positions, setPositions] = useState<UserStakeDto[]>([]);
  const [pendingMap, setPendingMap] = useState<Record<string, bigint>>({});
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [amountByPool, setAmountByPool] = useState<Record<string, string>>({});
  const [mintDecimals, setMintDecimals] = useState<Record<string, number>>({});
  const mintDecimalsRef = useRef<Record<string, number>>({});
  const [busyPool, setBusyPool] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  function getMintDecimals(mint: string): number {
    return mintDecimals[mint] ?? balances?.tokens.get(mint)?.decimals ?? 9;
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const loadData = useCallback(async () => {
    try {
      const poolsRes = await getStakePools();
      setPools(poolsRes.pools);
      setTotals({
        usd: poolsRes.totals.stakedValue.usd,
        stakers: poolsRes.totals.stakers,
      });
      setError(null);

      const mintsToFetch = new Set<string>();
      for (const p of poolsRes.pools) {
        if (mintDecimalsRef.current[p.stakeMint] == null) mintsToFetch.add(p.stakeMint);
        if (mintDecimalsRef.current[p.rewardMint] == null) mintsToFetch.add(p.rewardMint);
      }
      if (mintsToFetch.size > 0) {
        const entries = await Promise.all(
          [...mintsToFetch].map(async (mint) => {
            try {
              const info = await getMint(connection, new PublicKey(mint), 'confirmed');
              return [mint, info.decimals] as const;
            } catch {
              return null;
            }
          }),
        );
        const updates: Record<string, number> = {};
        for (const e of entries) {
          if (e) updates[e[0]] = e[1];
        }
        if (Object.keys(updates).length > 0) {
          mintDecimalsRef.current = { ...mintDecimalsRef.current, ...updates };
          setMintDecimals((prev) => ({ ...prev, ...updates }));
        }
      }

      if (wallet.publicKey) {
        const [posRes, bal] = await Promise.all([
          getStakePositions(wallet.publicKey.toBase58()).catch(() => null),
          fetchWalletBalances(connection, wallet.publicKey).catch(() => null),
        ]);
        if (posRes) setPositions(posRes.positions);
        if (bal) setBalances(bal);

        const nextPending: Record<string, bigint> = {};
        const now = Math.floor(Date.now() / 1000);
        await Promise.all(
          poolsRes.pools.map(async (p) => {
            try {
              const poolPk = new PublicKey(p.address);
              const [poolMath, userMath] = await Promise.all([
                fetchOnChainStakePoolMath(connection, poolPk),
                fetchOnChainUserStake(connection, poolPk, wallet.publicKey!),
              ]);
              if (poolMath && userMath) {
                nextPending[p.address] = computePendingStakingRewards(poolMath, userMath, now);
              }
            } catch {
              // ignore transient RPC decode error
            }
          }),
        );
        setPendingMap(nextPending);
      } else {
        setPositions([]);
        setBalances(null);
        setPendingMap({});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Staking API unavailable');
    } finally {
      setLoading(false);
    }
  }, [connection, wallet.publicKey]);

  useEffect(() => {
    loadData();
  }, [loadData, lastStreamTick]);

  async function handleStake(pool: StakePoolDto) {
    if (!wallet.publicKey) return;
    const stakeDecimals = getMintDecimals(pool.stakeMint);
    const raw = parseUnits(amountByPool[pool.address] || '', stakeDecimals);
    const walletStakeBal = balances?.tokens.get(pool.stakeMint)?.amount ?? 0n;
    if (!raw || raw <= 0n || raw > walletStakeBal) return;
    setBusyPool(pool.address);
    try {
      const tx = buildStakeTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(pool.address),
        stakeMint: new PublicKey(pool.stakeMint),
        amount: raw,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Staked successfully',
        detail: `Staked ${formatUnits(raw, stakeDecimals, 4)} tokens.`,
        txSignature: sig,
      });
      setAmountByPool((m) => ({ ...m, [pool.address]: '' }));
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Stake failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyPool(null);
    }
  }

  async function handleUnstake(pool: StakePoolDto, userPos?: UserStakeDto) {
    if (!wallet.publicKey) return;
    const stakeDecimals = getMintDecimals(pool.stakeMint);
    const stakedBal = userPos ? BigInt(userPos.amount) : 0n;
    const raw = parseUnits(amountByPool[pool.address] || '', stakeDecimals);
    if (!raw || raw <= 0n || raw > stakedBal) return;
    setBusyPool(pool.address);
    try {
      const tx = buildUnstakeTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(pool.address),
        stakeMint: new PublicKey(pool.stakeMint),
        amount: raw,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Unstaked successfully',
        detail: `Unstaked ${formatUnits(raw, stakeDecimals, 4)} tokens.`,
        txSignature: sig,
      });
      setAmountByPool((m) => ({ ...m, [pool.address]: '' }));
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Unstake failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyPool(null);
    }
  }

  async function handleClaim(pool: StakePoolDto) {
    if (!wallet.publicKey) return;
    setBusyPool(pool.address);
    try {
      const tx = buildClaimRewardsTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(pool.address),
        rewardMint: new PublicKey(pool.rewardMint),
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Rewards claimed',
        detail: 'Pending staking rewards transferred to your wallet.',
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
      setBusyPool(null);
    }
  }

  return (
    <div className="mx-auto max-w-[1320px] px-4 py-8 sm:px-6 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--text-1)]">
            Staking Farms
          </h1>
          <p className="mt-1.5 text-sm text-[var(--text-2)]">
            Stake LP or single-sided tokens to earn streaming Devnet rewards from{' '}
            <code className="num text-[var(--brand)]">juice_staking</code>.
          </p>
        </div>

        <dl className="flex gap-3">
          <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-1)] px-4 py-2 text-xs">
            <dt className="text-[var(--text-3)]">Active Farms</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--text-1)]">{pools.length}</dd>
          </div>
          <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-1)] px-4 py-2 text-xs">
            <dt className="text-[var(--text-3)]">Total Stakers</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--text-1)]">
              {totals.stakers}
            </dd>
          </div>
          <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-1)] px-4 py-2 text-xs">
            <dt className="text-[var(--text-3)]">Staked TVL</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--brand)]">
              {totals.usd != null ? formatUsd(totals.usd) : '–'}
            </dd>
          </div>
        </dl>
      </header>

      {loading ? (
        <div className="surface-panel p-12 text-center text-sm text-[var(--text-3)]">
          Loading staking pools…
        </div>
      ) : error ? (
        <div className="surface-panel p-8 text-center text-sm text-[var(--down)]">{error}</div>
      ) : pools.length === 0 ? (
        <div className="surface-panel p-12 text-center space-y-2">
          <p className="text-sm font-semibold text-[var(--text-2)]">No staking farms deployed yet</p>
          <p className="text-xs text-[var(--text-3)]">
            Staking pools initialized on Devnet will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {pools.map((pool) => {
            const userPos = positions.find((pos) => pos.pool === pool.address);
            const walletStakeToken = balances?.tokens.get(pool.stakeMint);
            const walletStakeBal = walletStakeToken?.amount ?? 0n;
            const stakeDecimals = getMintDecimals(pool.stakeMint);
            const walletStakeDecimals = walletStakeToken?.decimals ?? stakeDecimals;
            const rewardDecimals = getMintDecimals(pool.rewardMint);
            const stakedBal = userPos ? BigInt(userPos.amount) : 0n;
            const inputStr = amountByPool[pool.address] || '';
            const parsedAmount = parseUnits(inputStr, stakeDecimals);
            const validAmount = parsedAmount != null && parsedAmount > 0n;
            const invalidTypedAmount = inputStr.trim().length > 0 && !validAmount;
            const canStake =
              Boolean(wallet.publicKey) &&
              !pool.paused &&
              busyPool !== pool.address &&
              validAmount &&
              parsedAmount <= walletStakeBal;
            const canUnstake =
              Boolean(wallet.publicKey) &&
              busyPool !== pool.address &&
              validAmount &&
              parsedAmount <= stakedBal;
            const pending =
              pendingMap[pool.address] ?? (userPos ? BigInt(userPos.rewardsOwed) : 0n);
            const timeRemaining =
              pool.periodFinishTs > nowSec ? formatDurationSecs(pool.periodFinishTs - nowSec) : 'Ended';

            return (
              <section key={pool.address} className="surface-panel p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-[var(--brand-wash)] px-2 py-0.5 text-[11px] font-bold uppercase text-[var(--brand)]">
                        {pool.kind} farm
                      </span>
                      {pool.paused && (
                        <span className="rounded bg-[var(--warn-wash)] px-2 py-0.5 text-[11px] font-bold text-[var(--warn)]">
                          Paused
                        </span>
                      )}
                    </div>
                    <h2 className="mt-2 text-base font-bold text-[var(--text-1)]">
                      Stake {shortenAddress(pool.stakeMint)} → Earn {shortenAddress(pool.rewardMint)}
                    </h2>
                    <div className="mt-1">
                      <AddressPill address={pool.address} />
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-xs text-[var(--text-3)]">APR</span>
                    <div className="text-lg font-extrabold num text-[var(--brand)]">
                      {pool.aprPct != null ? `${pool.aprPct.toFixed(1)}%` : '–'}
                    </div>
                  </div>
                </div>

                <dl className="grid grid-cols-3 gap-3 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
                  <div>
                    <dt className="text-[var(--text-3)]">Total Staked</dt>
                    <dd className="mt-0.5 num font-semibold text-[var(--text-1)]">
                      {formatUnits(pool.totalStaked.amount, stakeDecimals, 4)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-3)]">Stakers</dt>
                    <dd className="mt-0.5 num font-semibold text-[var(--text-1)]">
                      {pool.stakers}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-3)]">Emission</dt>
                    <dd className="mt-0.5 num font-semibold text-[var(--text-2)]">
                      {timeRemaining}
                    </dd>
                  </div>
                </dl>

                {wallet.publicKey && (
                  <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-3 text-xs">
                    <div>
                      <span className="text-[var(--text-3)]">Your Staked</span>
                      <div className="mt-0.5 num font-bold text-[var(--text-1)]">
                        {stakedBal > 0n ? (
                          <button
                            type="button"
                            onClick={() =>
                              setAmountByPool((m) => ({
                                ...m,
                                [pool.address]: formatUnits(
                                  stakedBal,
                                  stakeDecimals,
                                  stakeDecimals,
                                ).replace(/,/g, ''),
                              }))
                            }
                            className="hover:text-[var(--brand)]"
                          >
                            {formatUnits(stakedBal, stakeDecimals, 4)}
                          </button>
                        ) : (
                          '0'
                        )}
                      </div>
                    </div>
                    <div>
                      <span className="text-[var(--text-3)]">Pending Rewards</span>
                      <div className="mt-0.5 num font-bold text-[var(--brand)]">
                        {formatUnits(pending, rewardDecimals, 6)}
                      </div>
                    </div>
                  </div>
                )}

                <div className="space-y-2.5">
                  <div className="flex justify-between text-xs text-[var(--text-3)]">
                    <span>Amount</span>
                    {wallet.publicKey && (
                      <button
                        type="button"
                        onClick={() =>
                          setAmountByPool((m) => ({
                            ...m,
                            [pool.address]: formatUnits(
                              walletStakeBal,
                              walletStakeDecimals,
                              walletStakeDecimals,
                            ).replace(/,/g, ''),
                          }))
                        }
                        className="num text-[var(--text-2)] hover:text-[var(--brand)]"
                      >
                        Wallet: {formatUnits(walletStakeBal, walletStakeDecimals, 4)}
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={amountByPool[pool.address] || ''}
                    onChange={(e) =>
                      setAmountByPool((m) => ({ ...m, [pool.address]: e.target.value }))
                    }
                    className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-sm text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
                  />

                  {invalidTypedAmount && (
                    <p className="text-xs text-[var(--warn)]">
                      Enter a valid positive amount.
                    </p>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={!canStake}
                      onClick={() => handleStake(pool)}
                      className="rounded-lg bg-[var(--brand)] py-2 text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] disabled:opacity-40"
                    >
                      Stake
                    </button>
                    <button
                      type="button"
                      disabled={!canUnstake}
                      onClick={() => handleUnstake(pool, userPos)}
                      className="rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] py-2 text-xs font-semibold text-[var(--text-1)] hover:bg-[var(--ink-3)] disabled:opacity-40"
                    >
                      Unstake
                    </button>
                    <button
                      type="button"
                      disabled={!wallet.publicKey || busyPool === pool.address || pending <= 0n}
                      onClick={() => handleClaim(pool)}
                      className="rounded-lg border border-[var(--brand-line)] bg-[var(--brand-wash)] py-2 text-xs font-bold text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--on-brand)] disabled:opacity-40"
                    >
                      Claim
                    </button>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
