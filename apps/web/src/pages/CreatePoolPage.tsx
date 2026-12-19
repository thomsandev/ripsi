import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { PublicKey } from '@solana/web3.js';
import {
  buildCreatePoolTx,
  derivePoolPda,
  NATIVE_MINT,
  quoteCreatePool,
} from '@juice-clone/sdk';
import { Search, Wallet } from 'lucide-react';
import { getPools, getStats } from '../lib/api';
import { fetchWalletBalances, type WalletBalances } from '../lib/chain';
import { formatPrice, formatUnits, formatUsd, parseUnits, shortenAddress } from '../lib/format';
import { PairIcons, TokenIcon } from '../components/TokenIcon';
import { Stat } from '../components/Stat';
import { Badge } from '../components/Badge';
import { useToast } from '../context/ToastContext';

const WSOL_MINT_STR = NATIVE_MINT.toBase58();

interface TokenOption {
  mint: string;
  symbol: string;
  decimals: number;
  balance?: bigint;
}

export function CreatePoolPage() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { setVisible } = useWalletModal();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [knownTokens, setKnownTokens] = useState<TokenOption[]>([]);
  const [solUsd, setSolUsd] = useState<number>(150);

  const [baseSearch, setBaseSearch] = useState('');
  const [quoteSearch, setQuoteSearch] = useState('');
  const [baseMintStr, setBaseMintStr] = useState('');
  const [quoteMintStr, setQuoteMintStr] = useState(WSOL_MINT_STR);
  const [poolIndex, setPoolIndex] = useState(0);
  const [baseDecimals, setBaseDecimals] = useState(6);
  const [quoteDecimals, setQuoteDecimals] = useState(9);

  const [baseAmountStr, setBaseAmountStr] = useState('');
  const [quoteAmountStr, setQuoteAmountStr] = useState('');
  const [ackPrice, setAckPrice] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [createdPool, setCreatedPool] = useState<string | null>(null);

  const loadBalances = useCallback(async () => {
    if (!wallet.publicKey) {
      setBalances(null);
      return;
    }
    try {
      const b = await fetchWalletBalances(connection, wallet.publicKey);
      setBalances(b);
    } catch {
      // ignore transient RPC errors
    }
  }, [connection, wallet.publicKey]);

  useEffect(() => {
    loadBalances();
  }, [loadBalances]);

  useEffect(() => {
    Promise.all([getStats().catch(() => null), getPools({ limit: 50 }).catch(() => null)]).then(
      ([s, p]) => {
        if (s?.solUsd) setSolUsd(s.solUsd);
        if (p?.pools) {
          const map = new Map<string, TokenOption>();
          map.set(WSOL_MINT_STR, { mint: WSOL_MINT_STR, symbol: 'SOL', decimals: 9 });
          for (const pool of p.pools) {
            if (!map.has(pool.baseMint)) {
              map.set(pool.baseMint, {
                mint: pool.baseMint,
                symbol: pool.symbol,
                decimals: pool.decimals,
              });
            }
            if (!map.has(pool.quoteMint)) {
              map.set(pool.quoteMint, {
                mint: pool.quoteMint,
                symbol: pool.quoteSymbol,
                decimals: pool.quoteDecimals,
              });
            }
          }
          setKnownTokens([...map.values()]);
        }
      },
    );
  }, []);

  // Resolve base mint decimals
  useEffect(() => {
    let active = true;
    const trimmed = baseMintStr.trim();
    if (!trimmed) return;
    const held = balances?.tokens.get(trimmed);
    if (held) {
      setBaseDecimals(held.decimals);
      return;
    }
    const known = knownTokens.find((k) => k.mint === trimmed);
    if (known) {
      setBaseDecimals(known.decimals);
      return;
    }
    try {
      const pk = new PublicKey(trimmed);
      connection
        .getParsedAccountInfo(pk, 'confirmed')
        .then((info) => {
          if (!active || !info.value) return;
          const parsed = (
            info.value.data as { parsed?: { info?: { decimals?: number } } }
          ).parsed;
          if (parsed?.info?.decimals != null) {
            setBaseDecimals(Number(parsed.info.decimals));
          }
        })
        .catch(() => {});
    } catch {
      // ignore invalid pubkey while typing
    }
    return () => {
      active = false;
    };
  }, [baseMintStr, balances, knownTokens, connection]);

  // Resolve quote mint decimals
  useEffect(() => {
    let active = true;
    const trimmed = quoteMintStr.trim();
    if (trimmed === WSOL_MINT_STR) {
      setQuoteDecimals(9);
      return;
    }
    const held = balances?.tokens.get(trimmed);
    if (held) {
      setQuoteDecimals(held.decimals);
      return;
    }
    try {
      const pk = new PublicKey(trimmed);
      connection
        .getParsedAccountInfo(pk, 'confirmed')
        .then((info) => {
          if (!active || !info.value) return;
          const parsed = (
            info.value.data as { parsed?: { info?: { decimals?: number } } }
          ).parsed;
          if (parsed?.info?.decimals != null) {
            setQuoteDecimals(Number(parsed.info.decimals));
          }
        })
        .catch(() => {});
    } catch {
      // ignore
    }
    return () => {
      active = false;
    };
  }, [quoteMintStr, balances, connection]);

  const tokenDirectory = useMemo(() => {
    const map = new Map<string, TokenOption>();
    map.set(WSOL_MINT_STR, {
      mint: WSOL_MINT_STR,
      symbol: 'SOL',
      decimals: 9,
      balance: balances?.solLamports,
    });
    for (const t of knownTokens) {
      map.set(t.mint, { ...t });
    }
    if (balances) {
      for (const t of balances.tokens.values()) {
        if (t.amount > 0n) {
          const existing = map.get(t.mint);
          map.set(t.mint, {
            mint: t.mint,
            symbol: existing?.symbol ?? shortenAddress(t.mint, 4, 4),
            decimals: t.decimals,
            balance: t.amount,
          });
        }
      }
    }
    return [...map.values()];
  }, [balances, knownTokens]);

  const filteredBaseOptions = useMemo(() => {
    const q = baseSearch.trim().toLowerCase();
    return tokenDirectory
      .filter((t) => t.mint !== quoteMintStr.trim())
      .filter(
        (t) =>
          !q || t.symbol.toLowerCase().includes(q) || t.mint.toLowerCase().includes(q),
      )
      .slice(0, 6);
  }, [tokenDirectory, baseSearch, quoteMintStr]);

  const filteredQuoteOptions = useMemo(() => {
    const q = quoteSearch.trim().toLowerCase();
    return tokenDirectory
      .filter((t) => t.mint !== baseMintStr.trim())
      .filter(
        (t) =>
          !q || t.symbol.toLowerCase().includes(q) || t.mint.toLowerCase().includes(q),
      )
      .slice(0, 4);
  }, [tokenDirectory, quoteSearch, baseMintStr]);

  const baseSymbol =
    tokenDirectory.find((t) => t.mint === baseMintStr.trim())?.symbol ??
    (baseMintStr.trim() ? shortenAddress(baseMintStr.trim(), 4, 3) : 'BASE');
  const quoteSymbol =
    quoteMintStr.trim() === WSOL_MINT_STR
      ? 'SOL'
      : tokenDirectory.find((t) => t.mint === quoteMintStr.trim())?.symbol ??
        shortenAddress(quoteMintStr.trim(), 4, 3);

  const baseMintPk = useMemo(() => {
    try {
      return new PublicKey(baseMintStr.trim());
    } catch {
      return null;
    }
  }, [baseMintStr]);

  const quoteMintPk = useMemo(() => {
    try {
      return new PublicKey(quoteMintStr.trim());
    } catch {
      return null;
    }
  }, [quoteMintStr]);

  const baseInRaw = parseUnits(baseAmountStr, baseDecimals) ?? 0n;
  const quoteInRaw = parseUnits(quoteAmountStr, quoteDecimals) ?? 0n;

  const lpPreview = useMemo(() => {
    if (baseInRaw <= 0n || quoteInRaw <= 0n) return { quote: null, error: null };
    try {
      return { quote: quoteCreatePool(baseInRaw, quoteInRaw), error: null };
    } catch (err) {
      return {
        quote: null,
        error: err instanceof Error ? err.message : 'Initial deposit too small',
      };
    }
  }, [baseInRaw, quoteInRaw]);

  const startingPrice = useMemo(() => {
    if (baseInRaw <= 0n || quoteInRaw <= 0n) return null;
    const bFloat = Number(baseInRaw) / 10 ** baseDecimals;
    const qFloat = Number(quoteInRaw) / 10 ** quoteDecimals;
    return bFloat > 0 ? qFloat / bFloat : null;
  }, [baseInRaw, quoteInRaw, baseDecimals, quoteDecimals]);

  const estimatedTvlUsd = useMemo(() => {
    if (quoteInRaw <= 0n) return null;
    const qFloat = Number(quoteInRaw) / 10 ** quoteDecimals;
    return quoteMintStr.trim() === WSOL_MINT_STR ? qFloat * 2 * solUsd : qFloat * 2;
  }, [quoteInRaw, quoteDecimals, quoteMintStr, solUsd]);

  const derivedPoolPda = useMemo(() => {
    if (!wallet.publicKey || !baseMintPk || !quoteMintPk) return null;
    try {
      return derivePoolPda(poolIndex, wallet.publicKey, baseMintPk, quoteMintPk);
    } catch {
      return null;
    }
  }, [wallet.publicKey, poolIndex, baseMintPk, quoteMintPk]);

  async function handleCreatePool() {
    if (!wallet.publicKey || !baseMintPk || !quoteMintPk || !lpPreview.quote || !ackPrice) return;
    setSubmitting(true);
    try {
      const tx = buildCreatePoolTx({
        creator: wallet.publicKey,
        baseMint: baseMintPk,
        quoteMint: quoteMintPk,
        index: poolIndex,
        baseAmountIn: baseInRaw,
        quoteAmountIn: quoteInRaw,
      });

      const latest = await connection.getLatestBlockhash('confirmed');
      tx.feePayer = wallet.publicKey;
      tx.recentBlockhash = latest.blockhash;
      const sig = await wallet.sendTransaction(tx, connection, {
        preflightCommitment: 'confirmed',
      });
      await connection.confirmTransaction(
        {
          signature: sig,
          blockhash: latest.blockhash,
          lastValidBlockHeight: latest.lastValidBlockHeight,
        },
        'confirmed',
      );

      const poolAddr = derivedPoolPda?.toBase58() ?? '';
      setCreatedPool(poolAddr);
      pushToast({
        tone: 'success',
        title: 'Pool created',
        detail: `Initial LP: ${formatUnits(lpPreview.quote.creatorLp, 9, 4)} LP minted.`,
        txSignature: sig,
      });
      loadBalances();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Create pool failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] pb-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-1)]">
            Create Pool
          </h1>
          <p className="text-xs text-[var(--text-3)]">
            Initialize a constant-product AMM pool (0.20% LP / 0.05% Protocol / 0.05% Creator).
          </p>
        </div>
        <Badge variant="neutral">
          <span className="font-num">FEE TIER 30 BPS</span>
        </Badge>
      </div>

      {createdPool && (
        <div className="rounded border border-[var(--brand-line)] bg-[var(--brand-wash)] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            Pool deployed: <strong className="font-num text-[var(--text-1)]">{createdPool}</strong>
          </span>
          <button
            type="button"
            onClick={() => navigate(`/pool/${createdPool}`)}
            className="rounded bg-[var(--brand)] px-3 py-1 font-bold text-[var(--on-brand)] cursor-pointer"
          >
            Open Pool
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_420px] gap-4 items-start">
        {/* Left Column: Pool Form */}
        <section className="surface-card p-4 space-y-4">
          {/* Base Token Search & Select */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Base Token Mint
              </label>
              <span className="font-num text-[11px] text-[var(--text-3)]">
                Decimals: {baseDecimals}
              </span>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-3)]" />
              <input
                type="text"
                value={baseSearch}
                onChange={(e) => {
                  setBaseSearch(e.target.value);
                  try {
                    new PublicKey(e.target.value.trim());
                    setBaseMintStr(e.target.value.trim());
                  } catch {
                    // search query only
                  }
                }}
                placeholder="Search by symbol or paste SPL mint address..."
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] pl-8 pr-3 text-xs text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
            <input
              type="text"
              value={baseMintStr}
              onChange={(e) => setBaseMintStr(e.target.value)}
              placeholder="Base mint pubkey"
              className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-1)] px-3 font-num text-xs text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
            />
            {filteredBaseOptions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {filteredBaseOptions.map((t) => (
                  <button
                    key={t.mint}
                    type="button"
                    onClick={() => setBaseMintStr(t.mint)}
                    className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] cursor-pointer ${
                      baseMintStr.trim() === t.mint
                        ? 'border-[var(--brand)] bg-[var(--brand-wash)] text-[var(--text-1)]'
                        : 'border-[var(--line)] bg-[var(--ink-1)] text-[var(--text-2)] hover:border-[var(--line-strong)]'
                    }`}
                  >
                    <TokenIcon symbol={t.symbol} mint={t.mint} size={16} />
                    <span className="font-semibold">{t.symbol}</span>
                    {t.balance != null && (
                      <span className="font-num text-[var(--text-3)]">
                        {formatUnits(t.balance, t.decimals, 2)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Quote Token Search & Select */}
          <div className="space-y-2 border-t border-[var(--line)] pt-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Quote Token Mint
              </label>
              <span className="font-num text-[11px] text-[var(--text-3)]">
                Decimals: {quoteDecimals}
              </span>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-3)]" />
              <input
                type="text"
                value={quoteSearch}
                onChange={(e) => setQuoteSearch(e.target.value)}
                placeholder="Filter quote token..."
                className="h-8 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] pl-8 pr-3 text-xs text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
            <input
              type="text"
              value={quoteMintStr}
              onChange={(e) => setQuoteMintStr(e.target.value)}
              className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-1)] px-3 font-num text-xs text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5">
              {filteredQuoteOptions.map((t) => (
                <button
                  key={t.mint}
                  type="button"
                  onClick={() => setQuoteMintStr(t.mint)}
                  className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] cursor-pointer ${
                    quoteMintStr.trim() === t.mint
                      ? 'border-[var(--brand)] bg-[var(--brand-wash)] text-[var(--text-1)]'
                      : 'border-[var(--line)] bg-[var(--ink-1)] text-[var(--text-2)] hover:border-[var(--line-strong)]'
                  }`}
                >
                  <TokenIcon symbol={t.symbol} mint={t.mint} size={16} />
                  <span className="font-semibold">{t.symbol}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Initial Deposit Amounts */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[var(--line)] pt-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Initial {baseSymbol} Deposit
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={baseAmountStr}
                onChange={(e) => setBaseAmountStr(e.target.value)}
                placeholder="1000000"
                className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-3 font-num text-sm text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Initial {quoteSymbol} Deposit
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={quoteAmountStr}
                onChange={(e) => setQuoteAmountStr(e.target.value)}
                placeholder="10"
                className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-3 font-num text-sm text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
          </div>

          {/* Pool Index & Fee Tier */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-[var(--line)] pt-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Pool Index
              </label>
              <input
                type="number"
                min={0}
                max={65535}
                value={poolIndex}
                onChange={(e) => setPoolIndex(Math.max(0, Number(e.target.value) || 0))}
                className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-3 font-num text-xs text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
              />
            </div>
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold uppercase tracking-widest text-[var(--text-3)]">
                Fee Tier Breakdown
              </span>
              <div className="h-9 rounded border border-[var(--line)] bg-[var(--ink-1)] px-3 flex items-center justify-between font-num text-xs text-[var(--text-2)]">
                <span>20 bps LP</span>
                <span>5 bps Proto</span>
                <span>5 bps Creator</span>
              </div>
            </div>
          </div>

          {lpPreview.error && (
            <div className="rounded border border-[var(--down)]/40 bg-[var(--down-wash)] px-3 py-2 text-xs text-[var(--down)]">
              {lpPreview.error}
            </div>
          )}

          <label className="flex items-start gap-2 text-xs text-[var(--text-2)] cursor-pointer">
            <input
              type="checkbox"
              checked={ackPrice}
              onChange={(e) => setAckPrice(e.target.checked)}
              className="mt-0.5 accent-[var(--brand)]"
            />
            <span>
              Confirm initial deposit ratio sets the starting spot price and permanently locks 100
              minimum LP units.
            </span>
          </label>

          {!wallet.connected ? (
            <button
              type="button"
              onClick={() => setVisible(true)}
              className="w-full h-10 inline-flex items-center justify-center gap-2 rounded bg-[var(--brand)] text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] cursor-pointer"
            >
              <Wallet className="h-4 w-4" />
              <span>Connect Wallet to Deploy Pool</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={submitting || !baseMintPk || !quoteMintPk || !lpPreview.quote || !ackPrice}
              onClick={handleCreatePool}
              className="w-full h-10 rounded bg-[var(--brand)] text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] disabled:opacity-40 cursor-pointer"
            >
              {submitting ? 'Deploying Pool...' : `Create ${baseSymbol}/${quoteSymbol} Pool`}
            </button>
          )}
        </section>

        {/* Right Column: Live Pool Preview */}
        <aside className="surface-card p-4 space-y-3 lg:sticky lg:top-16">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-2.5">
            <div className="flex items-center gap-2">
              <PairIcons
                baseSymbol={baseSymbol}
                baseMint={baseMintStr.trim()}
                quoteSymbol={quoteSymbol}
                quoteMint={quoteMintStr.trim()}
                size={24}
                sideBySide
              />
              <span className="text-sm font-bold text-[var(--text-1)]">
                {baseSymbol}/{quoteSymbol}
              </span>
            </div>
            <Badge variant="canonical">LIVE PREVIEW</Badge>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Stat
              label="Initial Price"
              value={startingPrice != null ? `${formatPrice(startingPrice)} ${quoteSymbol}` : '—'}
            />
            <Stat
              label="Estimated TVL"
              value={estimatedTvlUsd != null ? formatUsd(estimatedTvlUsd) : '—'}
            />
            <Stat
              label="Initial LP Tokens"
              value={lpPreview.quote ? formatUnits(lpPreview.quote.creatorLp, 9, 4) : '—'}
              sub="100 locked"
            />
            <Stat
              label="LP Fee Rate"
              value="0.20%"
              sub="0.30% total"
            />
          </div>

          <div className="rounded border border-[var(--line)] bg-[var(--ink-1)] p-3 space-y-2 text-xs">
            <div className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
              Fee Projection (0.20% LP Share)
            </div>
            {[10_000, 50_000, 250_000].map((vol) => {
              const dailyFee = vol * 0.002;
              const apr =
                estimatedTvlUsd && estimatedTvlUsd > 0
                  ? (dailyFee / estimatedTvlUsd) * 365 * 100
                  : null;
              return (
                <div key={vol} className="flex items-center justify-between font-num">
                  <span className="text-[var(--text-3)]">At {formatUsd(vol)} / 24h vol</span>
                  <span className="text-[var(--text-1)]">
                    {formatUsd(dailyFee)}/d
                    {apr != null && (
                      <span className="ml-2 text-[var(--brand)]">({apr.toFixed(1)}% APR)</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="rounded border border-[var(--line)] bg-[var(--ink-1)] p-3 space-y-1 text-xs">
            <span className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
              Derived Pool PDA
            </span>
            <div className="font-num text-[11px] text-[var(--text-2)] break-all">
              {derivedPoolPda ? derivedPoolPda.toBase58() : 'Connect wallet & enter valid mints'}
            </div>
          </div>

          <div className="text-right">
            <Link to="/" className="text-xs text-[var(--text-3)] hover:text-[var(--text-1)]">
              Back to Pool Explorer →
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
