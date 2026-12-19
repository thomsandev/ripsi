import { useCallback, useEffect, useState } from 'react';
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
} from '@juice-clone/sdk';
import {
  getLockConfig,
  getLockDetail,
  getOwnerLocks,
  getRecentLocks,
} from '../lib/api';
import {
  fetchOnChainLockConfig,
  fetchWalletBalances,
  sendAndConfirmWalletTx,
  type WalletTokenBalance,
} from '../lib/chain';
import { formatDurationSecs, formatUnits, parseUnits, shortenAddress } from '../lib/format';
import { AddressPill } from '../components/AddressPill';
import { useToast } from '../context/ToastContext';

function lockStatusDisplay(lock: LockDto, nowSec: number) {
  if (lock.status === 'unlocked') {
    return { label: 'Unlocked', cls: 'text-[var(--text-3)] bg-[var(--ink-3)]' };
  }
  if (lock.forever || lock.unlockAt == null) {
    return { label: 'Forever', cls: 'text-[var(--brand)] bg-[var(--brand-wash)]' };
  }
  if (lock.unlockAt <= nowSec) {
    return { label: 'Ready to unlock', cls: 'text-[var(--warn)] bg-[var(--warn-wash)]' };
  }
  return {
    label: `Unlocks in ${formatDurationSecs(lock.unlockAt - nowSec)}`,
    cls: 'text-[var(--text-1)] bg-[var(--ink-3)]',
  };
}

