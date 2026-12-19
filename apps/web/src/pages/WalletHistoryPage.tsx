import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import type { WalletHistoryItemDto } from '@ripsi/sdk';
import { ExternalLink, Wallet } from 'lucide-react';
import { getWalletHistory } from '../lib/api';
import { explorerTxUrl } from '../lib/config';
import { formatRelativeTime, shortenAddress } from '../lib/format';
import { Badge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';

export function WalletHistoryPage({ lastStreamTick }: { lastStreamTick: number }) {
  const wallet = useWallet();
  const { setVisible } = useWalletModal();
  const [items, setItems] = useState<WalletHistoryItemDto[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!wallet.publicKey) {
      setItems([]);
      return;
    }
    setLoading(true);
    try {
      const res = await getWalletHistory(wallet.publicKey.toBase58());
      setItems(res.items);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [wallet.publicKey]);

  useEffect(() => {
    load();
  }, [load, lastStreamTick]);

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-1)]">
            Wallet Activity
          </h1>
          <p className="text-xs text-[var(--text-3)]">
            Unified on-chain history across swaps, LP locks, Band positions, and DCA/Limit orders.
          </p>
        </div>
      </div>

      {!wallet.connected ? (
        <EmptyState
          kind="not-connected"
          title="Wallet not connected"
          description="Connect a Solana wallet to inspect your indexed swaps, locks, and orders."
          action={
            <button
              type="button"
              onClick={() => setVisible(true)}
              className="inline-flex items-center gap-1.5 rounded bg-[var(--brand)] px-3 py-1.5 text-xs font-bold text-[var(--on-brand)] cursor-pointer"
            >
              <Wallet className="h-3.5 w-3.5" />
              <span>Connect Wallet</span>
            </button>
          }
        />
      ) : loading && items.length === 0 ? (
        <div className="surface-card p-6 text-xs text-[var(--text-3)]">Loading history...</div>
      ) : items.length === 0 ? (
        <EmptyState
          kind="no-trades"
          title="No activity recorded yet"
          description="Swaps, LP locks, Band positions, and DCA orders for this wallet will appear here."
        />
      ) : (
        <div className="surface-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-[var(--ink-1)] border-b border-[var(--line)]">
                <tr className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                  <th className="py-2 pl-3 pr-2">Time</th>
                  <th className="py-2 px-2">Type</th>
                  <th className="py-2 px-2">Summary</th>
                  <th className="py-2 px-2">Pool</th>
                  <th className="py-2 px-2 text-right">Amount</th>
                  <th className="py-2 px-2 text-right">Status</th>
                  <th className="py-2 pl-2 pr-3 text-right">Tx</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {items.map((item) => (
                  <tr key={item.id} className="h-9 hover:bg-[var(--ink-2)]/70">
                    <td className="pl-3 pr-2 font-num text-[var(--text-3)]">
                      {formatRelativeTime(item.timestamp)}
                    </td>
                    <td className="px-2">
                      <Badge variant="neutral">{item.kind}</Badge>
                    </td>
                    <td className="px-2 font-semibold text-[var(--text-1)]">{item.summary}</td>
                    <td className="px-2 font-num">
                      {item.pool ? (
                        <Link
                          to={`/pool/${item.pool}`}
                          className="text-[var(--brand)] hover:underline"
                        >
                          {shortenAddress(item.pool, 4, 4)}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-2 text-right font-num text-[var(--text-2)]">
                      {item.amountText}
                    </td>
                    <td className="px-2 text-right">
                      <Badge variant={item.status === 'active' || item.status === 'confirmed' ? 'live' : 'neutral'}>
                        {item.status}
                      </Badge>
                    </td>
                    <td className="pl-2 pr-3 text-right">
                      {item.signature ? (
                        <a
                          href={explorerTxUrl(item.signature)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex text-[var(--text-3)] hover:text-[var(--brand)]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : (
                        '—'
                      )}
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
