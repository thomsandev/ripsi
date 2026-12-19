import { PROGRAM_IDS } from '@ripsi/sdk';
import { AddressPill } from '../components/AddressPill';
import { Badge } from '../components/Badge';

export function DocsPage() {
  const programs = [
    { name: 'AMM (Constant Product)', id: PROGRAM_IDS.juiceAmm.toBase58(), status: 'Immutable' },
    { name: 'LP Lock Vault', id: PROGRAM_IDS.juiceLock.toBase58(), status: 'Immutable' },
    { name: 'LP / Token Staking', id: PROGRAM_IDS.juiceStaking.toBase58(), status: 'Pausable (Withdraw Open)' },
    { name: 'Automated Band LP', id: PROGRAM_IDS.juiceBand.toBase58(), status: 'Pausable (Exit Open)' },
    { name: 'DCA & Limit Orders', id: PROGRAM_IDS.juiceDca.toBase58(), status: 'Pausable (Cancel Open)' },
  ];

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-4 space-y-4">
      <div className="border-b border-[var(--line)] pb-3">
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text-1)]">
          Ripsi Protocol Documentation & Security
        </h1>
        <p className="text-xs text-[var(--text-3)]">
          On-chain invariants, fee architecture, and verified program addresses.
        </p>
      </div>

      <section className="surface-card p-4 space-y-3">
        <h2 className="text-sm font-bold uppercase tracking-widest text-[var(--text-2)]">
          Deployed Program IDs
        </h2>
        <div className="divide-y divide-[var(--line)] text-xs">
          {programs.map((p) => (
            <div key={p.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[var(--text-1)]">{p.name}</span>
              <div className="flex items-center gap-2">
                <AddressPill address={p.id} />
                <Badge variant="verified">{p.status}</Badge>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <section className="surface-card p-4 space-y-2">
          <h2 className="text-sm font-bold text-[var(--text-1)]">AMM & Fee Mechanics</h2>
          <p className="text-[var(--text-2)] leading-relaxed">
            Constant-product invariant (x · y = k) with 100 minimum LP units permanently locked on
            pool creation. Default fee split is 30 bps total: 20 bps auto-compounded to LP
            reserves, 5 bps to protocol treasury, and 5 bps to the pool creator.
          </p>
        </section>

        <section className="surface-card p-4 space-y-2">
          <h2 className="text-sm font-bold text-[var(--text-1)]">LP Locks & Tier 5</h2>
          <p className="text-[var(--text-2)] leading-relaxed">
            Six duration tiers (0..4 time-locked, Tier 5 permanent). Extend transactions charge
            the configured fee and strictly forbid shortening lock duration. Tier 5 locks are
            irreversible on-chain and carry a 2x fee premium.
          </p>
        </section>

        <section className="surface-card p-4 space-y-2">
          <h2 className="text-sm font-bold text-[var(--text-1)]">Automated Band & DCA</h2>
          <p className="text-[var(--text-2)] leading-relaxed">
            Band positions rebalance into LP within configured bps bounds and exit automatically on
            breach or low liquidity. Owners can withdraw or close positions anytime, even when
            keeper execution is paused.
          </p>
        </section>

        <section className="surface-card p-4 space-y-2">
          <h2 className="text-sm font-bold text-[var(--text-1)]">Security & Audits</h2>
          <p className="text-[var(--text-2)] leading-relaxed">
            All 5 programs are verified with LiteSVM adversarial suites (checked u128 math,
            64-step bisection, rent-exemption guards, and strict owner/mint constraints).
          </p>
        </section>
      </div>
    </div>
  );
}
