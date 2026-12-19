import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import {
  buildExtendLockTx,
  buildLockTx,
  buildUnlockTx,
  LOCK_TIERS,
  MAX_FEE_LAMPORTS,
  type LockConfigDto,
  type LockDto,
} from '@ripsi/sdk';
import { Plus, X } from 'lucide-react';
import { getLockConfig, getOwnerLocks, getRecentLocks } from '../lib/api';
import {
  fetchOnChainLockConfig,
  fetchWalletBalances,
  sendAndConfirmWalletTx,
  type WalletTokenBalance,
} from '../lib/chain';
import { formatUnits, parseUnits, shortenAddress } from '../lib/format';
import { AddressPill } from '../components/AddressPill';
import { PairIcons } from '../components/TokenIcon';
import { Badge, type BadgeVariant } from '../components/Badge';
import { Countdown } from '../components/Countdown';
import { LocksGridSkeleton } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { Stat } from '../components/Stat';
import { useToast } from '../context/ToastContext';

type LockSort = 'newest' | 'expiring' | 'amount';

function tierVariant(tier: number): BadgeVariant {
  if (tier >= 0 && tier <= 5) return `tier-${tier}` as BadgeVariant;
  return 'neutral';
}

export function LocksPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [config, setConfig] = useState<LockConfigDto | null>(null);
  const [recentLocks, setRecentLocks] = useState<LockDto[]>([]);
  const [ownerLocks, setOwnerLocks] = useState<LockDto[]>([]);
  const [walletTokens, setWalletTokens] = useState<WalletTokenBalance[]>([]);
  const [loading, setLoading] = useState(true);

  const [viewTab, setViewTab] = useState<'all' | 'mine'>('all');
  const [sortBy, setSortBy] = useState<LockSort>('newest');
  const [showCreate, setShowCreate] = useState(false);

  // Lock form state
  const [lpMintStr, setLpMintStr] = useState('');
  const [poolStr, setPoolStr] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [tier, setTier] = useState(0);
  const [foreverAck, setForeverAck] = useState(false);
  const [foreverTyped, setForeverTyped] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Per-lock actions
  const [busyLock, setBusyLock] = useState<string | null>(null);
  const [extendTierMap, setExtendTierMap] = useState<Record<string, number>>({});
  const [extendForeverMap, setExtendForeverMap] = useState<
    Record<string, { ack: boolean; typed: string }>
  >({});

  const loadData = useCallback(async () => {
    try {
      const [cfgRes, recRes] = await Promise.all([
        getLockConfig().catch(() => null),
        getRecentLocks(50).catch(() => null),
      ]);
      if (cfgRes) setConfig(cfgRes.config);
      if (recRes) setRecentLocks(recRes.locks);

      if (wallet.publicKey) {
        const [ownRes, bal] = await Promise.all([
          getOwnerLocks(wallet.publicKey.toBase58()).catch(() => null),
          fetchWalletBalances(connection, wallet.publicKey).catch(() => null),
        ]);
        if (ownRes) setOwnerLocks(ownRes.locks);
        if (bal) setWalletTokens([...bal.tokens.values()].filter((t) => t.amount > 0n));
      } else {
        setOwnerLocks([]);
        setWalletTokens([]);
      }
    } finally {
      setLoading(false);
    }
  }, [connection, wallet.publicKey]);

  useEffect(() => {
    loadData();
  }, [loadData, lastStreamTick]);

  const trimmedMint = lpMintStr.trim();
  const trimmedPool = poolStr.trim();
  const selectedToken = walletTokens.find((t) => t.mint === trimmedMint);
  const lpDecimals = selectedToken?.decimals ?? 9;
  const parsedAmount = parseUnits(amountStr, lpDecimals);
  const exceedsBalance =
    wallet.publicKey != null &&
    parsedAmount != null &&
    parsedAmount > 0n &&
    selectedToken != null &&
    parsedAmount > selectedToken.amount;

  async function handleCreateLock() {
    if (!wallet.publicKey) return;
    let lpMintPk: PublicKey;
    let poolPk: PublicKey;
    try {
      lpMintPk = new PublicKey(trimmedMint);
      poolPk = new PublicKey(trimmedPool);
    } catch {
      pushToast({
        tone: 'error',
        title: 'Invalid address',
        detail: 'Provide valid public keys for both LP mint and Pool address.',
      });
      return;
    }

    const rawAmount = parseUnits(amountStr, lpDecimals);
    const foreverConfirmed = tier !== 5 || (foreverAck && foreverTyped.trim() === 'FOREVER');
    if (!rawAmount || rawAmount <= 0n || exceedsBalance || !foreverConfirmed) return;

    setSubmitting(true);
    try {
      const onChainCfg = await fetchOnChainLockConfig(connection);
      const tx = buildLockTx({
        owner: wallet.publicKey,
        treasury: onChainCfg.treasury,
        pool: poolPk,
        lpMint: lpMintPk,
        tier,
        amount: rawAmount,
        nonce: BigInt(Date.now()),
        confirmedForever: tier === 5 && foreverConfirmed,
        maxFeeLamports:
          onChainCfg.feeLamports > 0n
            ? tier === 5
              ? onChainCfg.feeLamports * 2n
              : onChainCfg.feeLamports
            : MAX_FEE_LAMPORTS,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'LP Lock created',
        detail: `Locked ${formatUnits(rawAmount, lpDecimals, 4)} LP (${LOCK_TIERS[tier]?.devnetLabel}).`,
        txSignature: sig,
      });
      setAmountStr('');
      setForeverAck(false);
      setForeverTyped('');
      setShowCreate(false);
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Create lock failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExtend(lock: LockDto) {
    if (!wallet.publicKey) return;
    const newTier = extendTierMap[lock.address] ?? Math.min(5, lock.tier + 1);
    const extConfirm = extendForeverMap[lock.address];
    if (newTier === 5 && (!extConfirm?.ack || extConfirm.typed.trim() !== 'FOREVER')) {
      return;
    }
    setBusyLock(lock.address);
    try {
      const onChainCfg = await fetchOnChainLockConfig(connection);
      const tx = buildExtendLockTx({
        owner: wallet.publicKey,
        treasury: onChainCfg.treasury,
        lockRecord: new PublicKey(lock.address),
        newTier,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Lock extended',
        detail: `Extended to ${LOCK_TIERS[newTier]?.devnetLabel}.`,
        txSignature: sig,
      });
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Extend lock failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyLock(null);
    }
  }

  async function handleUnlock(lock: LockDto) {
    if (!wallet.publicKey) return;
    setBusyLock(lock.address);
    try {
      const tx = buildUnlockTx({
        owner: wallet.publicKey,
        lockRecord: new PublicKey(lock.address),
        lpMint: new PublicKey(lock.lpMint),
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'LP Lock unlocked',
        detail: `Withdrew ${formatUnits(lock.amount, lock.lpDecimals, 4)} LP.`,
        txSignature: sig,
      });
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Unlock failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyLock(null);
    }
  }

  const displayedLocks = useMemo(() => {
    const source = viewTab === 'mine' ? ownerLocks : recentLocks;
    return [...source].sort((a, b) => {
      if (sortBy === 'newest') {
        return b.startAt - a.startAt;
      }
      if (sortBy === 'expiring') {
        const aExp = a.forever || a.unlockAt == null ? Number.MAX_SAFE_INTEGER : a.unlockAt;
        const bExp = b.forever || b.unlockAt == null ? Number.MAX_SAFE_INTEGER : b.unlockAt;
        return aExp - bExp;
      }
      const aAmt = BigInt(a.amount);
      const bAmt = BigInt(b.amount);
      return bAmt > aAmt ? 1 : bAmt < aAmt ? -1 : 0;
    });
  }, [viewTab, ownerLocks, recentLocks, sortBy]);

  const nowSec = Math.floor(Date.now() / 1000);
  const myAddr = wallet.publicKey?.toBase58() ?? '';

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      {/* Top Stats Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <Stat label="Recent Locks" value={String(recentLocks.length)} />
        <Stat label="My Locks" value={wallet.connected ? String(ownerLocks.length) : '—'} />
        <Stat
          label="Lock Fee"
          value={config ? `${(Number(config.feeLamports) / 1e9).toFixed(4)} SOL` : '—'}
          sub="2x for Tier 5"
        />
        <Stat label="Status" value={config?.pausedNew ? 'PAUSED' : 'ACTIVE'} />
      </div>

      {/* Controls Bar */}
      <div className="surface-card p-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded border border-[var(--line)] bg-[var(--ink-0)] p-0.5">
            <button
              type="button"
              onClick={() => setViewTab('all')}
              className={`rounded px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                viewTab === 'all'
                  ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
                  : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
              }`}
            >
              All Locks ({recentLocks.length})
            </button>
            <button
              type="button"
              onClick={() => setViewTab('mine')}
              className={`rounded px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                viewTab === 'mine'
                  ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
                  : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
              }`}
            >
              My Locks ({ownerLocks.length})
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
              Sort
            </span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LockSort)}
              aria-label="Sort locks"
              className="h-8 rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 text-xs text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
            >
              <option value="newest">Newest</option>
              <option value="expiring">Expiring Soon</option>
              <option value="amount">Amount</option>
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex h-8 items-center gap-1.5 rounded bg-[var(--brand)] px-3 text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] cursor-pointer"
        >
          {showCreate ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
          <span>{showCreate ? 'Close' : 'New LP Lock'}</span>
        </button>
      </div>

      {/* Collapsible New Lock Form */}
      {showCreate && (
        <section className="surface-card p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Pool Address
              </label>
              <input
                type="text"
                value={poolStr}
                onChange={(e) => setPoolStr(e.target.value)}
                placeholder="AMM Pool Pubkey"
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2.5 font-num text-xs text-[var(--text-1)]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                LP Mint
              </label>
              <input
                type="text"
                value={lpMintStr}
                onChange={(e) => setLpMintStr(e.target.value)}
                placeholder="Pool LP Mint Pubkey"
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2.5 font-num text-xs text-[var(--text-1)]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                LP Amount
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={amountStr}
                onChange={(e) => setAmountStr(e.target.value)}
                placeholder="0.00"
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2.5 font-num text-xs text-[var(--text-1)]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Duration Tier
              </label>
              <select
                value={tier}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setTier(next);
                  if (next !== 5) {
                    setForeverAck(false);
                    setForeverTyped('');
                  }
                }}
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 text-xs text-[var(--text-1)]"
              >
                {LOCK_TIERS.map((t) => (
                  <option key={t.tier} value={t.tier}>
                    Tier {t.tier}: {t.devnetLabel} {t.tier === 5 ? '(2x Fee)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {tier === 5 && (
            <div className="space-y-2 rounded border border-[var(--warn)]/40 bg-[var(--warn-wash)] p-3 text-xs">
              <p className="font-semibold text-[var(--warn)]">
                Irreversible Forever Lock (2x fee): LP tokens locked at Tier 5 can never be unlocked
                or withdrawn.
              </p>
              <label className="flex items-center gap-2 text-[var(--text-1)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={foreverAck}
                  onChange={(e) => setForeverAck(e.target.checked)}
                  className="accent-[var(--warn)]"
                />
                <span>I understand this lock is permanent and cannot be undone</span>
              </label>
              <input
                type="text"
                value={foreverTyped}
                onChange={(e) => setForeverTyped(e.target.value)}
                placeholder='Type "FOREVER" to confirm'
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2.5 font-num text-xs text-[var(--text-1)]"
              />
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              disabled={
                !wallet.connected ||
                submitting ||
                !parsedAmount ||
                exceedsBalance ||
                (tier === 5 && (!foreverAck || foreverTyped.trim() !== 'FOREVER'))
              }
              onClick={handleCreateLock}
              className="h-8 rounded bg-[var(--brand)] px-4 text-xs font-bold text-[var(--on-brand)] disabled:opacity-40 cursor-pointer"
            >
              {submitting ? 'Locking...' : 'Lock LP Tokens'}
            </button>
          </div>
        </section>
      )}

      {/* Card Grid */}
      {loading ? (
        <LocksGridSkeleton cards={6} />
      ) : displayedLocks.length === 0 ? (
        <EmptyState
          kind={viewTab === 'mine' && !wallet.connected ? 'not-connected' : 'no-locks'}
          title={
            viewTab === 'mine' && !wallet.connected
              ? 'Wallet not connected'
              : 'No LP locks found'
          }
          description="Create an LP lock from here or directly from any Pool Detail page."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {displayedLocks.map((lock) => {
            const isOwner = myAddr !== '' && lock.owner === myAddr;
            const canUnlock =
              isOwner &&
              lock.status !== 'unlocked' &&
              !lock.forever &&
              lock.unlockAt != null &&
              lock.unlockAt <= nowSec;
            const canExtend =
              isOwner && lock.status !== 'unlocked' && !lock.forever && lock.tier < 5;
            const nextTier = extendTierMap[lock.address] ?? Math.min(5, lock.tier + 1);

            return (
              <article key={lock.address} className="surface-card p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <PairIcons
                      baseSymbol={shortenAddress(lock.lpMint, 3, 0)}
                      baseMint={lock.lpMint}
                      quoteSymbol="SOL"
                      size={24}
                      sideBySide
                    />
                    <div className="min-w-0">
                      <Link
                        to={`/pool/${lock.pool}`}
                        className="text-sm font-bold text-[var(--text-1)] hover:text-[var(--brand)] truncate block"
                      >
                        Pool {shortenAddress(lock.pool, 4, 4)}
                      </Link>
                      <span className="font-num text-[11px] text-[var(--text-3)]">
                        LP {shortenAddress(lock.lpMint, 4, 4)}
                      </span>
                    </div>
                  </div>
                  <Badge variant={tierVariant(lock.tier)}>
                    Tier {lock.tier} · {LOCK_TIERS[lock.tier]?.devnetLabel ?? 'Lock'}
                  </Badge>
                </div>

                <div className="flex items-baseline justify-between border-y border-[var(--line)] py-2">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                      Locked Amount
                    </div>
                    <div className="font-num text-base font-bold text-[var(--text-1)]">
                      {formatUnits(lock.amount, lock.lpDecimals, 4)} LP
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                      Time Remaining
                    </div>
                    {lock.status === 'unlocked' ? (
                      <span className="font-num text-xs font-semibold text-[var(--text-3)]">
                        UNLOCKED
                      </span>
                    ) : (
                      <Countdown to={lock.unlockAt ?? 0} isForever={lock.forever} />
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 text-[var(--text-3)]">
                    <span className="text-[10px] uppercase tracking-widest">Owner</span>
                    <AddressPill address={lock.owner} />
                  </div>
                  <AddressPill address={lock.address} />
                </div>

                {(canExtend || canUnlock) && (
                  <div className="space-y-2 pt-1 border-t border-[var(--line)]">
                    <div className="flex items-center gap-2">
                      {canExtend && (
                        <>
                          <select
                            value={nextTier}
                            onChange={(e) => {
                              const nt = Number(e.target.value);
                              setExtendTierMap((m) => ({
                                ...m,
                                [lock.address]: nt,
                              }));
                              if (nt !== 5) {
                                setExtendForeverMap((m) => {
                                  const next = { ...m };
                                  delete next[lock.address];
                                  return next;
                                });
                              }
                            }}
                            className="h-7 flex-1 rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 text-xs text-[var(--text-1)]"
                          >
                            {LOCK_TIERS.filter((t) => t.tier > lock.tier).map((t) => (
                              <option key={t.tier} value={t.tier}>
                                Tier {t.tier} ({t.devnetLabel})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={
                              busyLock === lock.address ||
                              (nextTier === 5 &&
                                (!extendForeverMap[lock.address]?.ack ||
                                  extendForeverMap[lock.address]?.typed.trim() !== 'FOREVER'))
                            }
                            onClick={() => handleExtend(lock)}
                            className="h-7 rounded border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 text-xs font-semibold text-[var(--text-1)] hover:border-[var(--brand)] disabled:opacity-40 cursor-pointer"
                          >
                            Extend
                          </button>
                        </>
                      )}
                      {canUnlock && (
                        <button
                          type="button"
                          disabled={busyLock === lock.address}
                          onClick={() => handleUnlock(lock)}
                          className="h-7 rounded bg-[var(--brand)] px-3 text-xs font-bold text-[var(--on-brand)] cursor-pointer"
                        >
                          Unlock
                        </button>
                      )}
                    </div>
                    {canExtend && nextTier === 5 && (
                      <div className="space-y-1.5 rounded border border-[var(--warn)]/40 bg-[var(--warn-wash)] p-2 text-[11px]">
                        <label className="flex items-center gap-1.5 text-[var(--text-1)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(extendForeverMap[lock.address]?.ack)}
                            onChange={(e) =>
                              setExtendForeverMap((m) => ({
                                ...m,
                                [lock.address]: {
                                  ack: e.target.checked,
                                  typed: m[lock.address]?.typed ?? '',
                                },
                              }))
                            }
                            className="accent-[var(--warn)]"
                          />
                          <span>Permanent Tier 5 lock cannot be unlocked</span>
                        </label>
                        <input
                          type="text"
                          value={extendForeverMap[lock.address]?.typed ?? ''}
                          onChange={(e) =>
                            setExtendForeverMap((m) => ({
                              ...m,
                              [lock.address]: {
                                ack: Boolean(m[lock.address]?.ack),
                                typed: e.target.value,
                              },
                            }))
                          }
                          placeholder='Type "FOREVER" to confirm'
                          className="h-7 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 font-num text-[11px] text-[var(--text-1)]"
                        />
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
