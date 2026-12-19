import { useMemo, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import {
  buildBuyTx,
  buildSellTx,
  quoteBuyExactQuoteIn,
  quoteSell,
  type PoolDto,
} from '@juice-clone/sdk';
import { fetchAmmConfigAndPool, isWsolMint, sendAndConfirmWalletTx } from '../../lib/chain';
import { formatUnits, parseUnits } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

interface SwapPanelProps {
  pool: PoolDto;
  baseBalance: bigint;
  quoteBalance: bigint;
  solLamports: bigint;
  onSuccess: () => void;
}

const SLIPPAGE_PRESETS = [
  { label: '0.5%', bps: 50 },
  { label: '1%', bps: 100 },
  { label: '3%', bps: 300 },
];

export function SwapPanel({
  pool,
  baseBalance,
  quoteBalance,
  solLamports,
  onSuccess,
}: SwapPanelProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [side, setSide] = useState<'buy' | 'sell'>('buy');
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
      };
    } catch {
      return { baseReserve: 0n, quoteReserve: 0n };
    }
  }, [pool.baseReserve, pool.quoteReserve]);

  const feeCfg = useMemo(
    () => ({
      lpFeeBps: pool.lpFeeBps,
      protocolFeeBps: pool.protocolFeeBps,
      creatorFeeBps: pool.creatorFeeBps,
    }),
    [pool.lpFeeBps, pool.protocolFeeBps, pool.creatorFeeBps],
  );

  const quoteResult = useMemo(() => {
    const inDecimals = side === 'buy' ? pool.quoteDecimals : pool.decimals;
    const rawIn = parseUnits(amountStr, inDecimals);
    if (!rawIn || rawIn <= 0n) return { quote: null, error: null, rawIn: 0n };
    try {
      if (side === 'buy') {
        return {
          quote: quoteBuyExactQuoteIn(reserves, feeCfg, rawIn, slippageBps),
          error: null,
          rawIn,
        };
      }
      return {
        quote: quoteSell(reserves, feeCfg, rawIn, slippageBps),
        error: null,
        rawIn,
      };
    } catch (err) {
      return {
        quote: null,
        error: err instanceof Error ? err.message : 'Unable to quote swap',
        rawIn,
      };
    }
  }, [side, amountStr, pool.quoteDecimals, pool.decimals, reserves, feeCfg, slippageBps]);

  const buyQuote =
    side === 'buy' && quoteResult.quote
      ? (quoteResult.quote as ReturnType<typeof quoteBuyExactQuoteIn>)
      : null;
  const sellQuote =
    side === 'sell' && quoteResult.quote
      ? (quoteResult.quote as ReturnType<typeof quoteSell>)
      : null;

  const insufficientBalance =
    wallet.publicKey != null &&
    quoteResult.rawIn > 0n &&
    (side === 'buy'
      ? (buyQuote ? buyQuote.maxQuoteIn : quoteResult.rawIn) > availableQuote
      : quoteResult.rawIn > baseBalance);

  async function handleSwap() {
    if (!wallet.publicKey || !quoteResult.quote || insufficientBalance) return;
    setSubmitting(true);
    try {
      const poolPk = new PublicKey(pool.poolAddress);
      const { config, pool: onChainPool } = await fetchAmmConfigAndPool(connection, poolPk);

      const tx =
        side === 'buy'
          ? buildBuyTx({
              user: wallet.publicKey,
              pool: poolPk,
              baseMint: onChainPool.baseMint,
              quoteMint: onChainPool.quoteMint,
              poolCreator: onChainPool.creator,
              protocolFeeRecipient: config.protocolFeeRecipient,
              baseAmountOut: (quoteResult.quote as ReturnType<typeof quoteBuyExactQuoteIn>)
                .baseAmountOut,
              maxQuoteIn: (quoteResult.quote as ReturnType<typeof quoteBuyExactQuoteIn>)
                .maxQuoteIn,
            })
          : buildSellTx({
              user: wallet.publicKey,
              pool: poolPk,
              baseMint: onChainPool.baseMint,
              quoteMint: onChainPool.quoteMint,
              poolCreator: onChainPool.creator,
              protocolFeeRecipient: config.protocolFeeRecipient,
              baseAmountIn: quoteResult.rawIn,
              minQuoteOut: (quoteResult.quote as ReturnType<typeof quoteSell>).minQuoteOut,
            });

      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: `${side === 'buy' ? 'Buy' : 'Sell'} confirmed`,
        detail: `${pool.symbol}/${pool.quoteSymbol} swap settled on Devnet.`,
        txSignature: sig,
      });
      setAmountStr('');
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Swap failed',
        detail: err instanceof Error ? err.message : 'Transaction rejected or failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 rounded-full border border-[var(--line)] bg-[var(--ink-2)] p-1">
        <button
          type="button"
          onClick={() => {
            setSide('buy');
            setAmountStr('');
          }}
          className={`rounded-full py-1.5 text-xs font-bold transition-colors ${
            side === 'buy'
              ? 'bg-[var(--brand)] text-[var(--on-brand)]'
              : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
          }`}
        >
          Buy {pool.symbol}
        </button>
        <button
          type="button"
          onClick={() => {
            setSide('sell');
            setAmountStr('');
          }}
          className={`rounded-full py-1.5 text-xs font-bold transition-colors ${
            side === 'sell'
              ? 'bg-[var(--down)] text-white'
              : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
          }`}
        >
          Sell {pool.symbol}
        </button>
      </div>

      <div>
        <div className="flex items-center justify-between text-xs text-[var(--text-3)] mb-1.5">
          <span>{side === 'buy' ? `Pay (${pool.quoteSymbol})` : `Sell (${pool.symbol})`}</span>
          {wallet.publicKey && (
            <button
              type="button"
              onClick={() => {
                const bal = side === 'buy' ? availableQuote : baseBalance;
                const dec = side === 'buy' ? pool.quoteDecimals : pool.decimals;
                let usable = bal;
                if (side === 'buy') {
                  const feeHeadroom = isQuoteSol ? 5_000_000n : 0n;
                  const afterFee = bal > feeHeadroom ? bal - feeHeadroom : 0n;
                  usable = (afterFee * 10_000n) / (10_000n + BigInt(slippageBps));
                }
                setAmountStr(formatUnits(usable > 0n ? usable : 0n, dec, dec).replace(/,/g, ''));
              }}
              className="num text-[var(--text-2)] hover:text-[var(--brand)]"
            >
              Bal:{' '}
              {formatUnits(
                side === 'buy' ? availableQuote : baseBalance,
                side === 'buy' ? pool.quoteDecimals : pool.decimals,
                4,
              )}
            </button>
          )}
        </div>
        <div className="relative">
          <input
            type="text"
            inputMode="decimal"
            placeholder="0.00"
            value={amountStr}
            onChange={(e) => setAmountStr(e.target.value)}
            className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 pr-16 text-base text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
          />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-[var(--text-3)]">
            {side === 'buy' ? pool.quoteSymbol : pool.symbol}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between text-xs">
        <span className="text-[var(--text-3)]">Max slippage</span>
        <div className="flex items-center gap-1">
          {SLIPPAGE_PRESETS.map((p) => (
            <button
              key={p.bps}
              type="button"
              onClick={() => setSlippageBps(p.bps)}
              className={`rounded px-2 py-1 num font-semibold border ${
                slippageBps === p.bps
                  ? 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)]'
                  : 'border-[var(--line)] bg-[var(--ink-2)] text-[var(--text-3)] hover:text-[var(--text-1)]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {quoteResult.error && (
        <p className="rounded-lg border border-[var(--down)]/40 bg-[var(--down-wash)] px-3 py-2 text-xs text-[var(--down)]">
          {quoteResult.error}
        </p>
      )}

      {insufficientBalance && (
        <p className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] px-3 py-2 text-xs text-[var(--warn)]">
          Insufficient {side === 'buy' ? pool.quoteSymbol : pool.symbol} balance.
        </p>
      )}

      <dl className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Estimated receive</dt>
          <dd className="num font-semibold text-[var(--text-1)]">
            {buyQuote
              ? `${formatUnits(buyQuote.baseAmountOut, pool.decimals, 4)} ${pool.symbol}`
              : sellQuote
                ? `${formatUnits(sellQuote.userQuoteOut, pool.quoteDecimals, 6)} ${pool.quoteSymbol}`
                : '–'}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">
            {side === 'buy' ? 'Max input w/ slippage' : 'Min output w/ slippage'}
          </dt>
          <dd className="num text-[var(--text-2)]">
            {buyQuote
              ? `${formatUnits(buyQuote.maxQuoteIn, pool.quoteDecimals, 6)} ${pool.quoteSymbol}`
              : sellQuote
                ? `${formatUnits(sellQuote.minQuoteOut, pool.quoteDecimals, 6)} ${pool.quoteSymbol}`
                : '–'}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Fees (LP / Proto / Creator)</dt>
          <dd className="num text-[var(--text-2)]">
            {quoteResult.quote
              ? `${formatUnits(
                  quoteResult.quote.lpFee +
                    quoteResult.quote.protocolFee +
                    quoteResult.quote.creatorFee,
                  pool.quoteDecimals,
                  6,
                )} ${pool.quoteSymbol}`
              : `${((pool.lpFeeBps + pool.protocolFeeBps + pool.creatorFeeBps) / 100).toFixed(2)}%`}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Price impact</dt>
          <dd
            className={`num ${
              (quoteResult.quote?.priceImpactBps ?? 0) > 300
                ? 'text-[var(--warn)]'
                : 'text-[var(--text-2)]'
            }`}
          >
            {quoteResult.quote ? `${(quoteResult.quote.priceImpactBps / 100).toFixed(2)}%` : '–'}
          </dd>
        </div>
      </dl>

      <button
        type="button"
        disabled={!wallet.publicKey || !quoteResult.quote || insufficientBalance || submitting}
        onClick={handleSwap}
        className={`w-full rounded-lg py-3 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)] ${
          side === 'buy'
            ? 'bg-[var(--brand)] text-[var(--on-brand)] hover:bg-[var(--brand-hi)]'
            : 'bg-[var(--down)] text-white hover:opacity-90'
        }`}
      >
        {!wallet.publicKey
          ? 'Connect wallet to swap'
          : submitting
            ? 'Confirming transaction…'
            : side === 'buy'
              ? `Buy ${pool.symbol}`
              : `Sell ${pool.symbol}`}
      </button>
    </div>
  );
}
