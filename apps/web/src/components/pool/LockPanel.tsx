import { useEffect, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import { buildLockTx, LOCK_TIERS, MAX_FEE_LAMPORTS, type PoolDto } from '@ripsi/sdk';
import { getLockConfig } from '../../lib/api';
import { fetchOnChainLockConfig, sendAndConfirmWalletTx } from '../../lib/chain';
import { formatDurationSecs, formatUnits, parseUnits } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

interface LockPanelProps {
  pool: PoolDto;
  lpBalance: bigint;
  onSuccess: () => void;
}

export function LockPanel({ pool, lpBalance, onSuccess }: LockPanelProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [tier, setTier] = useState(0);
  const [amountStr, setAmountStr] = useState('');
  const [feeLamports, setFeeLamports] = useState<bigint | null>(null);
  const [pausedNew, setPausedNew] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [foreverAck, setForeverAck] = useState(false);
  const [foreverTyped, setForeverTyped] = useState('');

  useEffect(() => {
    let active = true;
    getLockConfig()
      .then((res) => {
        if (!active) return;
        setFeeLamports(BigInt(res.config.feeLamports));
        setPausedNew(res.config.pausedNew);
      })
      .catch(() => {
        fetchOnChainLockConfig(connection)
          .then((cfg) => {
            if (!active) return;
            setFeeLamports(cfg.feeLamports);
          })
          .catch(() => {});
      });
    return () => {
      active = false;
    };
  }, [connection]);

  const parsedAmount = parseUnits(amountStr, 9);
  const insufficient = wallet.publicKey != null && parsedAmount != null && parsedAmount > lpBalance;
  const foreverConfirmed = tier !== 5 || (foreverAck && foreverTyped.trim() === 'FOREVER');

  async function handleLock() {
    if (!wallet.publicKey || !parsedAmount || parsedAmount <= 0n || insufficient || pausedNew || !foreverConfirmed) {
      return;
    }
    setSubmitting(true);
    try {
      const lockCfg = await fetchOnChainLockConfig(connection);
      const nonce = BigInt(Date.now());
      const tx = buildLockTx({
        owner: wallet.publicKey,
        treasury: lockCfg.treasury,
        pool: new PublicKey(pool.poolAddress),
        lpMint: new PublicKey(pool.lpMint),
        tier,
        amount: parsedAmount,
        nonce,
        confirmedForever: tier === 5 && foreverConfirmed,
        maxFeeLamports:
          lockCfg.feeLamports > 0n
            ? tier === 5
              ? lockCfg.feeLamports * 2n
              : lockCfg.feeLamports
            : MAX_FEE_LAMPORTS,
      });

      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'LP tokens locked',
        detail: `Locked ${formatUnits(parsedAmount, 9, 4)} LP (${LOCK_TIERS[tier]?.devnetLabel}).`,
        txSignature: sig,
      });
      setAmountStr('');
      onSuccess();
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

  return (
    <div className="space-y-4">
      <div>
        <div className="flex justify-between text-xs text-[var(--text-3)] mb-1.5">
          <span>LP amount to lock</span>
          {wallet.publicKey && (
            <button
              type="button"
              onClick={() => setAmountStr(formatUnits(lpBalance, 9, 6).replace(/,/g, ''))}
              className="num text-[var(--text-2)] hover:text-[var(--brand)]"
            >
              Wallet LP: {formatUnits(lpBalance, 9, 4)}
            </button>
          )}
        </div>
        <input
          type="text"
          inputMode="decimal"
          placeholder="0.00"
          value={amountStr}
          onChange={(e) => setAmountStr(e.target.value)}
          className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-base text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
        />
        {lpBalance > 0n && (
          <div className="mt-2 grid grid-cols-4 gap-1.5">
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() =>
                  setAmountStr(formatUnits((lpBalance * BigInt(pct)) / 100n, 9, 6).replace(/,/g, ''))
                }
                className="rounded border border-[var(--line)] bg-[var(--ink-2)] py-1 text-xs num font-semibold text-[var(--text-2)] hover:border-[var(--brand-line)]"
              >
                {pct}%
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        <span className="block text-xs text-[var(--text-3)] mb-1.5">
          Lock duration (Devnet tiers)
        </span>
        <div className="grid grid-cols-3 gap-1.5">
          {LOCK_TIERS.map((item) => (
            <button
              key={item.tier}
              type="button"
              onClick={() => {
                setTier(item.tier);
                if (item.tier !== 5) {
                  setForeverAck(false);
                  setForeverTyped('');
                }
              }}
              className={`rounded-lg border px-2 py-2 text-center text-xs transition-colors ${
                tier === item.tier
                  ? 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)] font-bold'
                  : 'border-[var(--line)] bg-[var(--ink-2)] text-[var(--text-2)] hover:border-[var(--line-strong)]'
              }`}
            >
              <div>{item.devnetLabel}</div>
              <div className="mt-0.5 text-[10px] num text-[var(--text-3)]">
                {item.forever
                  ? 'Permanent'
                  : item.devnetSeconds
                    ? formatDurationSecs(item.devnetSeconds)
                    : ''}
              </div>
            </button>
          ))}
        </div>
      </div>

      <dl className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Protocol lock fee</dt>
          <dd className="num text-[var(--text-1)]">
            {feeLamports != null ? `${formatUnits(feeLamports, 9, 4)} SOL` : '–'}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Selected unlock</dt>
          <dd className="num text-[var(--text-2)]">
            {LOCK_TIERS[tier]?.forever
              ? 'Never (Forever)'
              : LOCK_TIERS[tier]?.devnetSeconds
                ? `In ${formatDurationSecs(LOCK_TIERS[tier].devnetSeconds!)}`
                : '–'}
          </dd>
        </div>
      </dl>

      {tier === 5 && (
        <div className="space-y-2 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] p-3 text-xs">
          <p className="font-semibold text-[var(--warn)]">
            Irreversible Forever Lock (2x fee): LP tokens locked at Tier 5 can never be unlocked or
            withdrawn.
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

      {insufficient && (
        <p className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] px-3 py-2 text-xs text-[var(--warn)]">
          Amount exceeds your wallet LP balance.
        </p>
      )}
      {pausedNew && (
        <p className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] px-3 py-2 text-xs text-[var(--warn)]">
          New LP locks are currently paused on-chain.
        </p>
      )}

      <button
        type="button"
        disabled={
          !wallet.publicKey ||
          !parsedAmount ||
          parsedAmount <= 0n ||
          insufficient ||
          pausedNew ||
          !foreverConfirmed ||
          submitting
        }
        onClick={handleLock}
        className="w-full rounded-lg bg-[var(--brand)] py-3 text-sm font-bold text-[var(--on-brand)] transition-colors hover:bg-[var(--brand-hi)] disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)]"
      >
        {!wallet.publicKey ? 'Connect wallet' : submitting ? 'Locking LP…' : 'Lock LP tokens'}
      </button>
    </div>
  );
}
