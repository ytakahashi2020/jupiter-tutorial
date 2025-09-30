import "dotenv/config";
import bs58 from "bs58";
import { Buffer } from "node:buffer";
import { Connection, Keypair, VersionedTransaction } from "@solana/web3.js";

const LITE_BASE = "https://lite-api.jup.ag/swap/v1";
const RPC_URL = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";

// ======== 秘密鍵の読込み（Base58 or JSON）========
function loadKeypairFromEnv() {
  const base58 = process.env.PRIVATE_KEY_BASE58;
  const json = process.env.PRIVATE_KEY_JSON;
  if (base58) return Keypair.fromSecretKey(bs58.decode(base58));
  if (json) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(json)));
  throw new Error(
    "秘密鍵が未設定です。PRIVATE_KEY_BASE58 か PRIVATE_KEY_JSON を .env に設定してください。"
  );
}

// ======== パラメータ（例：SOL→USDC を 0.1 SOL）========
const INPUT_MINT = "So11111111111111111111111111111111111111112"; // SOL (9桁)
const OUTPUT_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"; // USDC (6桁)
const AMOUNT_LAMPORTS = 1_000_000; // 0.001 SOL
const SLIPPAGE_BPS = 50; // 0.5%

// ======== メイン処理 ========
async function main() {
  const keypair = loadKeypairFromEnv();
  const connection = new Connection(RPC_URL, "confirmed");

  // 1) Quote（見積り）取得
  const quoteUrl = new URL(`${LITE_BASE}/quote`);
  quoteUrl.searchParams.set("inputMint", INPUT_MINT);
  quoteUrl.searchParams.set("outputMint", OUTPUT_MINT);
  quoteUrl.searchParams.set("amount", AMOUNT_LAMPORTS.toString()); // 小数点なしの整数
  quoteUrl.searchParams.set("slippageBps", SLIPPAGE_BPS.toString()); // 許容スリッページ(bps)
  quoteUrl.searchParams.set("restrictIntermediateTokens", "true"); // 中継トークンを高流動に制限（安定化）

  const quoteRes = await fetch(quoteUrl);
  if (!quoteRes.ok)
    throw new Error(
      `Quote failed: ${quoteRes.status} ${await quoteRes.text()}`
    );
  const quote = await quoteRes.json();

  console.log("--- Quote Summary ---");
  console.log({
    inAmount: quote.inAmount, // 入力数量（整数）
    outAmount: quote.outAmount, // 見込み受取（スリッページ適用前）
    otherAmountThreshold: quote.otherAmountThreshold, // 最小受取（スリッページ適用後）
    slippageBps: quote.slippageBps,
    route: quote.routePlan.map((r) => r.swapInfo.label), // 経路ラベル例: ['Lifinity V2','Aquifer']
  });

  // 2) /swap で未署名トランザクション（base64）を生成
  const swapRes = await fetch(`${LITE_BASE}/swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      quoteResponse: quote, // 直前の /quote のJSON
      userPublicKey: keypair.publicKey.toBase58(), // 署名者
      // 混雑時の着地率を上げるオプション（任意）
      dynamicSlippage: true,
      dynamicComputeUnitLimit: true,
      // prioritizationFeeLamports: 10_000,       // 優先度手数料ヒント（必要なら）
      // destinationTokenAccount: "<受取用ATA>",   // 受取口座を直接指定したい場合
      // feeAccount: "<手数料受取ATA>"            // インテグレーター手数料を受取る場合
    }),
  });
  if (!swapRes.ok)
    throw new Error(
      `Swap build failed: ${swapRes.status} ${await swapRes.text()}`
    );
  const swapJson = await swapRes.json();

  // 3) 署名 → 送信
  const tx = VersionedTransaction.deserialize(
    Buffer.from(swapJson.swapTransaction, "base64")
  );
  tx.sign([keypair]);

  const latest = await connection.getLatestBlockhash();

  const sig = await connection.sendRawTransaction(tx.serialize(), {
    skipPreflight: false,
    maxRetries: 5,
  });
  console.log("\n✅ sent:", sig);
  console.log(`🔗 Explorer: https://solscan.io/tx/${sig}`);

  const conf = await connection.confirmTransaction(
    {
      signature: sig,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    },
    "confirmed"
  );

  console.log("🔎 confirmation status:", conf.value);
}

main().catch((err) => {
  console.error("❌ error:", err);
  process.exit(1);
});
