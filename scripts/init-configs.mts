// Initialize admin configs for whichever programs are deployed (idempotent: skips existing configs).
import * as anchorNs from "@coral-xyz/anchor";
const anchor: any = (anchorNs as any).default ?? anchorNs;
const { BN, Program } = (anchor as any).default ?? anchor;
import { Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import fs from "fs";
const idl = (n: string) => JSON.parse(fs.readFileSync(`target/idl/${n}.json`, "utf8"));
const walletPath = process.env.WALLET_PATH ?? (process.env.HOME + "/.config/solana/id.json");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(walletPath, "utf8"))));
const conn = new Connection(process.env.RPC ?? process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const provider = new anchor.AnchorProvider(conn, new anchor.Wallet(payer), { commitment: "confirmed" });
const keeper = new PublicKey(process.env.KEEPER ?? payer.publicKey.toBase58());
const me = payer.publicKey;
const pda = (seed: string, pid: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from(seed)], pid)[0];
const deployed = async (pid: PublicKey) => !!(await conn.getAccountInfo(pid));
const only = (process.env.ONLY ?? "").split(",").filter(Boolean);

const steps: Record<string, () => Promise<void>> = {
  juice_amm: async () => {
    const p = new Program(idl("juice_amm"), provider); const cfg = pda("global_config", p.programId);
    if (await conn.getAccountInfo(cfg)) return console.log("amm config exists");
    await p.methods.initializeConfig(20, 5, 5).accountsStrict({ admin: me, protocolFeeRecipient: me, globalConfig: cfg, systemProgram: SystemProgram.programId }).rpc();
    console.log("amm config initialized", cfg.toBase58());
  },
  juice_lock: async () => {
    const p = new Program(idl("juice_lock"), provider); const cfg = pda("lock_config", p.programId);
    if (await conn.getAccountInfo(cfg)) return console.log("lock config exists");
    await p.methods.initializeConfig(new BN(10_000_000)).accountsStrict({ admin: me, treasury: me, lockConfig: cfg, systemProgram: SystemProgram.programId }).rpc();
    console.log("lock config initialized", cfg.toBase58());
  },
  juice_staking: async () => {
    const p = new Program(idl("juice_staking"), provider); const cfg = pda("stake_config", p.programId);
    if (await conn.getAccountInfo(cfg)) return console.log("staking config exists");
    await p.methods.initializeConfig().accountsPartial({ admin: me, stakeConfig: cfg }).rpc();
    console.log("staking config initialized", cfg.toBase58());
  },
  juice_band: async () => {
    const p = new Program(idl("juice_band"), provider); const cfg = pda("band_config", p.programId);
    if (await conn.getAccountInfo(cfg)) return console.log("band config exists");
    await p.methods.initConfig(keeper, me, false, new BN(100_000_000), new BN("100000000000"), new BN("500000000000"), new BN("1000000000000"),
      new BN(1_000_000_000), new BN(1), new BN(7 * 86_400), new BN(1_000_000), new BN(1_000_000), new BN(500_000), 5)
      .accountsPartial({ admin: me }).rpc();
    console.log("band config initialized", cfg.toBase58());
  },
  juice_dca: async () => {
    const p = new Program(idl("juice_dca"), provider); const cfg = pda("dca_config", p.programId);
    if (await conn.getAccountInfo(cfg)) return console.log("dca config exists");
    await p.methods.initConfig(keeper, me, false, new BN(2), new BN(3600), new BN(500_000), 5, new BN(10_000_000),
      new BN("50000000000"), new BN("100000000000"), new BN("200000000000"), new BN("1000000000000"))
      .accountsPartial({ admin: me }).rpc();
    console.log("dca config initialized", cfg.toBase58());
  },
};
for (const [name, fn] of Object.entries(steps)) {
  if (only.length && !only.includes(name)) continue;
  const pid = new PublicKey(idl(name).address);
  if (!(await deployed(pid))) { console.log(name, "not deployed yet; skipping"); continue; }
  await fn();
}
