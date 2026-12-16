import { parseEther, parseUnits, formatUnits, isAddress, getAddress, JsonRpcProvider, Wallet } from "ethers";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction
} from "@solana/web3.js";
import * as bitcoin from "@scure/btc-signer";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  clearWalletMaterial,
  decryptMnemonic,
  deriveWallet,
  encryptMnemonic
} from "./wallet-core.js";

(() => {
  const VAULT_KEY = "tentopper_wallet_v1";
  const NETWORK_KEY = "tentopper_wallet_network";
  const ETH_RPC = {
    mainnet: "https://ethereum-rpc.publicnode.com",
    testnet: "https://ethereum-sepolia-rpc.publicnode.com"
  };
  const SOL_RPC = {
    mainnet: "https://api.mainnet-beta.solana.com",
    testnet: "https://api.devnet.solana.com"
  };
  const BTC_API = {
    mainnet: "https://mempool.space/api",
    testnet: "https://mempool.space/testnet/api"
  };
  const LABELS = {
    ETH: { title: "Ethereum", unit: "ETH" },
    SOL: { title: "Solana", unit: "SOL" },
    BTC: { title: "Bitcoin", unit: "BTC" }
  };
  const SIMULATED_TESTNET_BALANCES = { ETH: 35, SOL: 632 };

  const tabbar = document.querySelector(".tabbar");
  const toolsPanel = document.getElementById("p-tools");
  if (!tabbar || !toolsPanel) return;

  const panel = document.createElement("section");
  panel.className = "panel";
  panel.id = "p-wallet";
  panel.setAttribute("aria-label", "Wallet");
  toolsPanel.parentNode.insertBefore(panel, toolsPanel);
  const tab = document.createElement("button");
  tab.dataset.p = "p-wallet";
  tab.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 6.5A2.5 2.5 0 0 1 6.5 4H20v15H6.5A2.5 2.5 0 0 1 4 16.5zM4 7h16M15 12h2"/></svg><span>Wallet</span>';
  tabbar.insertBefore(tab, tabbar.querySelector('[data-p="p-tools"]') || null);
  panel.innerHTML =
    '<div class="w-head"><p class="w-kicker">TENTOPPER · SELF-CUSTODY</p><h2>Wallet</h2>' +
    '<p class="w-copy">Your keys stay on this device. Choose a network before receiving or sending assets.</p></div>' +
    '<label class="w-network-label" for="wNetwork">Network</label>' +
    '<select id="wNetwork" class="w-network"><option value="testnet">Testnets · no real value</option><option value="mainnet">Mainnets · real assets</option></select>' +
    '<p id="wStatus" class="w-status" role="status" aria-live="polite"></p>' +
    '<div id="wContent"></div>';

  const content = panel.querySelector("#wContent");
  const statusEl = panel.querySelector("#wStatus");
  const networkSelect = panel.querySelector("#wNetwork");
  let vault = null;
  let wallet = null;
  let pendingPhrase = "";
  let connected = { ETH: "", SOL: "", BTC: "" };
  let sendPlan = null;
  let lockTimer = 0;
  let network = "testnet";

  function setStatus(message, kind) {
    statusEl.textContent = message || "";
    statusEl.className = "w-status" + (kind ? " " + kind : "");
  }

  function readVault() {
    try {
      const raw = localStorage.getItem(VAULT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed.version !== 1 || !parsed.crypto) throw new Error("Stored wallet data has an unsupported format.");
      return parsed.crypto;
    } catch (error) {
      throw new Error("Could not read the encrypted wallet from this device.", { cause: error });
    }
  }

  function writeVault(cryptoRecord) {
    try {
      localStorage.setItem(VAULT_KEY, JSON.stringify({ version: 1, crypto: cryptoRecord }));
    } catch (error) {
      throw new Error("Could not save the encrypted wallet. Check device storage and try again.", { cause: error });
    }
  }

  function getNetwork() {
    try {
      return localStorage.getItem(NETWORK_KEY) === "mainnet" ? "mainnet" : "testnet";
    } catch {
      return "testnet";
    }
  }

  function storeNetwork(value) {
    try {
      localStorage.setItem(NETWORK_KEY, value);
    } catch (error) {
      setStatus("The network changed for this session, but could not be saved on this device.", "warning");
    }
  }

  function escapeText(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function showPanel() {
    document.querySelectorAll(".panel").forEach((item) => item.classList.toggle("on", item === panel));
    tabbar.querySelectorAll("button").forEach((button) => {
      if (button === tab) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    window.scrollTo(0, 0);
    if (wallet) refreshBalances();
  }

  tab.addEventListener("click", showPanel);
  tabbar.querySelectorAll("button").forEach((button) => {
    if (button !== tab) button.addEventListener("click", () => panel.classList.remove("on"));
  });

  function renderWelcome() {
    content.innerHTML =
      '<div class="w-card"><div class="w-mark">01</div><h3>Create a wallet</h3>' +
      '<p>Generate a new 12-word recovery phrase. Your wallet derives Ethereum, Solana, and Bitcoin addresses from it.</p>' +
      '<button class="w-button primary" id="wCreate">Create new wallet</button></div>' +
      '<div class="w-card"><div class="w-mark">02</div><h3>Import a wallet</h3>' +
      '<p>Restore an existing BIP-39 recovery phrase. Your phrase is processed in this browser and never uploaded.</p>' +
      '<button class="w-button" id="wImport">Import recovery phrase</button></div>' +
      '<div class="w-card w-connect"><h3>Connect an existing wallet</h3>' +
      '<p>Connect compatible browser wallets for public addresses only. This does not import their keys.</p>' +
      '<div class="w-connect-actions"><button class="w-button" data-connect="ETH">Ethereum</button>' +
      '<button class="w-button" data-connect="SOL">Solana</button>' +
      '<button class="w-button" data-connect="BTC">Bitcoin</button></div>' +
      '<div id="wConnected"></div></div>' +
      '<div class="w-warning"><strong>Recovery phrase = wallet access.</strong> Never share it, enter it on another site, or save it in chat or screenshots. Anyone with it can control the assets.</div>';
    content.querySelector("#wCreate").addEventListener("click", startCreate);
    content.querySelector("#wImport").addEventListener("click", startImport);
    content.querySelectorAll("[data-connect]").forEach((button) => {
      button.addEventListener("click", () => connectExternal(button.dataset.connect));
    });
    renderConnected();
  }

  function renderConnected() {
    const node = content.querySelector("#wConnected");
    if (!node) return;
    node.textContent = "";
    Object.keys(connected).forEach((chain) => {
      if (!connected[chain]) return;
      const row = document.createElement("p");
      row.className = "w-connected-row";
      row.textContent = chain + " connected · " + shortAddress(connected[chain]);
      node.appendChild(row);
    });
  }

  async function connectExternal(chain) {
    try {
      let address;
      if (chain === "ETH") {
        const provider = window.ethereum;
        if (!provider || typeof provider.request !== "function") {
          throw new Error("No compatible Ethereum browser wallet was found. Open this page in a wallet-enabled browser.");
        }
        const accounts = await provider.request({ method: "eth_requestAccounts" });
        if (!Array.isArray(accounts) || !accounts[0] || !isAddress(accounts[0])) throw new Error("The wallet returned no valid Ethereum address.");
        address = getAddress(accounts[0]);
      } else if (chain === "SOL") {
        const provider = window.phantom?.solana || window.solana;
        if (!provider || typeof provider.connect !== "function") {
          throw new Error("No compatible Solana browser wallet was found. Open this page in a wallet-enabled browser.");
        }
        const result = await provider.connect();
        address = String(result.publicKey || provider.publicKey || "");
        new PublicKey(address);
      } else {
        const provider = window.unisat;
        if (!provider || typeof provider.requestAccounts !== "function") {
          throw new Error("No compatible Bitcoin browser wallet was found. Open this page in a wallet-enabled browser.");
        }
        const accounts = await provider.requestAccounts();
        if (!Array.isArray(accounts) || !accounts[0]) throw new Error("The wallet returned no Bitcoin address.");
        address = String(accounts[0]);
      }
      connected[chain] = address;
      setStatus(chain + " wallet connected for address display. Keys remain in that wallet.", "success");
      renderConnected();
      if (wallet) renderDashboard();
      else if (vault) renderUnlock();
      else renderWelcome();
    } catch (error) {
      setStatus(error.message || "Could not connect the wallet.", "error");
    }
  }

  function startCreate() {
    try {
      pendingPhrase = generateMnemonic(wordlist, 128);
      renderCreatePhrase();
    } catch (error) {
      setStatus("Secure random generation is unavailable in this browser. Use HTTPS and a supported browser.", "error");
    }
  }

  function renderCreatePhrase() {
    const words = pendingPhrase.split(" ");
    content.innerHTML =
      '<div class="w-card"><h3>Your recovery phrase</h3>' +
      '<p class="w-danger">Write these words down offline and keep them private. This phrase controls your wallet on all supported chains.</p>' +
      '<div class="w-words">' + words.map((word, index) =>
        '<span><small>' + (index + 1) + '</small>' + escapeText(word) + "</span>"
      ).join("") + '</div>' +
      '<button class="w-button" id="wCopyPhrase">Copy phrase</button>' +
      '<label class="w-check"><input id="wSavedPhrase" type="checkbox"> I saved the phrase somewhere private and offline.</label>' +
      '<label class="w-label">Wallet password<input id="wPassword" type="password" autocomplete="new-password" minlength="12" placeholder="At least 12 characters"></label>' +
      '<label class="w-label">Confirm password<input id="wPasswordConfirm" type="password" autocomplete="new-password" minlength="12"></label>' +
      '<button class="w-button primary" id="wSavePhrase" disabled>Encrypt and create wallet</button>' +
      '<button class="w-link" id="wCancelCreate">Cancel</button></div>';
    const checkbox = content.querySelector("#wSavedPhrase");
    const saveButton = content.querySelector("#wSavePhrase");
    checkbox.addEventListener("change", () => { saveButton.disabled = !checkbox.checked; });
    content.querySelector("#wCopyPhrase").addEventListener("click", () => copyText(pendingPhrase));
    content.querySelector("#wCancelCreate").addEventListener("click", () => {
      pendingPhrase = "";
      renderWelcome();
      setStatus("");
    });
    saveButton.addEventListener("click", saveCreatedWallet);
  }

  async function saveCreatedWallet() {
    const pass = content.querySelector("#wPassword").value;
    if (pass !== content.querySelector("#wPasswordConfirm").value) {
      setStatus("The passwords do not match.", "error");
      return;
    }
    try {
      setStatus("Encrypting wallet on this device…");
      vault = await encryptMnemonic(pendingPhrase, pass);
      writeVault(vault);
      const phrase = pendingPhrase;
      pendingPhrase = "";
      wallet = await deriveWallet(phrase);
      renderDashboard();
      setStatus("Wallet created. Your encrypted vault is saved on this device only.", "success");
      refreshBalances();
    } catch (error) {
      setStatus(error.message || "Could not create the wallet.", "error");
    }
  }

  function startImport() {
    content.innerHTML =
      '<div class="w-card"><h3>Import recovery phrase</h3>' +
      '<p class="w-danger">Only enter your phrase on this page if you trust this device. It is not sent to our servers.</p>' +
      '<label class="w-label">12- or 24-word BIP-39 phrase<textarea id="wImportPhrase" rows="4" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Enter your recovery words"></textarea></label>' +
      '<label class="w-label">New wallet password<input id="wPassword" type="password" autocomplete="new-password" minlength="12" placeholder="At least 12 characters"></label>' +
      '<label class="w-label">Confirm password<input id="wPasswordConfirm" type="password" autocomplete="new-password" minlength="12"></label>' +
      '<button class="w-button primary" id="wImportSubmit">Encrypt and import</button>' +
      '<button class="w-link" id="wCancelImport">Cancel</button></div>';
    content.querySelector("#wImportSubmit").addEventListener("click", importWallet);
    content.querySelector("#wCancelImport").addEventListener("click", () => { renderWelcome(); setStatus(""); });
  }

  async function importWallet() {
    const phrase = content.querySelector("#wImportPhrase").value;
    const pass = content.querySelector("#wPassword").value;
    if (pass !== content.querySelector("#wPasswordConfirm").value) {
      setStatus("The passwords do not match.", "error");
      return;
    }
    try {
      setStatus("Validating and encrypting wallet on this device…");
      const encrypted = await encryptMnemonic(phrase, pass);
      const derived = await deriveWallet(phrase);
      writeVault(encrypted);
      vault = encrypted;
      wallet = derived;
      renderDashboard();
      setStatus("Wallet imported. The encrypted vault is saved on this device only.", "success");
      refreshBalances();
    } catch (error) {
      setStatus(error.message || "Could not import the wallet.", "error");
    }
  }

  function renderUnlock() {
    content.innerHTML =
      '<div class="w-card"><h3>Unlock your wallet</h3>' +
      '<p>Your encrypted recovery data is stored only in this browser on this device.</p>' +
      '<label class="w-label">Wallet password<input id="wUnlockPassword" type="password" autocomplete="current-password"></label>' +
      '<button class="w-button primary" id="wUnlock">Unlock</button>' +
      '<button class="w-link" id="wForget">Remove encrypted wallet from this device</button></div>' +
      '<div class="w-card w-connect"><h3>Connect an existing wallet</h3>' +
      '<p>Connect compatible browser wallets for public addresses only.</p>' +
      '<div class="w-connect-actions"><button class="w-button" data-connect="ETH">Ethereum</button>' +
      '<button class="w-button" data-connect="SOL">Solana</button>' +
      '<button class="w-button" data-connect="BTC">Bitcoin</button></div><div id="wConnected"></div></div>';
    content.querySelector("#wUnlock").addEventListener("click", unlockWallet);
    content.querySelector("#wForget").addEventListener("click", forgetWallet);
    content.querySelectorAll("[data-connect]").forEach((button) => {
      button.addEventListener("click", () => connectExternal(button.dataset.connect));
    });
    renderConnected();
  }

  async function unlockWallet() {
    const button = content.querySelector("#wUnlock");
    button.disabled = true;
    try {
      const phrase = await decryptMnemonic(vault, content.querySelector("#wUnlockPassword").value);
      wallet = await deriveWallet(phrase);
      renderDashboard();
      setStatus("Wallet unlocked. Never share your recovery phrase.", "success");
      refreshBalances();
    } catch (error) {
      setStatus(error.message || "Could not unlock wallet.", "error");
      button.disabled = false;
    }
  }

  function forgetWallet() {
    const allowed = window.confirm("This removes only the encrypted wallet saved on this device. Make sure your recovery phrase is backed up; you will need it to restore access.");
    if (!allowed) return;
    try {
      localStorage.removeItem(VAULT_KEY);
      lockWallet(false);
      vault = null;
      renderWelcome();
      setStatus("Encrypted wallet removed from this device. Your recovery phrase is still required to restore it.", "warning");
    } catch (error) {
      setStatus("Could not remove the encrypted wallet from this device.", "error");
    }
  }

  function lockWallet(showStatus = true) {
    clearTimeout(lockTimer);
    lockTimer = 0;
    clearWalletMaterial(wallet);
    wallet = null;
    sendPlan = null;
    if (vault) renderUnlock();
    if (showStatus) setStatus("Wallet locked. Private keys were cleared from the app's active state.", "success");
  }

  function scheduleLock() {
    clearTimeout(lockTimer);
    if (!wallet) return;
    lockTimer = window.setTimeout(() => lockWallet(), 5 * 60 * 1000);
  }

  function shortAddress(address) {
    return address ? address.slice(0, 8) + "…" + address.slice(-6) : "";
  }

  function formatAmount(value, decimals, maxDecimals = 6) {
    const raw = formatUnits(value, decimals);
    const [whole, fraction = ""] = raw.split(".");
    const trimmed = fraction.slice(0, maxDecimals).replace(/0+$/, "");
    return trimmed ? whole + "." + trimmed : whole;
  }

  function renderDashboard() {
    content.innerHTML =
      '<div class="w-balance"><div><span class="w-kicker">WALLET STATUS</span><strong>Self-custody</strong></div>' +
      '<button class="w-link" id="wLock">Lock wallet</button></div>' +
      (network === "testnet" ?
        '<div class="w-demo-banner"><strong>DEMO DISPLAY ONLY</strong> ETH and SOL quantities are simulated; USDT estimates use live prices. Transfers still require real testnet funds.</div>' : "") +
      '<div id="wAssets" class="w-assets">' +
      Object.keys(LABELS).map((chain) =>
        '<article class="w-asset"><div class="w-asset-title"><span class="w-coin">' + chain + '</span>' +
        '<div><strong>' + LABELS[chain].title + '</strong><small>' + (network === "mainnet" ? "Mainnet" : "Testnet") + '</small></div></div>' +
        '<p class="w-amount" id="wBalance' + chain + '">Loading balance…</p>' +
        (network === "testnet" && SIMULATED_TESTNET_BALANCES[chain] !== undefined ?
          '<span class="w-demo-tag">SIMULATED</span>' : "") +
        '<p class="w-usdt" id="wUsdt' + chain + '">USDT estimate loading…</p>' +
        '<div class="w-address"><code id="wAddress' + chain + '"></code>' +
        '<button class="w-copy" data-copy-chain="' + chain + '">Copy receive address</button></div></article>'
      ).join("") + '</div>' +
      '<div class="w-card"><h3>Send native coin</h3>' +
      '<p class="w-danger">Verify the network and recipient carefully. Confirmed blockchain transfers usually cannot be reversed.</p>' +
      '<label class="w-label">Asset<select id="wSendChain"><option value="ETH">Ethereum (ETH)</option><option value="SOL">Solana (SOL)</option><option value="BTC">Bitcoin (BTC)</option></select></label>' +
      '<label class="w-label">Recipient address<input id="wRecipient" autocomplete="off" autocapitalize="off" spellcheck="false"></label>' +
      '<label class="w-label">Amount<input id="wAmount" inputmode="decimal" autocomplete="off" placeholder="0.00"></label>' +
      '<button class="w-button primary" id="wReview">Review transfer</button>' +
      '<div id="wReviewBox"></div></div>' +
      '<div class="w-card w-connect"><h3>Connect another wallet</h3>' +
      '<p>Connected accounts are shown for public address access only; the app never imports their private keys.</p>' +
      '<div class="w-connect-actions"><button class="w-button" data-connect="ETH">Ethereum</button>' +
      '<button class="w-button" data-connect="SOL">Solana</button>' +
      '<button class="w-button" data-connect="BTC">Bitcoin</button></div><div id="wConnected"></div></div>' +
      '<div class="w-warning">The encrypted vault is saved in this browser’s local storage. Clearing site data or losing your password can remove access. Keep your recovery phrase offline.</div>';
    content.querySelector("#wLock").addEventListener("click", () => lockWallet());
    content.querySelector("#wReview").addEventListener("click", reviewSend);
    content.querySelectorAll("[data-copy-chain]").forEach((button) => {
      button.addEventListener("click", () => copyText(currentAddress(button.dataset.copyChain)));
    });
    content.querySelectorAll("[data-connect]").forEach((button) => {
      button.addEventListener("click", () => connectExternal(button.dataset.connect));
    });
    renderConnected();
    updateDisplayedAddresses();
    scheduleLock();
  }

  function currentAddress(chain) {
    if (!wallet) return "";
    if (chain === "ETH") return wallet.evm.address;
    if (chain === "SOL") return wallet.solana.address;
    return wallet.bitcoin[network].address;
  }

  function updateDisplayedAddresses() {
    if (!wallet) return;
    Object.keys(LABELS).forEach((chain) => {
      const addressNode = content.querySelector("#wAddress" + chain);
      const balanceNode = content.querySelector("#wBalance" + chain);
      const usdtNode = content.querySelector("#wUsdt" + chain);
      const simulatedAmount = network === "testnet" ? SIMULATED_TESTNET_BALANCES[chain] : undefined;
      if (addressNode) addressNode.textContent = currentAddress(chain);
      if (balanceNode) balanceNode.textContent = simulatedAmount === undefined ? "Loading balance…" : simulatedAmount + " " + chain;
      if (usdtNode) usdtNode.textContent = "USDT estimate loading…";
    });
  }

  async function requestJson(url, options = {}) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error("Network request failed (HTTP " + response.status + ").");
      return options.responseText ? response.text() : response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  function solanaConnection() {
    return new Connection(SOL_RPC[network], { commitment: "confirmed", fetch: window.fetch.bind(window) });
  }

  async function getBalancesFor(addresses) {
    const simulated = network === "testnet";
    const [eth, sol, btc] = await Promise.allSettled([
      simulated ? Promise.resolve(null) : new JsonRpcProvider(ETH_RPC[network]).getBalance(addresses.ETH),
      simulated ? Promise.resolve(null) : solanaConnection().getBalance(new PublicKey(addresses.SOL), "confirmed"),
      requestJson(BTC_API[network] + "/address/" + encodeURIComponent(addresses.BTC))
    ]);
    const btcQuantity = btc.status === "fulfilled" ?
      (btc.value.chain_stats.funded_txo_sum - btc.value.chain_stats.spent_txo_sum) / 1e8 : null;
    return {
      ETH: eth.status === "fulfilled" && eth.value !== null ? formatAmount(eth.value, 18) + " ETH" : null,
      SOL: sol.status === "fulfilled" && sol.value !== null ? (sol.value / LAMPORTS_PER_SOL).toFixed(6).replace(/0+$/, "").replace(/\.$/, "") + " SOL" : null,
      BTC: btc.status === "fulfilled" ?
        formatAmount(BigInt(btc.value.chain_stats.funded_txo_sum - btc.value.chain_stats.spent_txo_sum), 8) + " BTC" : null,
      quantities: {
        ETH: eth.status === "fulfilled" && eth.value !== null ? Number(formatUnits(eth.value, 18)) : null,
        SOL: sol.status === "fulfilled" && sol.value !== null ? sol.value / LAMPORTS_PER_SOL : null,
        BTC: btcQuantity
      },
      errors: {
        ETH: eth.status === "rejected" ? errorMessage(eth.reason) : "",
        SOL: sol.status === "rejected" ? errorMessage(sol.reason) : "",
        BTC: btc.status === "rejected" ? errorMessage(btc.reason) : ""
      }
    };
  }

  async function getUsdtPrice(symbol) {
    const ticker = symbol + "USDT";
    const pair = symbol + "_USDT";
    const providers = [
      async () => (await requestJson("https://data-api.binance.vision/api/v3/ticker/price?symbol=" + ticker)).price,
      async () => (await requestJson("https://api.binance.com/api/v3/ticker/price?symbol=" + ticker)).price,
      async () => {
        const result = await requestJson("https://api.gateio.ws/api/v4/spot/tickers?currency_pair=" + pair);
        return Array.isArray(result) ? result[0]?.last : result?.last;
      }
    ];
    try {
      return await Promise.any(providers.map(async (getPrice) => {
        const price = Number(await getPrice());
        if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid " + ticker + " market price.");
        return price;
      }));
    } catch {
      throw new Error("Live " + ticker + " price is unavailable.");
    }
  }

  async function getUsdtPrices() {
    const results = await Promise.allSettled(Object.keys(LABELS).map((chain) => getUsdtPrice(chain)));
    return Object.fromEntries(Object.keys(LABELS).map((chain, index) => [
      chain,
      results[index].status === "fulfilled" ? results[index].value : null
    ]));
  }

  function formatUsdtValue(value) {
    return new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
  }

  async function refreshBalances() {
    if (!wallet) return;
    const currentNetwork = network;
    const addresses = {
      ETH: wallet.evm.address,
      SOL: wallet.solana.address,
      BTC: currentAddress("BTC")
    };
    try {
      const [result, prices] = await Promise.all([getBalancesFor(addresses), getUsdtPrices()]);
      if (!wallet || currentNetwork !== network) return;
      const isDemoBalance = currentNetwork === "testnet";
      Object.keys(LABELS).forEach((chain) => {
        const node = content.querySelector("#wBalance" + chain);
        const usdtNode = content.querySelector("#wUsdt" + chain);
        if (!node || !usdtNode) return;
        const simulatedAmount = isDemoBalance ? SIMULATED_TESTNET_BALANCES[chain] : undefined;
        const quantity = simulatedAmount === undefined ? result.quantities[chain] : simulatedAmount;
        node.textContent = simulatedAmount !== undefined ? simulatedAmount + " " + chain :
          result[chain] === null ? "Balance unavailable" : result[chain];
        if (result.errors[chain] && simulatedAmount === undefined) node.title = result.errors[chain];
        usdtNode.textContent = quantity === null || prices[chain] === null ?
          "USDT estimate unavailable" : "≈ " + formatUsdtValue(quantity * prices[chain]) + " USDT";
        if (prices[chain] === null) usdtNode.title = "Could not retrieve a live " + chain + "/USDT market price.";
      });
    } catch (error) {
      setStatus("Could not refresh wallet balances: " + errorMessage(error), "error");
    }
  }

  function errorMessage(error) {
    return error && error.message ? error.message : "Unexpected network or wallet error.";
  }

  async function copyText(value) {
    if (!value) {
      setStatus("No address is available to copy.", "error");
      return;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const input = document.createElement("textarea");
        input.value = value;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        const copied = document.execCommand("copy");
        input.remove();
        if (!copied) throw new Error("Clipboard access was denied.");
      }
      setStatus("Copied to clipboard. Check the address and network before sending.", "success");
    } catch (error) {
      setStatus("Could not copy to clipboard: " + errorMessage(error), "error");
    }
  }

  function networkChanged() {
    network = networkSelect.value;
    storeNetwork(network);
    sendPlan = null;
    if (wallet) {
      renderDashboard();
      setStatus(network === "mainnet" ?
        "Mainnet selected. These are real assets and transfers are irreversible." :
        "Testnet selected. Test coins have no real value.", network === "mainnet" ? "warning" : "success");
      refreshBalances();
    } else {
      setStatus(network === "mainnet" ?
        "Mainnet selected. Use caution: transfers involve real assets." :
        "Testnet selected. Test coins have no real value.", network === "mainnet" ? "warning" : "");
    }
  }

  async function reviewSend() {
    if (!wallet) {
      setStatus("Unlock the self-custody wallet before preparing a transfer.", "error");
      return;
    }
    const chain = content.querySelector("#wSendChain").value;
    const recipient = content.querySelector("#wRecipient").value.trim();
    const amount = content.querySelector("#wAmount").value.trim();
    const button = content.querySelector("#wReview");
    const selectedNetwork = network;
    button.disabled = true;
    sendPlan = null;
    try {
      if (!amount || !/^\d+(\.\d+)?$/.test(amount)) throw new Error("Enter a positive amount using digits and a decimal point.");
      setStatus("Checking address, balance, and estimated network fee…");
      const plan = chain === "ETH" ? await prepareEth(recipient, amount) :
        chain === "SOL" ? await prepareSol(recipient, amount) : await prepareBtc(recipient, amount);
      if (selectedNetwork !== network) throw new Error("Network changed while checking the transfer. Review it again.");
      sendPlan = plan;
      renderReview(plan);
      setStatus("Review every detail before confirming.", network === "mainnet" ? "warning" : "");
      scheduleLock();
    } catch (error) {
      setStatus(errorMessage(error), "error");
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }

  async function prepareEth(recipient, amount) {
    if (!isAddress(recipient)) throw new Error("Enter a valid Ethereum address.");
    const to = getAddress(recipient);
    const value = parseEther(amount);
    if (value <= 0n) throw new Error("Amount must be greater than zero.");
    const provider = new JsonRpcProvider(ETH_RPC[network]);
    const from = wallet.evm.address;
    const balance = await provider.getBalance(from);
    const gasLimit = await provider.estimateGas({ from, to, value });
    const feeData = await provider.getFeeData();
    const feePerGas = feeData.maxFeePerGas || feeData.gasPrice;
    if (!feePerGas) throw new Error("Could not estimate the Ethereum network fee.");
    const fee = gasLimit * feePerGas;
    if (balance < value + fee) throw new Error("Insufficient ETH for the amount and estimated network fee.");
    return { chain: "ETH", to, value, fee, from, amountText: formatUnits(value, 18), network };
  }

  async function prepareSol(recipient, amount) {
    let to;
    try { to = new PublicKey(recipient).toBase58(); } catch { throw new Error("Enter a valid Solana address."); }
    const lamports = parseUnits(amount, 9);
    if (lamports <= 0n || lamports > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Enter a valid SOL amount.");
    const connection = solanaConnection();
    const from = wallet.solana.keypair.publicKey;
    const balance = await connection.getBalance(from, "confirmed");
    const latest = await connection.getLatestBlockhash("confirmed");
    const transaction = new Transaction({
      feePayer: from,
      recentBlockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight
    }).add(SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(to), lamports: Number(lamports) }));
    const fee = await connection.getFeeForMessage(transaction.compileMessage(), "confirmed");
    if (fee.value === null) throw new Error("Could not estimate the Solana network fee.");
    if (BigInt(balance) < lamports + BigInt(fee.value)) throw new Error("Insufficient SOL for the amount and network fee.");
    return { chain: "SOL", to, value: lamports, fee: BigInt(fee.value), from: from.toBase58(), amountText: formatUnits(lamports, 9), network };
  }

  async function prepareBtc(recipient, amount) {
    const value = parseUnits(amount, 8);
    if (value <= 0n) throw new Error("Enter a valid BTC amount.");
    const bitcoinNetwork = network === "mainnet" ? bitcoin.NETWORK : bitcoin.TEST_NETWORK;
    const address = currentAddress("BTC");
    const outputCheck = new bitcoin.Transaction();
    outputCheck.addOutputAddress(recipient, value, bitcoinNetwork);
    const [utxos, fees] = await Promise.all([
      requestJson(BTC_API[network] + "/address/" + encodeURIComponent(address) + "/utxo"),
      requestJson(BTC_API[network] + "/v1/fees/recommended")
    ]);
    const feeRate = Math.ceil(Number(fees.halfHourFee || fees.hourFee || fees.economyFee || 1));
    if (!Number.isFinite(feeRate) || feeRate < 1 || feeRate > 1000) throw new Error("The Bitcoin fee estimate is unavailable or unusually high.");
    const spendPlan = selectBitcoinUtxos(utxos, value, feeRate);
    return {
      chain: "BTC",
      to: recipient,
      value,
      fee: spendPlan.fee,
      from: address,
      amountText: formatUnits(value, 8),
      network,
      feeRate,
      utxos: spendPlan.utxos,
      totalInput: spendPlan.totalInput,
      change: spendPlan.change
    };
  }

  function selectBitcoinUtxos(utxos, target, feeRate) {
    if (!Array.isArray(utxos)) throw new Error("Bitcoin returned invalid UTXO data.");
    const available = utxos.filter((item) => item.status && item.status.confirmed && Number.isSafeInteger(item.value) && item.value > 0)
      .sort((a, b) => b.value - a.value);
    const selected = [];
    let total = 0n;
    for (const utxo of available) {
      selected.push(utxo);
      total += BigInt(utxo.value);
      const feeWithChange = BigInt(Math.ceil((10 + selected.length * 68 + 2 * 31) * feeRate));
      if (total < target + feeWithChange) continue;
      const change = total - target - feeWithChange;
      if (change >= 546n) return { utxos: selected, totalInput: total, fee: feeWithChange, change };
      const feeWithoutChange = BigInt(Math.ceil((10 + selected.length * 68 + 31) * feeRate));
      if (total >= target + feeWithoutChange) {
        return { utxos: selected, totalInput: total, fee: total - target, change: 0n };
      }
    }
    throw new Error("Not enough confirmed BTC to cover this amount and the estimated network fee.");
  }

  function renderReview(plan) {
    const networkLabel = plan.network === "mainnet" ? "MAINNET · REAL ASSETS" : "TESTNET · NO REAL VALUE";
    const feeText = plan.chain === "ETH" ? formatAmount(plan.fee, 18) + " ETH" :
      plan.chain === "SOL" ? formatAmount(plan.fee, 9) + " SOL" :
        formatAmount(plan.fee, 8) + " BTC";
    const box = content.querySelector("#wReviewBox");
    box.innerHTML =
      '<div class="w-review"><strong>Confirm transfer details</strong>' +
      '<div><span>Network</span><b>' + networkLabel + '</b></div>' +
      '<div><span>Asset</span><b>' + LABELS[plan.chain].unit + '</b></div>' +
      '<div><span>Amount</span><b>' + escapeText(plan.amountText) + ' ' + plan.chain + '</b></div>' +
      '<div><span>Recipient</span><code>' + escapeText(plan.to) + '</code></div>' +
      '<div><span>Estimated network fee</span><b>' + escapeText(feeText) + '</b></div>' +
      (plan.chain === "BTC" ? '<div><span>Fee rate</span><b>' + plan.feeRate + ' sat/vB</b></div>' : "") +
      (plan.network === "mainnet" ? '<p class="w-danger">This is a real mainnet transaction. Verify the destination character by character.</p>' : "") +
      '<button class="w-button primary" id="wConfirmSend">Confirm and send</button>' +
      '<button class="w-link" id="wCancelSend">Cancel</button></div>';
    box.querySelector("#wConfirmSend").addEventListener("click", confirmSend);
    box.querySelector("#wCancelSend").addEventListener("click", () => {
      sendPlan = null;
      box.textContent = "";
      setStatus("Transfer cancelled.");
    });
  }

  async function confirmSend() {
    if (!wallet || !sendPlan) {
      setStatus("The transfer is no longer ready. Review it again.", "error");
      return;
    }
    const button = content.querySelector("#wConfirmSend");
    button.disabled = true;
    button.textContent = "Sending…";
    const plan = sendPlan;
    try {
      if (plan.network !== network) throw new Error("Network changed. Review the transfer again.");
      setStatus("Sending transaction. Do not close the app…");
      let result;
      if (plan.chain === "ETH") result = await sendEth(plan);
      else if (plan.chain === "SOL") result = await sendSol(plan);
      else result = await sendBtc(plan);
      sendPlan = null;
      content.querySelector("#wReviewBox").innerHTML =
        '<div class="w-review w-success"><strong>Transaction submitted</strong><p>' + escapeText(result.message) + '</p>' +
        '<code>' + escapeText(result.signature) + '</code></div>';
      setStatus("Transaction submitted. Verify confirmation on the relevant block explorer.", "success");
      refreshBalances();
      scheduleLock();
    } catch (error) {
      button.disabled = false;
      button.textContent = "Confirm and send";
      setStatus("Transaction was not confirmed as sent: " + errorMessage(error), "error");
    }
  }

  async function sendEth(plan) {
    const provider = new JsonRpcProvider(ETH_RPC[network]);
    const signer = new Wallet("0x" + Array.from(wallet.evm.privateKey, (byte) => byte.toString(16).padStart(2, "0")).join(""), provider);
    const transaction = await signer.sendTransaction({ to: plan.to, value: plan.value });
    const receipt = await transaction.wait(1);
    if (!receipt || receipt.status !== 1) throw new Error("Ethereum transaction did not confirm successfully.");
    return { signature: transaction.hash, message: "Ethereum transaction confirmed in block " + receipt.blockNumber + "." };
  }

  async function sendSol(plan) {
    const connection = solanaConnection();
    const keypair = wallet.solana.keypair;
    const latest = await connection.getLatestBlockhash("confirmed");
    const transaction = new Transaction({
      feePayer: keypair.publicKey,
      recentBlockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight
    }).add(SystemProgram.transfer({
      fromPubkey: keypair.publicKey,
      toPubkey: new PublicKey(plan.to),
      lamports: Number(plan.value)
    }));
    const actualFee = await connection.getFeeForMessage(transaction.compileMessage(), "confirmed");
    if (actualFee.value === null) throw new Error("Could not re-check the Solana fee.");
    const balance = await connection.getBalance(keypair.publicKey, "confirmed");
    if (BigInt(balance) < plan.value + BigInt(actualFee.value)) throw new Error("Solana balance changed; there is no longer enough to send this amount and fee.");
    transaction.sign(keypair);
    const signature = await connection.sendRawTransaction(transaction.serialize(), { preflightCommitment: "confirmed" });
    const confirmation = await connection.confirmTransaction({
      signature,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight
    }, "confirmed");
    if (confirmation.value.err) throw new Error("Solana returned a failed transaction.");
    return { signature, message: "Solana transaction confirmed." };
  }

  async function sendBtc(plan) {
    const base = BTC_API[network];
    const confirmedUtxos = await requestJson(base + "/address/" + encodeURIComponent(plan.from) + "/utxo");
    const unspent = new Set(confirmedUtxos.filter((item) => item.status?.confirmed).map((item) => item.txid + ":" + item.vout));
    if (plan.utxos.some((item) => !unspent.has(item.txid + ":" + item.vout))) {
      throw new Error("A Bitcoin input changed after review. Please review the updated balance and fee again.");
    }
    const bitcoinNetwork = network === "mainnet" ? bitcoin.NETWORK : bitcoin.TEST_NETWORK;
    const account = wallet.bitcoin[network];
    const transaction = new bitcoin.Transaction();
    plan.utxos.forEach((item) => transaction.addInput({
      txid: item.txid,
      index: item.vout,
      witnessUtxo: { script: account.script, amount: BigInt(item.value) }
    }));
    transaction.addOutputAddress(plan.to, plan.value, bitcoinNetwork);
    if (plan.change >= 546n) transaction.addOutputAddress(plan.from, plan.change, bitcoinNetwork);
    transaction.sign(account.privateKey);
    transaction.finalize();
    const txid = await requestJson(base + "/tx", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: transaction.hex,
      responseText: true
    });
    return { signature: txid, message: "Bitcoin transaction broadcast to the selected network." };
  }

  tabbar.addEventListener("click", (event) => {
    if (event.target.closest(".tabbar button") !== tab) panel.classList.remove("on");
  });
  document.addEventListener("pointerdown", () => scheduleLock(), { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && wallet && !pendingPhrase) lockWallet();
  });

  network = getNetwork();
  networkSelect.value = network;
  networkSelect.addEventListener("change", networkChanged);
  try {
    vault = readVault();
    if (vault) renderUnlock();
    else renderWelcome();
  } catch (error) {
    renderWelcome();
    setStatus(error.message, "error");
  }
})();
