import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { PublicKey } from '@solana/web3.js';
import {
  buildCreatePoolTx,
  derivePoolPda,
  NATIVE_MINT,
  quoteCreatePool,
} from '@juice-clone/sdk';
import { fetchWalletBalances, type WalletBalances } from '../lib/chain';
import { formatPrice, formatUnits, parseUnits, shortenAddress } from '../lib/format';
import { useToast } from '../context/ToastContext';

const WSOL_MINT_STR = NATIVE_MINT.toBase58();

export function CreatePoolPage() {
  const { connection } = useConnection();
  const wallet = useWallet();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const [balances, setBalances] = useState<WalletBalances | null>(null);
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

  // Resolve base mint decimals from wallet holdings or RPC
  useEffect(() => {
    let active = true;
    const trimmed = baseMintStr.trim();
    if (!trimmed) return;
    const held = balances?.tokens.get(trimmed);
    if (held) {
      setBaseDecimals(held.decimals);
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
      // invalid pubkey while typing
    }
    return () => {
      active = false;
    };
  }, [baseMintStr, balances, connection]);

  // Resolve quote mint decimals
  useEffect(() => {
    let active = true;
    const trimmed = quoteMintStr.trim();
    if (trimmed === WSOL_MINT_STR) {
      setQuoteDecimals(9);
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
  }, [quoteMintStr, connection]);

  const walletTokens = useMemo(() => {
    if (!balances) return [];
    return [...balances.tokens.values()].filter(
      (t) => t.amount > 0n && t.mint !== WSOL_MINT_STR,
    );
  }, [balances]);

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
        title: 'Pool created on Devnet',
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
    <div className="mx-auto max-w-[1160px] px-4 py-8 sm:px-6 space-y-6">
      <header>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--text-1)]">
          Create Pool
        </h1>
        <p className="mt-1.5 text-sm text-[var(--text-2)]">
          Open a new constant-product AMM pool on Solana Devnet. Your initial base and quote
          deposits set the starting price.
        </p>
      </header>

      {createdPool && (
        <div className="surface-card border-[var(--brand-line)] p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-[var(--brand)]">Pool deployed successfully!</p>
            <p className="mt-0.5 text-xs num text-[var(--text-2)]">{createdPool}</p>
          </div>
          <div className="flex gap-2">
            <Link
              to={`/pool/${createdPool}`}
              className="rounded-lg bg-[var(--brand)] px-4 py-2 text-xs font-bold text-[var(--on-brand)]"
            >
              Open pool
            </Link>
            <button
              type="button"
              onClick={() => setCreatedPool(null)}
              className="rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-4 py-2 text-xs font-semibold text-[var(--text-2)]"
            >
              Create another
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 surface-panel p-6 space-y-5">
          {!wallet.publicKey ? (
            <div className="py-8 text-center space-y-4">
              <p className="text-sm text-[var(--text-2)]">
                Connect your Devnet wallet holding the base token and SOL to deploy a pool.
              </p>
              <div className="inline-block">
                <WalletMultiButton />
              </div>
            </div>
          ) : (
            <>
              <div className="space-y-3">
                <h2 className="text-base font-bold text-[var(--text-1)]">1. Token Pair</h2>
                {walletTokens.length > 0 && (
                  <div>
                    <label className="block text-xs text-[var(--text-3)] mb-1">
                      Select base token from wallet
                    </label>
                    <select
                      value={walletTokens.some((t) => t.mint === baseMintStr) ? baseMintStr : ''}
                      onChange={(e) => setBaseMintStr(e.target.value)}
                      className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-sm text-[var(--text-1)]"
                    >
                      <option value="">Choose a wallet token…</option>
                      {walletTokens.map((t) => (
                        <option key={t.mint} value={t.mint}>
                          {shortenAddress(t.mint, 6, 6)} ({formatUnits(t.amount, t.decimals, 4)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[var(--text-3)] mb-1">
                      Base Mint Address
                    </label>
                    <input
                      type="text"
                      placeholder="Base SPL mint pubkey"
                      value={baseMintStr}
                      onChange={(e) => setBaseMintStr(e.target.value)}
                      className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-xs text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-3)] mb-1">
                      Quote Mint Address (WSOL default)
                    </label>
                    <input
                      type="text"
                      value={quoteMintStr}
                      onChange={(e) => setQuoteMintStr(e.target.value)}
                      className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-xs text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 text-xs">
                  <label className="block">
                    <span className="text-[var(--text-3)]">Pool Index (u16)</span>
                    <input
                      type="number"
                      min={0}
                      max={65535}
                      value={poolIndex}
                      onChange={(e) => setPoolIndex(Math.max(0, Number(e.target.value)))}
                      className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[var(--text-3)]">Base Decimals</span>
                    <input
                      type="number"
                      min={0}
                      max={18}
                      value={baseDecimals}
                      onChange={(e) => setBaseDecimals(Number(e.target.value))}
                      className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[var(--text-3)]">Quote Decimals</span>
                    <input
                      type="number"
                      min={0}
                      max={18}
                      value={quoteDecimals}
                      onChange={(e) => setQuoteDecimals(Number(e.target.value))}
                      className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2"
                    />
                  </label>
                </div>
              </div>

              <hr className="border-[var(--line)]" />

              <div className="space-y-3">
                <h2 className="text-base font-bold text-[var(--text-1)]">2. Initial Liquidity</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex justify-between text-xs text-[var(--text-3)] mb-1">
                      <span>Base deposit</span>
                      {baseMintStr && balances?.tokens.get(baseMintStr.trim()) && (
                        <button
                          type="button"
                          onClick={() => {
                            const t = balances.tokens.get(baseMintStr.trim())!;
                            setBaseAmountStr(
                              formatUnits(t.amount, t.decimals, 6).replace(/,/g, ''),
                            );
                          }}
                          className="num text-[var(--text-2)] hover:text-[var(--brand)]"
                        >
                          Max:{' '}
                          {formatUnits(
                            balances.tokens.get(baseMintStr.trim())!.amount,
                            balances.tokens.get(baseMintStr.trim())!.decimals,
                            4,
                          )}
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={baseAmountStr}
                      onChange={(e) => setBaseAmountStr(e.target.value)}
                      className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-base text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-xs text-[var(--text-3)] mb-1">
                      <span>
                        Quote deposit ({quoteMintStr.trim() === WSOL_MINT_STR ? 'SOL' : 'Token'})
                      </span>
                      {balances && quoteMintStr.trim() === WSOL_MINT_STR && (
                        <span className="num text-[var(--text-2)]">
                          Bal: {formatUnits(balances.solLamports, 9, 4)} SOL
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={quoteAmountStr}
                      onChange={(e) => setQuoteAmountStr(e.target.value)}
                      className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2.5 text-base text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
                    />
                  </div>
                </div>

                {lpPreview.error && (
                  <p className="rounded-lg border border-[var(--down)]/40 bg-[var(--down-wash)] px-3 py-2 text-xs text-[var(--down)]">
                    {lpPreview.error}
                  </p>
                )}

                <dl className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3.5 text-xs">
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-3)]">Derived Pool PDA</dt>
                    <dd className="num text-[var(--text-2)]">
                      {derivedPoolPda ? shortenAddress(derivedPoolPda.toBase58(), 6, 6) : '–'}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-3)]">Starting Price</dt>
                    <dd className="num font-semibold text-[var(--text-1)]">
                      {startingPrice != null
                        ? `${formatPrice(startingPrice)} ${quoteMintStr.trim() === WSOL_MINT_STR ? 'SOL' : 'Quote'}`
                        : '–'}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-3)]">Initial LP (Total / Locked Min)</dt>
                    <dd className="num text-[var(--text-2)]">
                      {lpPreview.quote
                        ? `${formatUnits(lpPreview.quote.initialLp, 9, 4)} / ${lpPreview.quote.lockedLp.toString()} units`
                        : '–'}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-[var(--text-3)]">Your Minted LP</dt>
                    <dd className="num font-bold text-[var(--brand)]">
                      {lpPreview.quote
                        ? `${formatUnits(lpPreview.quote.creatorLp, 9, 4)} LP`
                        : '–'}
                    </dd>
                  </div>
                </dl>

                <label className="flex items-start gap-2.5 text-xs text-[var(--text-2)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={ackPrice}
                    onChange={(e) => setAckPrice(e.target.checked)}
                    className="mt-0.5 accent-[var(--brand)]"
                  />
                  <span>
                    I understand my deposit ratio sets the initial pool price and 100 minimum
                    liquidity units are permanently locked in the pool.
                  </span>
                </label>

                <button
                  type="button"
                  disabled={
                    !baseMintPk ||
                    !quoteMintPk ||
                    !lpPreview.quote ||
                    !ackPrice ||
                    submitting
                  }
                  onClick={handleCreatePool}
                  className="w-full rounded-lg bg-[var(--brand)] py-3 text-sm font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)]"
                >
                  {submitting ? 'Deploying pool…' : 'Create Pool on Devnet'}
                </button>
              </div>
            </>
          )}
        </section>

        <aside className="lg:col-span-5 space-y-4">
          <div className="surface-panel p-5 space-y-2">
            <h3 className="text-sm font-bold text-[var(--text-1)]">Constant-Product Invariant</h3>
            <p className="text-xs leading-relaxed text-[var(--text-2)]">
              Juice AMM pools use <span className="num text-[var(--text-1)]">x · y = k</span> across
              all positive prices. Initial LP supply equals{' '}
              <span className="num text-[var(--text-1)]">⌊√(base · quote)⌋</span>, with{' '}
              <span className="num text-[var(--text-1)]">100</span> units locked to prevent division
              by zero.
            </p>
          </div>
          <div className="surface-panel p-5 space-y-2">
            <h3 className="text-sm font-bold text-[var(--text-1)]">Automatic WSOL Wrapping</h3>
            <p className="text-xs leading-relaxed text-[var(--text-2)]">
              When pairing with <span className="num text-[var(--text-1)]">SOL</span> (WSOL mint),{' '}
              <code className="num text-[var(--brand)]">@juice-clone/sdk</code> automatically wraps
              your native SOL into your WSOL associated token account inside the same transaction.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-1)] py-2.5 text-xs font-semibold text-[var(--text-2)] hover:text-[var(--text-1)]"
          >
            Browse existing pools
          </button>
        </aside>
      </div>
    </div>
  );
}
