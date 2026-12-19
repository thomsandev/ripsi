import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { shortenAddress } from '../lib/format';
import { explorerAddressUrl } from '../lib/config';

export function AddressPill({
  address,
  href,
  head = 4,
  tail = 4,
}: {
  address: string;
  href?: string;
  head?: number;
  tail?: number;
}) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard may be unavailable in non-HTTPS contexts
    }
  }

  return (
    <span className="inline-flex items-center gap-1 text-xs text-[var(--text-3)]">
      <span className="num text-[var(--text-2)]" title={address}>
        {shortenAddress(address, head, tail)}
      </span>
      <button
        type="button"
        onClick={handleCopy}
        title={copied ? 'Copied' : `Copy ${address}`}
        aria-label={copied ? 'Address copied' : `Copy address ${address}`}
        className="inline-grid h-5 w-5 place-items-center rounded text-[var(--text-3)] hover:bg-[var(--ink-3)] hover:text-[var(--text-1)]"
      >
        {copied ? <Check className="h-3 w-3 text-[var(--brand)]" /> : <Copy className="h-3 w-3" />}
      </button>
      <a
        href={href ?? explorerAddressUrl(address)}
        target="_blank"
        rel="noopener noreferrer"
        title="View on Solscan (Devnet)"
        aria-label="View on Solscan"
        className="inline-grid h-5 w-5 place-items-center rounded text-[var(--text-3)] hover:bg-[var(--ink-3)] hover:text-[var(--text-1)]"
      >
        <ExternalLink className="h-3 w-3" />
      </a>
    </span>
  );
}
