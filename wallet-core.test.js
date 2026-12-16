import test from "node:test";
import assert from "node:assert/strict";
import { decryptMnemonic, deriveWallet, encryptMnemonic } from "./wallet-core.js";

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

test("derives known Ethereum, Solana, and Bitcoin addresses from one BIP-39 phrase", async () => {
  const wallet = await deriveWallet(mnemonic);
  assert.equal(wallet.evm.address, "0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
  assert.equal(wallet.solana.address, "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk");
  assert.equal(wallet.bitcoin.mainnet.address, "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
  assert.equal(wallet.bitcoin.testnet.address, "tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl");
});

test("encrypts a valid phrase and rejects wrong passwords", async () => {
  const vault = await encryptMnemonic(mnemonic, "correct horse battery staple");
  assert.equal(await decryptMnemonic(vault, "correct horse battery staple"), mnemonic);
  await assert.rejects(() => decryptMnemonic(vault, "wrong password"), /Could not unlock wallet/);
});

test("refuses invalid recovery phrases and weak wallet passwords", async () => {
  await assert.rejects(() => encryptMnemonic("not a recovery phrase", "correct horse battery staple"), /valid BIP-39/);
  await assert.rejects(() => encryptMnemonic(mnemonic, "short"), /at least 12 characters/);
});
