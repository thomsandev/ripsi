import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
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
import { Wallet } from 'lucide-react';
import { getStakePools, getStakePositions } from '../lib/api';
import {
  fetchOnChainStakePoolMath,
  fetchOnChainUserStake,
  fetchWalletBalances,
  sendAndConfirmWalletTx,
  type WalletBalances,
} from '../lib/chain';
import { formatUnits, formatUsd, parseUnits, shortenAddress } from '../lib/format';
import { AddressPill } from '../components/AddressPill';
import { PairIcons } from '../components/TokenIcon';
import { Stat } from '../components/Stat';
import { Badge } from '../components/Badge';
import { Countdown } from '../components/Countdown';
import { StakingSkeleton } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { useToast } from '../context/ToastContext';

function computePoolApr(pool: StakePoolDto, stakeDecimals: number, rewardDecimals: number): number | null {
  if (pool.aprPct != null) return pool.aprPct;
  if (!pool.rewardRateScaled || pool.totalStaked.amount === '0') return null;
  const totalStaked = Number(pool.totalStaked.amount) / 10 ** stakeDecimals;
  const ratePerSec = Number(pool.rewardRateScaled) / 1e12 / 10 ** rewardDecimals;
  if (totalStaked <= 0 || ratePerSec <= 0) return null;
  return ((ratePerSec * 31_536_000) / totalStaked) * 100;
}

