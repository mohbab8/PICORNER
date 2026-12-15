// a2u.js - App to User payment (Pi Testnet)
// يرسل 0.1 Test-Pi من محفظة التطبيق إلى المستخدم الذي يضغط الزر

const StellarSdk = require("stellar-sdk");

const PI_API = "https://api.minepi.com/v2";
const HORIZON = "https://api.testnet.minepi.com";
const NETWORK_PASSPHRASE = "Pi Testnet";
const AMOUNT = 0.1; // المبلغ ثابت من السيرفر

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Use POST" });
  }

  try {
    const { uid } = req.body || {};
    if (!uid) {
      return res.status(400).json({ error: "uid is required" });
    }

    const apiKey = process.env.PI_API_KEY;
    const walletSeed = process.env.PI_WALLET_SEED;
    if (!apiKey || !walletSeed) {
      const missing = [];
      if (!apiKey) missing.push("PI_API_KEY");
      if (!walletSeed) missing.push("PI_WALLET_SEED");
      return res.status(500).json({
        error: "Missing env variable(s): " + missing.join(" + "),
        vercelEnv: process.env.VERCEL_ENV || "unknown",
        vercelUrl: process.env.VERCEL_URL || "unknown",
      });
    }

    const headers = {
      Authorization: `Key ${apiKey}`,
      "Content-Type": "application/json",
    };

    // 1) إنشاء الدفعة
    const createPayment = () =>
      fetch(`${PI_API}/payments`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          payment: {
            amount: AMOUNT,
            memo: "Pi Corner test payment",
            metadata: { type: "a2u-test" },
            uid: uid,
          },
        }),
      });

    let createRes = await createPayment();
    let payment = await createRes.json();

    // إذا كانت هناك دفعة عالقة لنفس المستخدم نلغيها ونعيد المحاولة
    if (!createRes.ok && payment && payment.error === "ongoing_payment_found") {
      const stuckId =
        (payment.payment && payment.payment.identifier) || payment.identifier;
      if (stuckId) {
        await fetch(`${PI_API}/payments/${stuckId}/cancel`, {
          method: "POST",
          headers,
        });
        createRes = await createPayment();
        payment = await createRes.json();
      }
    }

    if (!createRes.ok) {
      return res.status(createRes.status).json({ step: "create", payment });
    }

    const paymentId = payment.identifier;
    const recipient = payment.to_address;
    if (!recipient) {
      return res
        .status(500)
        .json({ step: "recipient", error: "no to_address", payment });
    }

    // 2) بناء المعاملة وتوقيعها
    const server = new StellarSdk.Server(HORIZON);
    const keypair = StellarSdk.Keypair.fromSecret(walletSeed);
    const account = await server.loadAccount(keypair.publicKey());
    const fee = await server.fetchBaseFee();
    const timebounds = await server.fetchTimebounds(180);

    const tx = new StellarSdk.TransactionBuilder(account, {
      fee: String(fee),
      networkPassphrase: NETWORK_PASSPHRASE,
      timebounds: timebounds,
    })
      .addOperation(
        StellarSdk.Operation.payment({
          destination: recipient,
          asset: StellarSdk.Asset.native(),
          amount: String(AMOUNT),
        })
      )
      .addMemo(StellarSdk.Memo.text(paymentId))
      .build();

    tx.sign(keypair);

    // 3) إرسالها على شبكة Testnet
    const submitted = await server.submitTransaction(tx);
    const txid = submitted.hash;

    // 4) إكمال الدفعة
    const completeRes = await fetch(`${PI_API}/payments/${paymentId}/complete`, {
      method: "POST",
      headers,
      body: JSON.stringify({ txid }),
    });
    const completed = await completeRes.json();

    return res.status(200).json({ success: true, paymentId, txid, completed });
  } catch (err) {
    const detail =
      err && err.response && err.response.data ? err.response.data : null;
    return res
      .status(500)
      .json({ error: String((err && err.message) || err), detail });
  }
};
