import { useMemo, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey, Transaction } from '@solana/web3.js';
import {
  buildBuyIx,
  buildDepositIx,
  buildDepositTx,
  buildIdempotentAtaIx,
  buildSellIx,
  buildWithdrawTx,
  buildWrapSolIxs,
  NATIVE_MINT,
  quoteDepositFromSide,
  quoteWithdraw,
  quoteZapSingleSide,
  type PoolDto,
} from '@ripsi/sdk';
import { fetchAmmConfigAndPool, isWsolMint, sendAndConfirmWalletTx } from '../../lib/chain';
import { formatUnits, parseUnits } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

interface LiquidityPanelProps {
  pool: PoolDto;
  baseBalance: bigint;
  quoteBalance: bigint;
  lpBalance: bigint;
  solLamports: bigint;
  onSuccess: () => void;
}

export function LiquidityPanel({
  pool,
  baseBalance,
  quoteBalance,
  lpBalance,
  solLamports,
  onSuccess,
}: LiquidityPanelProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [mode, setMode] = useState<'deposit' | 'zap' | 'withdraw'>('deposit');
  const [depositSide, setDepositSide] = useState<'quote' | 'base'>('quote');
  const [amountStr, setAmountStr] = useState('');
  const [slippageBps, setSlippageBps] = useState(100);
  const [submitting, setSubmitting] = useState(false);

  const isQuoteSol =
    isWsolMint(pool.quoteMint) || pool.quoteSymbol === 'SOL' || pool.quoteSymbol === 'WSOL';
  const availableQuote = isQuoteSol ? solLamports : quoteBalance;

  const reserves = useMemo(() => {
    try {
      return {
        baseReserve: BigInt(pool.baseReserve),
        quoteReserve: BigInt(pool.quoteReserve),
        lpSupply: BigInt(pool.lpSupply),
      };
    } catch {
      return { baseReserve: 0n, quoteReserve: 0n, lpSupply: 0n };
    }
  }, [pool.baseReserve, pool.quoteReserve, pool.lpSupply]);

  const depositQuote = useMemo(() => {
    if (mode !== 'deposit') return { quote: null, error: null };
    const dec = depositSide === 'quote' ? pool.quoteDecimals : pool.decimals;
    const raw = parseUnits(amountStr, dec);
    if (!raw || raw <= 0n) return { quote: null, error: null };
    try {
      return {
        quote: quoteDepositFromSide(reserves, depositSide, raw, slippageBps),
        error: null,
      };
    } catch (err) {
      return { quote: null, error: err instanceof Error ? err.message : 'Unable to quote deposit' };
    }
  }, [mode, depositSide, amountStr, pool.quoteDecimals, pool.decimals, reserves, slippageBps]);

  const withdrawQuote = useMemo(() => {
    if (mode !== 'withdraw') return { quote: null, error: null };
    const raw = parseUnits(amountStr, 9);
    if (!raw || raw <= 0n) return { quote: null, error: null };
    try {
      return {
        quote: quoteWithdraw(reserves, raw, slippageBps),
        error: null,
      };
    } catch (err) {
      return { quote: null, error: err instanceof Error ? err.message : 'Unable to quote withdraw' };
    }
  }, [mode, amountStr, reserves, slippageBps]);

  const zapQuote = useMemo(() => {
    if (mode !== 'zap') return { quote: null, error: null };
    const dec = depositSide === 'quote' ? pool.quoteDecimals : pool.decimals;
    const raw = parseUnits(amountStr, dec);
    if (!raw || raw <= 0n) return { quote: null, error: null };
    try {
      return {
        quote: quoteZapSingleSide(depositSide, raw, {
          baseReserve: reserves.baseReserve,
          quoteReserve: reserves.quoteReserve,
          lpSupply: reserves.lpSupply,
          lpFeeBps: pool.lpFeeBps,
          protocolFeeBps: pool.protocolFeeBps,
          creatorFeeBps: pool.creatorFeeBps,
        }),
        error: null,
      };
    } catch (err) {
      return { quote: null, error: err instanceof Error ? err.message : 'Unable to quote zap' };
    }
  }, [
    mode,
    depositSide,
    amountStr,
    pool.quoteDecimals,
    pool.decimals,
    pool.lpFeeBps,
    pool.protocolFeeBps,
    pool.creatorFeeBps,
    reserves,
  ]);

  const insufficient = useMemo(() => {
    if (!wallet.publicKey) return false;
    if (mode === 'deposit' && depositQuote.quote) {
      return (
        depositQuote.quote.maxBaseIn > baseBalance ||
        depositQuote.quote.maxQuoteIn > availableQuote
      );
    }
    if (mode === 'zap' && zapQuote.quote) {
      const totalIn = zapQuote.quote.swapIn + (depositSide === 'quote' ? zapQuote.quote.depositQuote : zapQuote.quote.depositBase);
      return depositSide === 'quote' ? totalIn > availableQuote : totalIn > baseBalance;
    }
    if (mode === 'withdraw' && withdrawQuote.quote) {
      return withdrawQuote.quote.lpAmountIn > lpBalance;
    }
    return false;
  }, [
    wallet.publicKey,
    mode,
    depositSide,
    depositQuote.quote,
    zapQuote.quote,
    withdrawQuote.quote,
    baseBalance,
    availableQuote,
    lpBalance,
  ]);

  async function handleSubmit() {
    if (!wallet.publicKey || insufficient) return;
    setSubmitting(true);
    try {
      const poolPk = new PublicKey(pool.poolAddress);
      const { config: onChainCfg, pool: onChainPool } = await fetchAmmConfigAndPool(
        connection,
        poolPk,
      );

      if (mode === 'deposit' && depositQuote.quote) {
        const tx = buildDepositTx({
          user: wallet.publicKey,
          pool: poolPk,
          baseMint: onChainPool.baseMint,
          quoteMint: onChainPool.quoteMint,
          lpMint: onChainPool.lpMint,
          lpAmountOut: depositQuote.quote.lpAmountOut,
          maxBaseIn: depositQuote.quote.maxBaseIn,
          maxQuoteIn: depositQuote.quote.maxQuoteIn,
        });
        const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
        pushToast({
          tone: 'success',
          title: 'Liquidity added',
          detail: `Received ${formatUnits(depositQuote.quote.lpAmountOut, 9, 4)} LP tokens.`,
          txSignature: sig,
        });
      } else if (mode === 'zap' && zapQuote.quote) {
        const z = zapQuote.quote;
        const bpsFactor = BigInt(10_000 + slippageBps);
        const minFactor = BigInt(Math.max(1, 10_000 - slippageBps));
        const swapIx =
          depositSide === 'quote'
            ? buildBuyIx({
                user: wallet.publicKey,
                pool: poolPk,
                baseMint: onChainPool.baseMint,
                quoteMint: onChainPool.quoteMint,
                protocolFeeRecipient: onChainCfg.protocolFeeRecipient,
                poolCreator: onChainPool.creator,
                baseAmountOut: z.swapOut,
                maxQuoteIn: (z.swapIn * bpsFactor) / 10_000n,
              })
            : buildSellIx({
                user: wallet.publicKey,
                pool: poolPk,
                baseMint: onChainPool.baseMint,
                quoteMint: onChainPool.quoteMint,
                protocolFeeRecipient: onChainCfg.protocolFeeRecipient,
                poolCreator: onChainPool.creator,
                baseAmountIn: z.swapIn,
                minQuoteOut: (z.swapOut * minFactor) / 10_000n,
              });
        const minLpOut = (z.expectedLpOut * minFactor) / 10_000n;
        const depositIx = buildDepositIx({
          user: wallet.publicKey,
          pool: poolPk,
          baseMint: onChainPool.baseMint,
          quoteMint: onChainPool.quoteMint,
          lpMint: onChainPool.lpMint,
          lpAmountOut: minLpOut > 0n ? minLpOut : z.expectedLpOut,
          maxBaseIn: (z.depositBase * bpsFactor) / 10_000n,
          maxQuoteIn: (z.depositQuote * bpsFactor) / 10_000n,
        });
        const tx = new Transaction();
        tx.add(buildIdempotentAtaIx(wallet.publicKey, wallet.publicKey, onChainPool.baseMint).ix);
        tx.add(buildIdempotentAtaIx(wallet.publicKey, wallet.publicKey, onChainPool.lpMint).ix);
        tx.add(
          buildIdempotentAtaIx(
            wallet.publicKey,
            onChainCfg.protocolFeeRecipient,
            onChainPool.quoteMint,
          ).ix,
        );
        tx.add(
          buildIdempotentAtaIx(wallet.publicKey, onChainPool.creator, onChainPool.quoteMint).ix,
        );
        if (depositSide === 'quote' && onChainPool.quoteMint.equals(NATIVE_MINT)) {
          const totalQuoteMax =
            (z.swapIn * bpsFactor) / 10_000n + (z.depositQuote * bpsFactor) / 10_000n;
          tx.add(...buildWrapSolIxs(wallet.publicKey, totalQuoteMax).instructions);
        } else {
          tx.add(buildIdempotentAtaIx(wallet.publicKey, wallet.publicKey, onChainPool.quoteMint).ix);
        }
        tx.add(swapIx, depositIx);
        const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
        pushToast({
          tone: 'success',
          title: 'Single-sided Zap complete',
          detail: `Zapped into ~${formatUnits(z.expectedLpOut, 9, 4)} LP tokens.`,
          txSignature: sig,
        });
      } else if (mode === 'withdraw' && withdrawQuote.quote) {
        const tx = buildWithdrawTx({
          user: wallet.publicKey,
          pool: poolPk,
          baseMint: onChainPool.baseMint,
          quoteMint: onChainPool.quoteMint,
          lpMint: onChainPool.lpMint,
          lpAmountIn: withdrawQuote.quote.lpAmountIn,
          minBaseOut: withdrawQuote.quote.minBaseOut,
          minQuoteOut: withdrawQuote.quote.minQuoteOut,
        });
        const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
        pushToast({
          tone: 'success',
          title: 'Liquidity removed',
          detail: `Burned ${formatUnits(withdrawQuote.quote.lpAmountIn, 9, 4)} LP tokens.`,
          txSignature: sig,
        });
      }
      setAmountStr('');
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: `${mode === 'deposit' ? 'Deposit' : mode === 'zap' ? 'Zap' : 'Withdraw'} failed`,
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 rounded-full border border-[var(--line)] bg-[var(--ink-2)] p-1">
        <button
          type="button"
          onClick={() => {
            setMode('deposit');
            setAmountStr('');
          }}
          className={`rounded-full py-1.5 text-xs font-bold transition-colors ${
            mode === 'deposit'
              ? 'bg-[var(--ink-4)] text-[var(--text-1)]'
              : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
          }`}
        >
          Deposit
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('zap');
            setAmountStr('');
          }}
          className={`rounded-full py-1.5 text-xs font-bold transition-colors ${
            mode === 'zap'
              ? 'bg-[var(--ink-4)] text-[var(--text-1)]'
              : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
          }`}
        >
          Single Zap
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('withdraw');
            setAmountStr('');
          }}
          className={`rounded-full py-1.5 text-xs font-bold transition-colors ${
            mode === 'withdraw'
              ? 'bg-[var(--ink-4)] text-[var(--text-1)]'
              : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
          }`}
        >
          Withdraw
        </button>
      </div>

      {mode === 'deposit' || mode === 'zap' ? (
        <>
          <div className="flex items-center justify-between text-xs text-[var(--text-3)]">
            <span>Input side</span>
            <div className="inline-flex rounded border border-[var(--line)] bg-[var(--ink-2)] p-0.5">
              {(['quote', 'base'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setDepositSide(s);
                    setAmountStr('');
                  }}
                  className={`rounded px-2 py-0.5 text-xs font-semibold ${
                    depositSide === s
                      ? 'bg-[var(--ink-4)] text-[var(--text-1)]'
                      : 'text-[var(--text-3)]'
                  }`}
                >
                  {s === 'quote' ? pool.quoteSymbol : pool.symbol}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex justify-between text-xs text-[var(--text-3)] mb-1.5">
              <span>{depositSide === 'quote' ? pool.quoteSymbol : pool.symbol} amount</span>
              {wallet.publicKey && (
                <span className="num text-[var(--text-2)]">
                  Bal:{' '}
                  {formatUnits(
                    depositSide === 'quote' ? availableQuote : baseBalance,
                    depositSide === 'quote' ? pool.quoteDecimals : pool.decimals,
                    4,
                  )}
                </span>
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
          </div>

          {mode === 'deposit' ? (
            <dl className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Required {pool.symbol}</dt>
                <dd className="num text-[var(--text-1)]">
                  {depositQuote.quote
                    ? formatUnits(depositQuote.quote.baseIn, pool.decimals, 4)
                    : '–'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Required {pool.quoteSymbol}</dt>
                <dd className="num text-[var(--text-1)]">
                  {depositQuote.quote
                    ? formatUnits(depositQuote.quote.quoteIn, pool.quoteDecimals, 6)
                    : '–'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">LP tokens minted</dt>
                <dd className="num font-semibold text-[var(--brand)]">
                  {depositQuote.quote ? formatUnits(depositQuote.quote.lpAmountOut, 9, 4) : '–'}
                </dd>
              </div>
            </dl>
          ) : (
            <dl className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Auto-swap half</dt>
                <dd className="num text-[var(--text-1)]">
                  {zapQuote.quote
                    ? `${formatUnits(
                        zapQuote.quote.swapIn,
                        depositSide === 'quote' ? pool.quoteDecimals : pool.decimals,
                        4,
                      )} ${depositSide === 'quote' ? pool.quoteSymbol : pool.symbol} → ${formatUnits(
                        zapQuote.quote.swapOut,
                        depositSide === 'quote' ? pool.decimals : pool.quoteDecimals,
                        4,
                      )} ${depositSide === 'quote' ? pool.symbol : pool.quoteSymbol}`
                    : '–'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-[var(--text-3)]">Expected LP minted</dt>
                <dd className="num font-semibold text-[var(--brand)]">
                  {zapQuote.quote ? formatUnits(zapQuote.quote.expectedLpOut, 9, 4) : '–'}
                </dd>
              </div>
            </dl>
          )}
        </>
      ) : (
        <>
          <div>
            <div className="flex justify-between text-xs text-[var(--text-3)] mb-1.5">
              <span>LP tokens to burn</span>
              {wallet.publicKey && (
                <button
                  type="button"
                  onClick={() => setAmountStr(formatUnits(lpBalance, 9, 6).replace(/,/g, ''))}
                  className="num text-[var(--text-2)] hover:text-[var(--brand)]"
                >
                  LP Bal: {formatUnits(lpBalance, 9, 4)}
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
                    onClick={() => {
                      const part = (lpBalance * BigInt(pct)) / 100n;
                      setAmountStr(formatUnits(part, 9, 6).replace(/,/g, ''));
                    }}
                    className="rounded border border-[var(--line)] bg-[var(--ink-2)] py-1 text-xs num font-semibold text-[var(--text-2)] hover:border-[var(--brand-line)] hover:text-[var(--text-1)]"
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            )}
          </div>

          <dl className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
            <div className="flex justify-between">
              <dt className="text-[var(--text-3)]">Receive {pool.symbol}</dt>
              <dd className="num text-[var(--text-1)]">
                {withdrawQuote.quote
                  ? formatUnits(withdrawQuote.quote.baseOut, pool.decimals, 4)
                  : '–'}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--text-3)]">Receive {pool.quoteSymbol}</dt>
              <dd className="num text-[var(--text-1)]">
                {withdrawQuote.quote
                  ? formatUnits(withdrawQuote.quote.quoteOut, pool.quoteDecimals, 6)
                  : '–'}
              </dd>
            </div>
          </dl>
        </>
      )}

      <div className="flex items-center justify-between text-xs">
        <span className="text-[var(--text-3)]">Slippage tolerance</span>
        <div className="flex gap-1">
          {[50, 100, 300].map((bps) => (
            <button
              key={bps}
              type="button"
              onClick={() => setSlippageBps(bps)}
              className={`rounded px-2 py-0.5 num font-semibold border ${
                slippageBps === bps
                  ? 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)]'
                  : 'border-[var(--line)] bg-[var(--ink-2)] text-[var(--text-3)]'
              }`}
            >
              {(bps / 100).toFixed(1)}%
            </button>
          ))}
        </div>
      </div>

      {(depositQuote.error || zapQuote.error || withdrawQuote.error) && (
        <p className="rounded-lg border border-[var(--down)]/40 bg-[var(--down-wash)] px-3 py-2 text-xs text-[var(--down)]">
          {depositQuote.error || zapQuote.error || withdrawQuote.error}
        </p>
      )}
      {insufficient && (
        <p className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] px-3 py-2 text-xs text-[var(--warn)]">
          Insufficient wallet balance for this {mode}.
        </p>
      )}

      <button
        type="button"
        disabled={
          !wallet.publicKey ||
          insufficient ||
          submitting ||
          (mode === 'deposit'
            ? !depositQuote.quote
            : mode === 'zap'
              ? !zapQuote.quote
              : !withdrawQuote.quote)
        }
        onClick={handleSubmit}
        className="w-full rounded-lg bg-[var(--brand)] py-3 text-sm font-bold text-[var(--on-brand)] transition-colors hover:bg-[var(--brand-hi)] disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)]"
      >
        {!wallet.publicKey
          ? 'Connect wallet'
          : submitting
            ? 'Confirming…'
            : mode === 'deposit'
              ? 'Add liquidity'
              : mode === 'zap'
                ? 'Zap & Add liquidity'
                : 'Remove liquidity'}
      </button>
    </div>
  );
}
