import { HDKey } from "@scure/bip32";
import { mnemonicToSeedWebcrypto, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import * as bitcoin from "@scure/btc-signer";
import { Keypair } from "@solana/web3.js";
import { derivePath } from "ed25519-hd-key";
import { computeAddress, hexlify } from "ethers";

const PBKDF2_ITERATIONS = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function normalizeMnemonic(phrase) {
  return String(phrase).normalize("NFKD").trim().toLowerCase().split(/\s+/).join(" ");
}

function toBase64(bytes) {
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function passwordKey(password, salt, usages) {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    usages
  );
}

export async function encryptMnemonic(phrase, password) {
  const mnemonic = normalizeMnemonic(phrase);
  if (!validateMnemonic(mnemonic, wordlist)) throw new Error("Enter a valid BIP-39 recovery phrase.");
  if (typeof password !== "string" || password.length < 12) {
    throw new Error("Use a wallet password with at least 12 characters.");
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await passwordKey(password, salt, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(mnemonic));
  return {
    version: 1,
    kdf: "PBKDF2-SHA-256",
    iterations: PBKDF2_ITERATIONS,
    cipher: "AES-256-GCM",
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext))
  };
}

export async function decryptMnemonic(record, password) {
  if (!record || record.version !== 1 || record.kdf !== "PBKDF2-SHA-256" ||
      record.cipher !== "AES-256-GCM" || record.iterations !== PBKDF2_ITERATIONS) {
    throw new Error("Wallet vault format is not supported.");
  }
  try {
    const key = await passwordKey(password, fromBase64(record.salt), ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(record.iv) },
      key,
      fromBase64(record.ciphertext)
    );
    const phrase = normalizeMnemonic(decoder.decode(plaintext));
    if (!validateMnemonic(phrase, wordlist)) throw new Error("invalid phrase");
    return phrase;
  } catch {
    throw new Error("Could not unlock wallet. Check your password or restore from your recovery phrase.");
  }
}

export async function deriveWallet(phrase) {
  const mnemonic = normalizeMnemonic(phrase);
  if (!validateMnemonic(mnemonic, wordlist)) throw new Error("Invalid BIP-39 recovery phrase.");

  const seed = await mnemonicToSeedWebcrypto(mnemonic);
  const root = HDKey.fromMasterSeed(seed);
  let evmNode;
  let btcMainNode;
  let btcTestNode;
  let solanaSeed;

  try {
    evmNode = root.derive("m/44'/60'/0'/0/0");
    btcMainNode = root.derive("m/84'/0'/0'/0/0");
    btcTestNode = root.derive("m/84'/1'/0'/0/0");
    const evmPrivateKey = new Uint8Array(evmNode.privateKey);
    const btcMainPrivateKey = new Uint8Array(btcMainNode.privateKey);
    const btcTestPrivateKey = new Uint8Array(btcTestNode.privateKey);
    solanaSeed = derivePath("m/44'/501'/0'/0'", bytesToHex(seed)).key;
    const solanaKeypair = Keypair.fromSeed(solanaSeed);
    const btcMain = bitcoin.p2wpkh(btcMainNode.publicKey, bitcoin.NETWORK);
    const btcTest = bitcoin.p2wpkh(btcTestNode.publicKey, bitcoin.TEST_NETWORK);

    return {
      evm: {
        address: computeAddress(hexlify(evmPrivateKey)),
        privateKey: evmPrivateKey
      },
      solana: {
        address: solanaKeypair.publicKey.toBase58(),
        keypair: solanaKeypair
      },
      bitcoin: {
        mainnet: { address: btcMain.address, script: new Uint8Array(btcMain.script), privateKey: btcMainPrivateKey },
        testnet: { address: btcTest.address, script: new Uint8Array(btcTest.script), privateKey: btcTestPrivateKey }
      }
    };
  } catch (error) {
    throw new Error("Could not derive wallet addresses.", { cause: error });
  } finally {
    seed.fill(0);
    root.wipePrivateData();
    evmNode?.wipePrivateData();
    btcMainNode?.wipePrivateData();
    btcTestNode?.wipePrivateData();
    solanaSeed?.fill(0);
  }
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function clearWalletMaterial(wallet) {
  if (!wallet) return;
  wallet.evm?.privateKey?.fill(0);
  wallet.solana?.keypair?.secretKey?.fill(0);
  wallet.bitcoin?.mainnet?.privateKey?.fill(0);
  wallet.bitcoin?.testnet?.privateKey?.fill(0);
}