export function LocksPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [config, setConfig] = useState<LockConfigDto | null>(null);
  const [recentLocks, setRecentLocks] = useState<LockDto[]>([]);
  const [ownerLocks, setOwnerLocks] = useState<LockDto[]>([]);
  const [walletTokens, setWalletTokens] = useState<WalletTokenBalance[]>([]);
  const [balancesLoaded, setBalancesLoaded] = useState(false);

  // Lock form state
  const [lpMintStr, setLpMintStr] = useState('');
  const [poolStr, setPoolStr] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [tier, setTier] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  // Per-lock actions & verification inspector
  const [busyLock, setBusyLock] = useState<string | null>(null);
  const [extendTierMap, setExtendTierMap] = useState<Record<string, number>>({});
  const [verifiedLock, setVerifiedLock] = useState<LockDto | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const loadData = useCallback(async () => {
    const [cfgRes, recRes] = await Promise.all([
      getLockConfig().catch(() => null),
      getRecentLocks(20).catch(() => null),
    ]);
    if (cfgRes) setConfig(cfgRes.config);
    if (recRes) setRecentLocks(recRes.locks);

    if (wallet.publicKey) {
      const [ownRes, bal] = await Promise.all([
        getOwnerLocks(wallet.publicKey.toBase58()).catch(() => null),
        fetchWalletBalances(connection, wallet.publicKey).catch(() => null),
      ]);
      if (ownRes) setOwnerLocks(ownRes.locks);
      if (bal) {
        setWalletTokens([...bal.tokens.values()].filter((t) => t.amount > 0n));
        setBalancesLoaded(true);
      }
    } else {
      setOwnerLocks([]);
      setWalletTokens([]);
      setBalancesLoaded(false);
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
  const hasAmountInput = amountStr.trim().length > 0;
  const invalidAmount = hasAmountInput && (!parsedAmount || parsedAmount <= 0n);
  const isValidMintKey = (() => {
    if (!trimmedMint) return false;
    try {
      new PublicKey(trimmedMint);
      return true;
    } catch {
      return false;
    }
  })();
  const exceedsBalance =
    wallet.publicKey != null &&
    parsedAmount != null &&
    parsedAmount > 0n &&
    (selectedToken
      ? parsedAmount > selectedToken.amount
      : balancesLoaded && isValidMintKey);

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
        detail: 'Provide valid Devnet public keys for both LP mint and Pool address.',
      });
      return;
    }

    const rawAmount = parseUnits(amountStr, lpDecimals);
    if (!rawAmount || rawAmount <= 0n || exceedsBalance) return;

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
        maxFeeLamports: onChainCfg.feeLamports > 0n ? onChainCfg.feeLamports : MAX_FEE_LAMPORTS,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'LP Lock created',
        detail: `Locked ${formatUnits(rawAmount, lpDecimals, 4)} LP (${LOCK_TIERS[tier]?.devnetLabel}).`,
        txSignature: sig,
      });
      setAmountStr('');
      await loadData();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Lock failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExtend(lock: LockDto) {
    if (!wallet.publicKey) return;
    const newTier = extendTierMap[lock.address] ?? Math.min(5, lock.tier + 1);
    setBusyLock(lock.address);
    try {
      const tx = buildExtendLockTx({
        owner: wallet.publicKey,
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
        title: 'LP Unlocked',
        detail: `${formatUnits(lock.amount, lock.lpDecimals, 4)} LP returned to your wallet.`,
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

  async function handleVerify(address: string) {
    try {
      const res = await getLockDetail(address);
      setVerifiedLock(res.lock);
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Verification lookup failed',
        detail: err instanceof Error ? err.message : 'Could not fetch lock record',
      });
    }
  }

  return (
    <div className="mx-auto max-w-[1320px] px-4 py-8 sm:px-6 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--text-1)]">
            LP Locks
          </h1>
          <p className="mt-1.5 text-sm text-[var(--text-2)]">
            Time-lock LP tokens on-chain with verifiable Devnet unlock timestamps.
          </p>
        </div>
        {config && (
          <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-1)] px-3.5 py-2 text-xs text-[var(--text-2)]">
            Protocol Lock Fee:{' '}
            <strong className="num text-[var(--text-1)]">
              {formatUnits(config.feeLamports, 9, 4)} SOL
            </strong>
          </div>
        )}
      </header>

      {/* Lock Form & Tier Facts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 surface-panel p-5 space-y-4">
          <h2 className="text-base font-bold text-[var(--text-1)]">Lock LP Tokens</h2>

          {walletTokens.length > 0 && (
            <div>
              <label className="block text-xs text-[var(--text-3)] mb-1">
                Quick-pick token from wallet
              </label>
              <select
                value={walletTokens.some((t) => t.mint === lpMintStr) ? lpMintStr : ''}
                onChange={(e) => {
                  const mint = e.target.value;
                  setLpMintStr(mint);
                  const found = walletTokens.find((t) => t.mint === mint);
                  if (found) {
                    setAmountStr(
                      formatUnits(found.amount, found.decimals, found.decimals).replace(/,/g, ''),
                    );
                  }
                }}
                className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-xs text-[var(--text-1)]"
              >
                <option value="">Select wallet token / LP mint…</option>
                {walletTokens.map((t) => (
                  <option key={t.mint} value={t.mint}>
                    {shortenAddress(t.mint, 6, 6)} ({formatUnits(t.amount, t.decimals, 4)})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="block">
              <span className="text-[var(--text-3)]">LP Mint Address</span>
              <input
                type="text"
                placeholder="LP mint pubkey"
                value={lpMintStr}
                onChange={(e) => setLpMintStr(e.target.value)}
                className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-[var(--text-1)]"
              />
            </label>
            <label className="block">
              <span className="text-[var(--text-3)]">Pool Address</span>
              <input
                type="text"
                placeholder="Pool pubkey"
                value={poolStr}
                onChange={(e) => setPoolStr(e.target.value)}
                className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-[var(--text-1)]"
              />
            </label>
          </div>

          <div>
            <label className="block text-xs text-[var(--text-3)] mb-1">
              Amount ({lpDecimals} decimals)
            </label>
            <input
              type="text"
              inputMode="decimal"
              placeholder="0.00"
              value={amountStr}
              onChange={(e) => setAmountStr(e.target.value)}
              className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-base text-[var(--text-1)]"
            />
            {invalidAmount && (
              <p className="mt-1.5 text-xs text-[var(--warn)]">
                Enter a valid positive LP amount.
              </p>
            )}
            {exceedsBalance && (
              <p className="mt-1.5 text-xs text-[var(--warn)]">
                Amount exceeds your selected LP balance.
              </p>
            )}
          </div>

          <div>
            <span className="block text-xs text-[var(--text-3)] mb-1.5">
              Duration Tier (Devnet)
            </span>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {LOCK_TIERS.map((t) => (
                <button
                  key={t.tier}
                  type="button"
                  onClick={() => setTier(t.tier)}
                  className={`rounded-lg border px-2 py-2 text-center text-xs transition-colors ${
                    tier === t.tier
                      ? 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)] font-bold'
                      : 'border-[var(--line)] bg-[var(--ink-2)] text-[var(--text-2)]'
                  }`}
                >
                  <div>{t.devnetLabel}</div>
                  <div className="text-[10px] num text-[var(--text-3)]">
                    {t.forever ? '∞' : `${t.devnetSeconds}s`}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={
              !wallet.publicKey ||
              !trimmedMint ||
              !trimmedPool ||
              !parsedAmount ||
              parsedAmount <= 0n ||
              exceedsBalance ||
              submitting
            }
            onClick={handleCreateLock}
            className="w-full rounded-lg bg-[var(--brand)] py-3 text-sm font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)]"
          >
            {!wallet.publicKey ? 'Connect wallet to lock LP' : submitting ? 'Locking…' : 'Lock LP'}
          </button>
        </section>

        {/* Verification Card */}
        <section className="lg:col-span-5 surface-panel p-5 space-y-3">
          <h2 className="text-base font-bold text-[var(--text-1)]">Lock Verification Inspector</h2>
          {verifiedLock ? (
            <dl className="space-y-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Lock Record</dt>
                <dd>
                  <AddressPill address={verifiedLock.address} />
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Owner</dt>
                <dd>
                  <AddressPill address={verifiedLock.owner} />
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Pool</dt>
                <dd>
                  <Link
                    to={`/pool/${verifiedLock.pool}`}
                    className="num text-[var(--brand)] hover:underline"
                  >
                    {shortenAddress(verifiedLock.pool)}
                  </Link>
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Amount Locked</dt>
                <dd className="num font-semibold text-[var(--text-1)]">
                  {formatUnits(verifiedLock.amount, verifiedLock.lpDecimals, 4)} LP
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Status</dt>
                <dd className="uppercase font-semibold text-[var(--brand)]">
                  {verifiedLock.status}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Unlock At</dt>
                <dd className="num text-[var(--text-2)]">
                  {verifiedLock.forever || verifiedLock.unlockAt == null
                    ? 'Forever'
                    : new Date(verifiedLock.unlockAt * 1000).toLocaleString()}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-xs text-[var(--text-3)] py-6 text-center">
              Click <strong className="text-[var(--text-2)]">Verify</strong> on any lock below to
              inspect its on-chain PDA, vault, and unlock proof.
            </p>
          )}
        </section>
      </div>

      {/* Your Locks */}
      {wallet.publicKey && (
        <section className="surface-panel p-5 space-y-3">
          <h2 className="text-base font-bold text-[var(--text-1)]">
            Your Locks ({ownerLocks.length})
          </h2>
          {ownerLocks.length === 0 ? (
            <p className="text-xs text-[var(--text-3)] py-4">
              No locks found for {shortenAddress(wallet.publicKey.toBase58())}.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--line)] text-[var(--text-3)]">
                    <th className="py-2 pr-3">Lock PDA</th>
                    <th className="py-2 pr-3">Pool</th>
                    <th className="py-2 pr-3 text-right">Amount</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {ownerLocks.map((lock) => {
                    const st = lockStatusDisplay(lock, nowSec);
                    const canExtend = lock.status !== 'unlocked' && !lock.forever && lock.tier < 5;
                    const canUnlock =
                      lock.status !== 'unlocked' &&
                      !lock.forever &&
                      lock.unlockAt != null &&
                      lock.unlockAt <= nowSec;

                    return (
                      <tr key={lock.address}>
                        <td className="py-3 pr-3">
                          <AddressPill address={lock.address} />
                        </td>
                        <td className="py-3 pr-3">
                          <Link
                            to={`/pool/${lock.pool}`}
                            className="num text-[var(--brand)] hover:underline"
                          >
                            {lock.token?.symbol || shortenAddress(lock.pool)}
                          </Link>
                        </td>
                        <td className="py-3 pr-3 text-right num font-semibold text-[var(--text-1)]">
                          {formatUnits(lock.amount, lock.lpDecimals, 4)} LP
                        </td>
                        <td className="py-3 pr-3">
                          <span className={`rounded px-2 py-0.5 font-semibold num ${st.cls}`}>
                            {st.label}
                          </span>
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            {canExtend && (
                              <>
                                <select
                                  value={extendTierMap[lock.address] ?? Math.min(5, lock.tier + 1)}
                                  onChange={(e) =>
                                    setExtendTierMap((m) => ({
                                      ...m,
                                      [lock.address]: Number(e.target.value),
                                    }))
                                  }
                                  className="rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1 text-xs"
                                >
                                  {LOCK_TIERS.filter((t) => t.tier > lock.tier).map((t) => (
                                    <option key={t.tier} value={t.tier}>
                                      {t.devnetLabel}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  disabled={busyLock === lock.address}
                                  onClick={() => handleExtend(lock)}
                                  className="rounded border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-1 font-semibold text-[var(--text-1)] hover:border-[var(--brand-line)]"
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
                                className="rounded bg-[var(--brand)] px-2.5 py-1 font-bold text-[var(--on-brand)]"
                              >
                                Unlock
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleVerify(lock.address)}
                              className="rounded border border-[var(--line)] px-2 py-1 text-[var(--text-2)] hover:text-[var(--text-1)]"
                            >
                              Verify
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Recent Locks */}
      <section className="surface-panel p-5 space-y-3">
        <h2 className="text-base font-bold text-[var(--text-1)]">Recent Locks</h2>
        {recentLocks.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--text-3)]">
            No recent locks indexed yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--line)] text-[var(--text-3)]">
                  <th className="py-2 pr-3">Pool</th>
                  <th className="py-2 pr-3">Owner</th>
                  <th className="py-2 pr-3 text-right">Amount</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {recentLocks.map((lock) => {
                  const st = lockStatusDisplay(lock, nowSec);
                  return (
                    <tr key={lock.address} className="hover:bg-[var(--ink-2)]/50">
                      <td className="py-2.5 pr-3">
                        <Link
                          to={`/pool/${lock.pool}`}
                          className="font-semibold text-[var(--text-1)] hover:text-[var(--brand)]"
                        >
                          {lock.token?.symbol || shortenAddress(lock.pool)}
                        </Link>
                      </td>
                      <td className="py-2.5 pr-3">
                        <AddressPill address={lock.owner} />
                      </td>
                      <td className="py-2.5 pr-3 text-right num text-[var(--text-1)]">
                        {formatUnits(lock.amount, lock.lpDecimals, 4)} LP
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className={`rounded px-2 py-0.5 font-semibold num ${st.cls}`}>
                          {st.label}
                        </span>
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleVerify(lock.address)}
                          className="text-[var(--brand)] font-semibold hover:underline"
                        >
                          Verify
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