export function StakingPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { setVisible } = useWalletModal();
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

  const [selectedPoolAddr, setSelectedPoolAddr] = useState<string>('');
  const [amountStr, setAmountStr] = useState<string>('');
  const [actionMode, setActionMode] = useState<'stake' | 'unstake'>('stake');
  const [mintDecimals, setMintDecimals] = useState<Record<string, number>>({});
  const mintDecimalsRef = useRef<Record<string, number>>({});
  const [busyPool, setBusyPool] = useState<string | null>(null);

  function getMintDecimals(mint: string): number {
    return mintDecimals[mint] ?? balances?.tokens.get(mint)?.decimals ?? 9;
  }

  const loadData = useCallback(async () => {
    try {
      const poolsRes = await getStakePools();
      setPools(poolsRes.pools);
      setTotals({
        usd: poolsRes.totals.stakedValue.usd,
        stakers: poolsRes.totals.stakers,
      });
      setSelectedPoolAddr((prev) => {
        if (prev && poolsRes.pools.some((p) => p.address === prev)) return prev;
        return poolsRes.pools[0]?.address ?? '';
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

  const selectedPool = useMemo(
    () => pools.find((p) => p.address === selectedPoolAddr) ?? pools[0] ?? null,
    [pools, selectedPoolAddr],
  );
  const selectedPos = useMemo(
    () => (selectedPool ? positions.find((pos) => pos.pool === selectedPool.address) : undefined),
    [positions, selectedPool],
  );

  const stakeDecimals = selectedPool ? getMintDecimals(selectedPool.stakeMint) : 9;
  const rewardDecimals = selectedPool ? getMintDecimals(selectedPool.rewardMint) : 9;
  const selectedStakedRaw = selectedPos ? BigInt(selectedPos.amount) : 0n;
  const selectedRewardsRaw = selectedPool
    ? pendingMap[selectedPool.address] ?? BigInt(selectedPos?.rewardsOwed ?? '0')
    : 0n;
  const selectedWalletStakeBal = selectedPool
    ? balances?.tokens.get(selectedPool.stakeMint)?.amount ?? 0n
    : 0n;
  const selectedApr = selectedPool ? computePoolApr(selectedPool, stakeDecimals, rewardDecimals) : null;

  async function handleStake() {
    if (!wallet.publicKey || !selectedPool) return;
    const raw = parseUnits(amountStr, stakeDecimals);
    if (!raw || raw <= 0n || raw > selectedWalletStakeBal) return;
    setBusyPool(selectedPool.address);
    try {
      const tx = buildStakeTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(selectedPool.address),
        stakeMint: new PublicKey(selectedPool.stakeMint),
        amount: raw,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Staked successfully',
        detail: `Staked ${formatUnits(raw, stakeDecimals, 4)} tokens.`,
        txSignature: sig,
      });
      setAmountStr('');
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

  async function handleUnstake() {
    if (!wallet.publicKey || !selectedPool) return;
    const raw = parseUnits(amountStr, stakeDecimals);
    if (!raw || raw <= 0n || raw > selectedStakedRaw) return;
    setBusyPool(selectedPool.address);
    try {
      const tx = buildUnstakeTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(selectedPool.address),
        stakeMint: new PublicKey(selectedPool.stakeMint),
        amount: raw,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Unstaked successfully',
        detail: `Unstaked ${formatUnits(raw, stakeDecimals, 4)} tokens.`,
        txSignature: sig,
      });
      setAmountStr('');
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

  async function handleClaim() {
    if (!wallet.publicKey || !selectedPool) return;
    setBusyPool(selectedPool.address);
    try {
      const tx = buildClaimRewardsTx({
        owner: wallet.publicKey,
        stakePool: new PublicKey(selectedPool.address),
        rewardMint: new PublicKey(selectedPool.rewardMint),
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

  if (loading && pools.length === 0) {
    return <StakingSkeleton />;
  }

  const parsedInput = parseUnits(amountStr, stakeDecimals);
  const maxForMode = actionMode === 'stake' ? selectedWalletStakeBal : selectedStakedRaw;
  const invalidAmount = !parsedInput || parsedInput <= 0n || parsedInput > maxForMode;

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      {/* Top: Your Position Card */}
      <section className="surface-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-1)]">
              Staking Dashboard
            </h1>
            <p className="text-xs text-[var(--text-3)]">
              {selectedPool
                ? `Selected Pool: ${shortenAddress(selectedPool.address, 6, 4)} · Total Stakers: ${totals.stakers}`
                : `Total Stakers: ${totals.stakers} · Global TVL: ${formatUsd(totals.usd)}`}
            </p>
          </div>
          {selectedPool && (
            <Badge variant={selectedPool.paused ? 'offline' : 'live'}>
              {selectedPool.paused ? 'PAUSED' : 'STREAMING'}
            </Badge>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <Stat
            label="Your Amount Staked"
            value={
              wallet.connected && selectedPool
                ? formatUnits(selectedStakedRaw, stakeDecimals, 4)
                : '—'
            }
            sub={selectedPool ? `Mint ${shortenAddress(selectedPool.stakeMint, 4, 3)}` : undefined}
          />
          <Stat
            label="Your Rewards Owed"
            value={
              wallet.connected && selectedPool
                ? formatUnits(selectedRewardsRaw, rewardDecimals, 6)
                : '—'
            }
            sub={selectedPool ? `Reward ${shortenAddress(selectedPool.rewardMint, 4, 3)}` : undefined}
          />
          <Stat
            label="Estimated Pool APR"
            value={selectedApr != null ? `${selectedApr.toFixed(1)}%` : '—'}
            sub={totals.usd != null ? `TVL ${formatUsd(totals.usd)}` : undefined}
          />
        </div>
      </section>

      {error && (
        <div className="rounded border border-[var(--down)]/40 bg-[var(--down-wash)] px-3 py-2 text-xs text-[var(--down)]">
          {error}
        </div>
      )}

      {/* Middle: Pool Selector Table */}
      {pools.length === 0 ? (
        <EmptyState
          kind="no-positions"
          title="No staking pools deployed"
          description="Initialize a staking pool via juice_staking to start streaming rewards."
        />
      ) : (
        <section className="surface-card overflow-hidden">
          <div className="border-b border-[var(--line)] bg-[var(--ink-1)] px-3 py-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
              Select Staking Pool ({pools.length})
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-[var(--ink-1)] border-b border-[var(--line)]">
                <tr className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                  <th className="py-2 pl-3 pr-2">Pool</th>
                  <th className="py-2 px-2">Stake / Reward</th>
                  <th className="py-2 px-2 text-right">Total Staked</th>
                  <th className="py-2 px-2 text-right">APR</th>
                  <th className="py-2 px-2 text-right">Stakers</th>
                  <th className="py-2 px-2 text-right">Your Stake</th>
                  <th className="py-2 pl-2 pr-3 text-right">Period Ends</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {pools.map((p) => {
                  const sDec = getMintDecimals(p.stakeMint);
                  const rDec = getMintDecimals(p.rewardMint);
                  const apr = computePoolApr(p, sDec, rDec);
                  const pos = positions.find((x) => x.pool === p.address);
                  const selected = selectedPool?.address === p.address;

                  return (
                    <tr
                      key={p.address}
                      onClick={() => setSelectedPoolAddr(p.address)}
                      className={`h-9 cursor-pointer transition-colors ${
                        selected ? 'bg-[var(--brand-wash)]' : 'hover:bg-[var(--ink-2)]/70'
                      }`}
                    >
                      <td className="pl-3 pr-2">
                        <div className="flex items-center gap-2">
                          <PairIcons
                            baseSymbol={shortenAddress(p.stakeMint, 3, 0)}
                            baseMint={p.stakeMint}
                            quoteSymbol={shortenAddress(p.rewardMint, 3, 0)}
                            quoteMint={p.rewardMint}
                            size={22}
                            sideBySide
                          />
                          <AddressPill address={p.address} />
                        </div>
                      </td>
                      <td className="px-2 font-num text-[var(--text-2)]">
                        {shortenAddress(p.stakeMint, 4, 3)} → {shortenAddress(p.rewardMint, 4, 3)}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-1)]">
                        {formatUnits(p.totalStaked.amount, sDec, 4)}
                      </td>
                      <td className="px-2 text-right font-num font-semibold text-[var(--brand)]">
                        {apr != null ? `${apr.toFixed(1)}%` : '—'}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-2)]">
                        {p.stakers}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-1)]">
                        {pos ? formatUnits(pos.amount, sDec, 4) : '0.0000'}
                      </td>
                      <td className="pl-2 pr-3 text-right">
                        <Countdown to={p.periodFinishTs} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Bottom: Claim / Stake / Unstake Action Card */}
      {selectedPool && (
        <section className="surface-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-2.5">
            <div className="inline-flex rounded border border-[var(--line)] bg-[var(--ink-0)] p-0.5">
              <button
                type="button"
                onClick={() => setActionMode('stake')}
                className={`rounded px-3 py-1 text-xs font-bold cursor-pointer ${
                  actionMode === 'stake'
                    ? 'bg-[var(--brand)] text-[var(--on-brand)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                }`}
              >
                Stake
              </button>
              <button
                type="button"
                onClick={() => setActionMode('unstake')}
                className={`rounded px-3 py-1 text-xs font-bold cursor-pointer ${
                  actionMode === 'unstake'
                    ? 'bg-[var(--brand)] text-[var(--on-brand)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                }`}
              >
                Unstake
              </button>
            </div>

            <div className="flex items-center gap-3 text-xs">
              <span className="text-[var(--text-3)]">
                Available:{' '}
                <strong className="font-num text-[var(--text-1)]">
                  {formatUnits(maxForMode, stakeDecimals, 4)}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => setAmountStr(formatUnits(maxForMode, stakeDecimals, stakeDecimals))}
                className="rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-0.5 text-[11px] font-semibold text-[var(--brand)] cursor-pointer"
              >
                MAX
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_auto] gap-2.5 items-center">
            <input
              type="text"
              inputMode="decimal"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              placeholder={`Enter ${actionMode} amount...`}
              className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-3 font-num text-sm text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
            />

            {!wallet.connected ? (
              <button
                type="button"
                onClick={() => setVisible(true)}
                className="h-9 inline-flex items-center justify-center gap-1.5 rounded bg-[var(--brand)] px-4 text-xs font-bold text-[var(--on-brand)] cursor-pointer"
              >
                <Wallet className="h-3.5 w-3.5" />
                <span>Connect Wallet</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busyPool === selectedPool.address || invalidAmount}
                  onClick={actionMode === 'stake' ? handleStake : handleUnstake}
                  className="h-9 rounded bg-[var(--brand)] px-5 text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] disabled:opacity-40 cursor-pointer"
                >
                  {busyPool === selectedPool.address
                    ? 'Confirming...'
                    : actionMode === 'stake'
                      ? 'Stake Tokens'
                      : 'Unstake Tokens'}
                </button>
                <button
                  type="button"
                  disabled={busyPool === selectedPool.address || selectedRewardsRaw <= 0n}
                  onClick={handleClaim}
                  className="h-9 rounded border border-[var(--brand-line)] bg-[var(--brand-wash)] px-4 text-xs font-bold text-[var(--brand)] hover:bg-[var(--brand)] hover:text-[var(--on-brand)] disabled:opacity-40 cursor-pointer"
                >
                  Claim {formatUnits(selectedRewardsRaw, rewardDecimals, 4)}
                </button>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
