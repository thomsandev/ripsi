// Minimal loader-v3 deployer (the local solana CLI 1.18 can't parse sBPF v3 ELFs).
// usage: tsx scripts/deploy-sbf.mts <program-keypair.json> <program.so> <sim|send>
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY, ComputeBudgetProgram } from "@solana/web3.js";
import fs from "fs";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const kp = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const [, , progKp, soPath, mode] = process.argv;
const payer = kp(process.env.HOME + "/.config/solana/id.json");
const prog = kp(progKp);
const so = fs.readFileSync(soPath);
const conn = new Connection(process.env.RPC ?? "https://api.devnet.solana.com", "confirmed");
const cuPrice = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10000 });
const buffer = Keypair.generate();
const resumeBuffer = process.env.BUFFER ? new PublicKey(process.env.BUFFER) : null;
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  for (let a = 0; ; a++) { try { return await fn(); } catch (e) { if (a >= 10) throw e; await new Promise((r) => setTimeout(r, 2000 * (a + 1))); } }
}
let bh: { blockhash: string; lastValidBlockHeight: number; at: number } | null = null;
async function getBh() {
  if (!bh || Date.now() - bh.at > 20_000) bh = { ...(await retry(() => conn.getLatestBlockhash())), at: Date.now() };
  return bh;
}
const bufLen = 37 + so.length;
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

async function send(ixs: TransactionInstruction[], signers: Keypair[]) {
  for (let attempt = 0; ; attempt++) {
    try {
      const tx = new Transaction().add(cuPrice, ...ixs);
      tx.feePayer = payer.publicKey;
      const { blockhash, lastValidBlockHeight } = await getBh();
      tx.recentBlockhash = blockhash; tx.sign(payer, ...signers);
      const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
      const r = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      if (r.value.err) throw new Error(JSON.stringify(r.value.err));
      return sig;
    } catch (e) {
      if (attempt >= 10) throw e;
      bh = null;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

// 1. create + init buffer (authority = payer)
const bufPk = resumeBuffer ?? buffer.publicKey;
if (!resumeBuffer) {
const bufRent = await retry(() => conn.getMinimumBalanceForRentExemption(bufLen));
await send([
  SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: bufPk, lamports: bufRent, space: bufLen, programId: LOADER }),
  new TransactionInstruction({ programId: LOADER, data: u32(0), keys: [
    { pubkey: bufPk, isSigner: false, isWritable: true },
    { pubkey: payer.publicKey, isSigner: false, isWritable: false }] }),
], [buffer]);
}
console.log("buffer", bufPk.toBase58());
const existing = (await retry(() => conn.getAccountInfo(bufPk)))!.data.subarray(37);

// 2. write chunks: throttled fire-and-forget, then re-read the buffer and resend missing chunks
const CHUNK = 900;
const writeIx = (o: number) => {
  const bytes = so.subarray(o, o + CHUNK);
  return new TransactionInstruction({ programId: LOADER, data: Buffer.concat([u32(1), u32(o), u64(bytes.length), bytes]), keys: [
    { pubkey: bufPk, isSigner: false, isWritable: true },
    { pubkey: payer.publicKey, isSigner: true, isWritable: false }] });
};
for (let round = 1; ; round++) {
  const cur = (await retry(() => conn.getAccountInfo(bufPk)))!.data.subarray(37);
  const todo: number[] = [];
  for (let o = 0; o < so.length; o += CHUNK) if (!cur.subarray(o, o + CHUNK).equals(so.subarray(o, o + CHUNK))) todo.push(o);
  console.log(`round ${round}: ${todo.length} chunks to write`);
  if (todo.length === 0) break;
  if (round > 12) throw new Error("too many rounds");
  const { blockhash: rb } = await retry(() => conn.getLatestBlockhash());
  for (const o of todo) {
    const tx = new Transaction().add(cuPrice, writeIx(o));
    tx.feePayer = payer.publicKey; tx.recentBlockhash = rb; tx.sign(payer);
    await retry(() => conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 }));
    await new Promise((r) => setTimeout(r, 350));
  }
  await new Promise((r) => setTimeout(r, 15000));
}
console.log("buffer verified");

// 3. deploy with 1.5x max len
const maxLen = Math.floor(so.length * 1.5);
const [pd] = PublicKey.findProgramAddressSync([prog.publicKey.toBuffer()], LOADER);
const deployIxs = [
  SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: prog.publicKey, lamports: await retry(() => conn.getMinimumBalanceForRentExemption(36)), space: 36, programId: LOADER }),
  new TransactionInstruction({ programId: LOADER, data: Buffer.concat([u32(2), u64(maxLen)]), keys: [
    { pubkey: payer.publicKey, isSigner: true, isWritable: true },
    { pubkey: pd, isSigner: false, isWritable: true },
    { pubkey: prog.publicKey, isSigner: false, isWritable: true },
    { pubkey: bufPk, isSigner: false, isWritable: true },
    { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: payer.publicKey, isSigner: true, isWritable: false }] }),
];
const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), cuPrice, ...deployIxs);
tx.feePayer = payer.publicKey; tx.recentBlockhash = (await getBh()).blockhash; tx.sign(payer, prog);
const sim = await retry(() => conn.simulateTransaction(tx));
console.log("simulate:", JSON.stringify(sim.value.err), (sim.value.logs || []).slice(-3).join(" | "));
if (mode === "send" && !sim.value.err) {
  await send([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...deployIxs], [prog]);
  console.log("DEPLOYED", prog.publicKey.toBase58());
} else {
  console.log("not deployed; buffer left at", bufPk.toBase58());
  process.exitCode = 2;
}
