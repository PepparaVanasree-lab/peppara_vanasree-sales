// app.js
// =========================
// Firebase Init & Globals
// =========================
const firebaseConfig = {
  apiKey: "AIzaSyB9RbRc2ALocSdB7Q335k91VFQNPLVdQ18",
  authDomain: "vanasree-sales.firebaseapp.com",
  databaseURL: "https://vanasree-sales-default-rtdb.firebaseio.com",
  projectId: "vanasree-sales",
  storageBucket: "vanasree-sales.firebasestorage.app",
  messagingSenderId: "616459948644",
  appId: "1:616459948644:web:6830ae2230a3c0b77b4571"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.database();

// Shared globals used by other files
let itemsData = {};
const js = (v) => JSON.stringify(v);

let isConnected = null;
let queueDb = null;
let pendingCount = 0;
let syncRunning = false;

// Ensure sync does not run before queue initialization finishes
let _queueReadyResolve;
const queueReady = new Promise((resolve) => {
  _queueReadyResolve = resolve;
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// =========================
// Toast & Button Flash
// =========================
let toastTimer = null;

function showToast(msg, type = "info", ms = 2000) {
  const toast = document.getElementById("toast");
  if (!toast) return;

  toast.className = "";
  toast.classList.add(type);
  toast.textContent = msg;
  toast.style.display = "block";

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.style.display = "none";
  }, ms);
}

function flashButton(
  btn,
  { state = "success", text = "✔ Done!", ms = 1500 } = {}
) {
  if (!btn) return;

  const originalText = btn.dataset.originalText || btn.innerHTML;
  btn.dataset.originalText = originalText;

  btn.disabled = true;
  btn.classList.remove("btn-saving", "btn-success", "btn-error");
  btn.classList.add(
    state === "saving"
      ? "btn-saving"
      : state === "error"
        ? "btn-error"
        : "btn-success"
  );
  btn.innerHTML = text;

  setTimeout(() => {
    btn.disabled = false;
    btn.classList.remove("btn-saving", "btn-success", "btn-error");
    btn.innerHTML = originalText;
  }, ms);
}

// =========================
// Net Badge & Connection Monitor
// =========================
function updateNetBadge() {
  const el = document.getElementById("netStatus");
  if (!el) return;

  const suffix = pendingCount > 0 ? ` (${pendingCount} pending)` : "";

  if (isConnected === null) {
    el.className = "pill connecting";
    el.textContent = "Connecting..." + suffix;
  } else if (isConnected) {
    el.className = "pill online";
    el.textContent = "Online" + suffix;
  } else {
    el.className = "pill offline";
    el.textContent = "Offline (Sync Pending)" + suffix;
  }
}

function initConnectionMonitor() {
  db.ref(".info/connected").on("value", (snap) => {
    isConnected = snap.val() === true;
    updateNetBadge();

    if (isConnected) {
      syncPendingOps();
      flushAuditQueue();
    }
  });

  window.addEventListener("offline", () => {
    showToast("Offline mode: saved changes will sync later", "info", 2500);
  });

  window.addEventListener("online", () => {
    showToast("Internet connected: syncing...", "success", 2000);
    syncPendingOps();
    flushAuditQueue();
  });

  setInterval(() => {
    if (isConnected) {
      syncPendingOps();
      flushAuditQueue();
    }
  }, 15000);
}

// =========================
// Offline Queue (IndexedDB + localStorage fallback)
// =========================
const QUEUE_DB_NAME = "vanasree_pending_db_v1";
const QUEUE_STORE = "ops";
const QUEUE_LS_KEY = "vanasree_pending_ops_v1";

function safeJsonParse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function openQueueDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB not supported"));
      return;
    }

    const req = indexedDB.open(QUEUE_DB_NAME, 1);

    req.onupgradeneeded = () => {
      const idb = req.result;

      if (!idb.objectStoreNames.contains(QUEUE_STORE)) {
        const store = idb.createObjectStore(QUEUE_STORE, {
          keyPath: "opId"
        });
        store.createIndex("createdAt", "createdAt", { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function queueInit() {
  try {
    queueDb = await openQueueDb();
  } catch {
    queueDb = null;
  }

  _queueReadyResolve?.();
  await refreshPendingCount();
}

function lsReadAllMap() {
  return safeJsonParse(localStorage.getItem(QUEUE_LS_KEY) || "{}", {});
}

function lsWriteAllMap(map) {
  localStorage.setItem(QUEUE_LS_KEY, JSON.stringify(map));
}

async function queuePut(op) {
  op.createdAt = op.createdAt || Date.now();

  if (!queueDb) {
    const map = lsReadAllMap();
    map[op.opId] = op;
    lsWriteAllMap(map);
    await refreshPendingCount();
    return;
  }

  await new Promise((resolve, reject) => {
    const tx = queueDb.transaction(QUEUE_STORE, "readwrite");
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.objectStore(QUEUE_STORE).put(op);
  });

  await refreshPendingCount();
}

async function queueGetAll() {
  if (!queueDb) {
    const arr = Object.values(lsReadAllMap());
    arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return arr;
  }

  const arr = await new Promise((resolve, reject) => {
    const tx = queueDb.transaction(QUEUE_STORE, "readonly");
    const req = tx.objectStore(QUEUE_STORE).getAll();

    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });

  arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return arr;
}

async function queueGet(opId) {
  if (!queueDb) {
    return lsReadAllMap()[opId] || null;
  }

  return await new Promise((resolve, reject) => {
    const tx = queueDb.transaction(QUEUE_STORE, "readonly");
    const req = tx.objectStore(QUEUE_STORE).get(opId);

    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function queueDelete(opId) {
  if (!queueDb) {
    const map = lsReadAllMap();
    delete map[opId];
    lsWriteAllMap(map);
    await refreshPendingCount();
    return;
  }

  await new Promise((resolve, reject) => {
    const tx = queueDb.transaction(QUEUE_STORE, "readwrite");
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.objectStore(QUEUE_STORE).delete(opId);
  });

  await refreshPendingCount();
}

async function queueCount() {
  if (!queueDb) {
    return Object.keys(lsReadAllMap()).length;
  }

  return await new Promise((resolve, reject) => {
    const tx = queueDb.transaction(QUEUE_STORE, "readonly");
    const req = tx.objectStore(QUEUE_STORE).count();

    req.onsuccess = () => resolve(req.result || 0);
    req.onerror = () => reject(req.error);
  });
}

// =========================
// Sales Dropdown Refresh Lock
// Prevents background updates while typing/selecting
// =========================
let salesDropdownRefreshDeferred = false;
let salesDropdownFreezeUntil = 0;
let salesDropdownRefreshTimer = null;

function markSalesDropdownInteracting(ms = 1500) {
  salesDropdownFreezeUntil = Math.max(
    salesDropdownFreezeUntil,
    Date.now() + ms
  );

  if (salesDropdownRefreshTimer) {
    clearTimeout(salesDropdownRefreshTimer);
    salesDropdownRefreshTimer = null;
  }
}

function isSalesDropdownInteracting() {
  const activeEl = document.activeElement;

  if (
    activeEl &&
    (activeEl.id === "salesItemSelect" ||
      activeEl.id === "salesItemSearch")
  ) {
    return true;
  }

  return Date.now() < salesDropdownFreezeUntil;
}

function requestSalesDropdownRefresh() {
  if (typeof renderSalesDropdown !== "function") return;

  if (isSalesDropdownInteracting()) {
    salesDropdownRefreshDeferred = true;
    return;
  }

  salesDropdownRefreshDeferred = false;

  if (salesDropdownRefreshTimer) {
    clearTimeout(salesDropdownRefreshTimer);
    salesDropdownRefreshTimer = null;
  }

  renderSalesDropdown();
}

function flushDeferredSalesDropdownRefresh() {
  if (!salesDropdownRefreshDeferred) return;
  if (typeof renderSalesDropdown !== "function") return;

  const activeEl = document.activeElement;
  if (
    activeEl &&
    (activeEl.id === "salesItemSelect" ||
      activeEl.id === "salesItemSearch")
  ) {
    return;
  }

  const remainingLockTime = salesDropdownFreezeUntil - Date.now();

  if (remainingLockTime > 0) {
    if (salesDropdownRefreshTimer) {
      clearTimeout(salesDropdownRefreshTimer);
    }

    salesDropdownRefreshTimer = setTimeout(() => {
      salesDropdownRefreshTimer = null;
      flushDeferredSalesDropdownRefresh();
    }, remainingLockTime + 1);

    return;
  }

  salesDropdownRefreshDeferred = false;

  if (salesDropdownRefreshTimer) {
    clearTimeout(salesDropdownRefreshTimer);
    salesDropdownRefreshTimer = null;
  }

  renderSalesDropdown();
}

async function refreshPendingCount() {
  pendingCount = await queueCount();
  updateNetBadge();

  // Recompute live stock from baseStock + remaining pending queue.
  if (itemsData && Object.keys(itemsData).length > 0) {
    try {
      const summary = await getPendingSummary();

      for (const name in itemsData) {
        const item = itemsData[name];
        const delta = summary.stockDeltaByItemId[item.id] || 0;
        item.stock = Math.max(0, (item.baseStock || 0) + delta);
      }

      // Keep the dropdown current, unless the user is interacting with it.
      requestSalesDropdownRefresh();

      if (typeof updateSalesStockDetails === "function") {
        updateSalesStockDetails();
      }
    } catch (e) {
      console.error("Stock refresh error:", e);
    }
  }
}

async function getPendingSummary() {
  const ops = await queueGetAll();

  const stockDeltaByItemId = {};
  const pendingSalesByDate = {};
  const pendingDeleteSaleIds = new Set();
  const pendingIncomeByDateKey = {};
  const pendingRemitByDateKey = {};

  for (const op of ops) {
    if (op.type === "sale") {
      stockDeltaByItemId[op.itemId] =
        (stockDeltaByItemId[op.itemId] || 0) - (op.qty || 0);

      const date = op.saleData && op.saleData.date;
      if (date) {
        pendingSalesByDate[date] = pendingSalesByDate[date] || [];
        pendingSalesByDate[date].push(op);
      }

      pendingIncomeByDateKey[op.dateKey] =
        (pendingIncomeByDateKey[op.dateKey] || 0) + (op.amount || 0);
    } else if (op.type === "deleteSale") {
      stockDeltaByItemId[op.itemId] =
        (stockDeltaByItemId[op.itemId] || 0) + (op.qty || 0);

      pendingDeleteSaleIds.add(op.saleId);
      pendingIncomeByDateKey[op.dateKey] =
        (pendingIncomeByDateKey[op.dateKey] || 0) - (op.amount || 0);
    } else if (op.type === "editSale") {
      stockDeltaByItemId[op.itemId] =
        (stockDeltaByItemId[op.itemId] || 0) - (op.qtyDiff || 0);

      pendingIncomeByDateKey[op.dateKey] =
        (pendingIncomeByDateKey[op.dateKey] || 0) + (op.amtDiff || 0);
    } else if (op.type === "return") {
      stockDeltaByItemId[op.itemId] =
        (stockDeltaByItemId[op.itemId] || 0) - (op.qty || 0);
    } else if (op.type === "purchase") {
      stockDeltaByItemId[op.itemId] =
        (stockDeltaByItemId[op.itemId] || 0) + (op.qty || 0);
    } else if (op.type === "remit") {
      pendingRemitByDateKey[op.dateKey] = op.data;
    }
  }

  return {
    ops,
    stockDeltaByItemId,
    pendingSalesByDate,
    pendingDeleteSaleIds,
    pendingIncomeByDateKey,
    pendingRemitByDateKey
  };
}

// =========================
// Sync Operations (Atomic & Zero-Drift)
// =========================
async function syncPendingOps() {
  await queueReady;

  if (!isConnected || syncRunning) return;

  syncRunning = true;

  try {
    const summary = await getPendingSummary();

    for (const op of summary.ops) {
      if (!isConnected) break;

      try {
        if (op.type === "sale") {
          await syncSaleOp(op);
        } else if (op.type === "deleteSale") {
          await syncDeleteSaleOp(op);
        } else if (op.type === "editSale") {
          await syncEditSaleOp(op);
        } else if (op.type === "remit") {
          await syncRemitOp(op);
        } else if (op.type === "return") {
          await syncReturnOp(op);
        } else if (op.type === "purchase") {
          await syncPurchaseOp(op);
        }
      } catch (e) {
        console.error("Sync failed for op:", op, e);
        break;
      }
    }
  } finally {
    syncRunning = false;
    await refreshPendingCount();
    updateNetBadge();
  }
}

// Recalculate exact DailySales total for a date.
async function recalculateDailyTotal(formattedDate, dateKey) {
  if (!formattedDate || !dateKey) return;

  const snap = await db
    .ref("Sales")
    .orderByChild("date")
    .equalTo(formattedDate)
    .once("value");

  let sum = 0;
  snap.forEach((child) => {
    const value = child.val();
    if (value && value.amount) {
      sum += Number(value.amount) || 0;
    }
  });

  await db.ref("DailySales/" + dateKey).set(Number(sum.toFixed(2)));
}

async function syncSaleOp(op) {
  const exists = await db.ref("Sales/" + op.saleId).once("value");

  if (exists.exists()) {
    await queueDelete(op.opId);
    return;
  }

  const formattedDate =
    op.formattedDate || (op.saleData && op.saleData.date);

  // Find same-date, same-item sale on the server to merge into.
  const daySnap = await db
    .ref("Sales")
    .orderByChild("date")
    .equalTo(formattedDate)
    .once("value");

  let existingServerSale = null;
  let existingServerSaleId = null;

  daySnap.forEach((child) => {
    const sale = child.val();
    const saleId = (sale && sale.id) || child.key;

    if (
      sale &&
      saleId !== op.saleId &&
      (sale.itemName || "").trim() === (op.itemName || "").trim()
    ) {
      if (!existingServerSale) {
        existingServerSale = sale;
        existingServerSaleId = saleId;
      }
    }
  });

  // Do not merge into a sale with a pending edit or delete operation.
  if (existingServerSaleId) {
    const pendingEdit = await queueGet("editSale:" + existingServerSaleId);
    const pendingDelete = await queueGet("delSale:" + existingServerSaleId);

    if (pendingEdit || pendingDelete) {
      existingServerSale = null;
      existingServerSaleId = null;
    }
  }

  const updates = {};

  if (existingServerSale && existingServerSaleId) {
    const mergedQty =
      (Number(existingServerSale.quantity) || 0) + (Number(op.qty) || 0);
    const mergedAmount = Number(
      (
        (Number(existingServerSale.amount) || 0) +
        (Number(op.amount) || 0)
      ).toFixed(2)
    );

    updates["Sales/" + existingServerSaleId + "/id"] =
      existingServerSaleId;
    updates["Sales/" + existingServerSaleId + "/quantity"] = mergedQty;
    updates["Sales/" + existingServerSaleId + "/amount"] = mergedAmount;
  } else {
    updates["Sales/" + op.saleId] = op.saleData;
  }

  updates["Items/" + op.itemId + "/stock"] =
    firebase.database.ServerValue.increment(-op.qty);

  // Delete from the local queue before Firebase writes. Restore if the write fails.
  await queueDelete(op.opId);

  try {
    await db.ref().update(updates);
    await recalculateDailyTotal(formattedDate, op.dateKey);
  } catch (err) {
    await queuePut(op);
    throw err;
  }
}

async function syncDeleteSaleOp(op) {
  const snap = await db.ref("Sales/" + op.saleId).once("value");

  if (!snap.exists()) {
    await queueDelete(op.opId);
    return;
  }

  const actualServerSale = snap.val();
  const itemId = actualServerSale.itemId || op.itemId;
  const actualQtyToRestore =
    Number(actualServerSale.quantity) || op.qty || 0;
  const formattedDate = op.formattedDate || actualServerSale.date;

  const updates = {};
  updates["Sales/" + op.saleId] = null;
  updates["Items/" + itemId + "/stock"] =
    firebase.database.ServerValue.increment(+actualQtyToRestore);

  await queueDelete(op.opId);

  try {
    await db.ref().update(updates);
    await recalculateDailyTotal(formattedDate, op.dateKey);
  } catch (err) {
    await queuePut(op);
    throw err;
  }
}

async function syncEditSaleOp(op) {
  const snap = await db.ref("Sales/" + op.saleId).once("value");

  if (!snap.exists()) {
    await queueDelete(op.opId);
    return;
  }

  const actualServerSale = snap.val();
  const itemId = actualServerSale.itemId || op.itemId;
  const actualOldQty = Number(actualServerSale.quantity) || 0;
  const actualQtyDiff = op.newQty - actualOldQty;
  const formattedDate = op.formattedDate || actualServerSale.date;

  const updates = {};
  updates["Sales/" + op.saleId + "/quantity"] = op.newQty;
  updates["Sales/" + op.saleId + "/amount"] = op.newAmt;
  updates["Items/" + itemId + "/stock"] =
    firebase.database.ServerValue.increment(-actualQtyDiff);

  await queueDelete(op.opId);

  try {
    await db.ref().update(updates);
    await recalculateDailyTotal(formattedDate, op.dateKey);
  } catch (err) {
    await queuePut(op);
    throw err;
  }
}

async function syncRemitOp(op) {
  await queueDelete(op.opId);

  try {
    await db.ref("Remittances/" + op.dateKey).set(op.data);
  } catch (err) {
    await queuePut(op);
    throw err;
  }
}

async function syncReturnOp(op) {
  const exists = await db
    .ref("Returns/" + op.monthKey + "/" + op.returnId)
    .once("value");

  if (exists.exists()) {
    await queueDelete(op.opId);
    return;
  }

  const updates = {};
  updates["Returns/" + op.monthKey + "/" + op.returnId] = op.data;
  updates["Items/" + op.itemId + "/stock"] =
    firebase.database.ServerValue.increment(-op.qty);

  await queueDelete(op.opId);

  try {
    await db.ref().update(updates);
  } catch (err) {
    await queuePut(op);
    throw err;
  }
}

async function syncPurchaseOp(op) {
  const exists = await db
    .ref("Purchases/" + op.monthKey + "/" + op.purchaseId)
    .once("value");

  if (exists.exists()) {
    await queueDelete(op.opId);
    return;
  }

  const updates = {};
  updates["Purchases/" + op.monthKey + "/" + op.purchaseId] = op.data;
  updates["Items/" + op.itemId + "/stock"] =
    firebase.database.ServerValue.increment(+op.qty);

  await queueDelete(op.opId);

  try {
    await db.ref().update(updates);
  } catch (err) {
    await queuePut(op);
    throw err;
  }
}

// =========================
// Authentication & Security
// =========================
const AUTH_PATH = "AppAuth";
const AUDIT_PATH = "AuditLogs";
const AUDIT_QUEUE_LS_KEY = "vanasree_pending_audit_logs_v1";

let authConfig = null;
let currentUser = null;
let auditFlushRunning = false;

const MASKED_PASS = "********";

const DEFAULT_USERS_PLAINTEXT = {
  salesman: "admin123",
  secretary: "sec123"
};

function isSecureAuthContext() {
  const localHosts = ["localhost", "127.0.0.1", "::1", "[::1]"];
  const hostname = String(location.hostname || "").toLowerCase();

  const securePage =
    window.isSecureContext === true ||
    location.protocol === "https:" ||
    localHosts.includes(hostname);

  let secureDatabase = false;

  try {
    secureDatabase =
      new URL(firebaseConfig.databaseURL).protocol === "https:";
  } catch {
    secureDatabase = false;
  }

  return securePage && secureDatabase;
}

function requireSecureAuthContext() {
  if (isSecureAuthContext()) {
    return true;
  }

  showToast(
    "Login and password changes require a secure HTTPS connection.",
    "error",
    3500
  );
  return false;
}

function getStrongPasswordPolicyError(password, username = "") {
  if (typeof password !== "string" || password.length === 0) {
    return "Password cannot be empty.";
  }

  if (password !== password.trim()) {
    return "Password cannot start or end with spaces.";
  }

  if (password.length < 6) {
    return "Password must be at least 6 characters long.";
  }

  if (!/[A-Z]/.test(password)) {
    return "Password must include at least one uppercase letter.";
  }

  if (!/[a-z]/.test(password)) {
    return "Password must include at least one lowercase letter.";
  }

  if (!/[0-9]/.test(password)) {
    return "Password must include at least one number.";
  }

  if (!/[^A-Za-z0-9\s]/.test(password)) {
    return "Password must include at least one special character.";
  }

  const normalizedPassword = password.toLowerCase();

  const weakPasswordFragments = [
    ...Object.values(DEFAULT_USERS_PLAINTEXT).map((value) =>
      String(value).toLowerCase()
    ),
    "password",
    "qwerty",
    "letmein",
    "welcome",
    "admin123",
    "sec123",
    "secretary123",
    "123456",
    "111111"
  ];

  if (
    weakPasswordFragments.some((fragment) =>
      normalizedPassword.includes(fragment)
    )
  ) {
    return "Choose a password that is not common or based on a default password.";
  }

  const normalizedUsername = String(username || "").trim().toLowerCase();

  if (
    normalizedUsername.length >= 4 &&
    normalizedPassword.includes(normalizedUsername)
  ) {
    return "Password must not contain the username.";
  }

  return "";
}

async function sha256(text) {
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error("Secure Web Crypto is not available.");
  }

  const data = new TextEncoder().encode(text);
  const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));

  return hashArray
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// =========================
// Audit Logging
// =========================
const AUDIT_SENSITIVE_FIELD_RE =
  /password|pass|hash|token|secret|credential|authorization|api.?key/i;

function sanitizeAuditAction(action) {
  const safeAction = String(action || "unknown")
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 80);

  return safeAction || "unknown";
}

function sanitizeAuditValue(value, depth = 0) {
  if (value === null) {
    return null;
  }

  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    if (typeof value === "number" && !Number.isFinite(value)) {
      return null;
    }

    return typeof value === "string" ? value.slice(0, 1000) : value;
  }

  if (depth >= 5) {
    return "[truncated]";
  }

  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((entry) => sanitizeAuditValue(entry, depth + 1));
  }

  if (typeof value === "object") {
    const result = {};

    for (const key of Object.keys(value).slice(0, 50)) {
      if (AUDIT_SENSITIVE_FIELD_RE.test(key)) {
        continue;
      }

      const safeKey = String(key)
        .replace(/[.#$[\]/]/g, "_")
        .slice(0, 100);

      if (!safeKey) {
        continue;
      }

      const safeValue = sanitizeAuditValue(value[key], depth + 1);

      if (safeValue !== undefined) {
        result[safeKey] = safeValue;
      }
    }

    return result;
  }

  return undefined;
}

function sanitizeAuditDetails(details) {
  const safeDetails = sanitizeAuditValue(
    details && typeof details === "object" ? details : {}
  );

  if (
    safeDetails &&
    typeof safeDetails === "object" &&
    !Array.isArray(safeDetails)
  ) {
    return safeDetails;
  }

  return {};
}

function createAuditId() {
  try {
    const key = db.ref(AUDIT_PATH).push().key;

    if (key) {
      return key;
    }
  } catch {
    // Use a local fallback ID if Firebase cannot provide one.
  }

  return `audit_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function readAuditQueue() {
  try {
    const parsed = safeJsonParse(
      localStorage.getItem(AUDIT_QUEUE_LS_KEY) || "[]",
      []
    );

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter(
        (event) =>
          event &&
          typeof event === "object" &&
          typeof event.id === "string"
      )
      .map((event) => ({
        id: event.id.slice(0, 120),
        user: String(event.user || "anonymous").slice(0, 100),
        action: sanitizeAuditAction(event.action),
        clientTimestamp: Number.isFinite(Number(event.clientTimestamp))
          ? Number(event.clientTimestamp)
          : Date.now(),
        details: sanitizeAuditDetails(event.details)
      }));
  } catch {
    return [];
  }
}

function writeAuditQueue(queue) {
  try {
    localStorage.setItem(AUDIT_QUEUE_LS_KEY, JSON.stringify(queue));
    return true;
  } catch {
    return false;
  }
}

function enqueueAuditEvent(event) {
  try {
    const queue = readAuditQueue();

    if (!queue.some((queuedEvent) => queuedEvent.id === event.id)) {
      queue.push(event);
    }

    if (!writeAuditQueue(queue)) {
      console.warn("Audit event could not be stored locally.");
      return false;
    }

    return true;
  } catch {
    console.warn("Audit event could not be stored locally.");
    return false;
  }
}

async function writeAuditRecord(event) {
  const safeId = String(event.id || "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 120);

  if (!safeId) {
    throw new Error("Invalid audit record ID.");
  }

  const record = {
    user: String(event.user || "anonymous").slice(0, 100),
    action: sanitizeAuditAction(event.action),
    timestamp: firebase.database.ServerValue.TIMESTAMP,
    clientTimestamp: Number.isFinite(Number(event.clientTimestamp))
      ? Number(event.clientTimestamp)
      : Date.now(),
    details: sanitizeAuditDetails(event.details)
  };

  await db.ref(`${AUDIT_PATH}/${safeId}`).set(record);
}

async function logAuditEvent(action, details = {}) {
  const event = {
    id: createAuditId(),
    user: currentUser ? String(currentUser).slice(0, 100) : "anonymous",
    action: sanitizeAuditAction(action),
    clientTimestamp: Date.now(),
    details: sanitizeAuditDetails(details)
  };

  if (isConnected && isSecureAuthContext()) {
    try {
      await writeAuditRecord(event);
      return true;
    } catch {
      // Keep the audit event locally and retry when Firebase reconnects.
    }
  }

  return enqueueAuditEvent(event);
}

async function flushAuditQueue() {
  if (auditFlushRunning || !isConnected || !isSecureAuthContext()) {
    return;
  }

  auditFlushRunning = true;

  try {
    const queue = readAuditQueue();

    for (const event of queue) {
      if (!isConnected) {
        break;
      }

      try {
        await writeAuditRecord(event);

        const latestQueue = readAuditQueue();
        const remainingEvents = latestQueue.filter(
          (queuedEvent) => queuedEvent.id !== event.id
        );

        writeAuditQueue(remainingEvents);
      } catch {
        // Stop this pass; the event remains queued for a later retry.
        break;
      }
    }
  } finally {
    auditFlushRunning = false;
  }
}

function clearSavedHashOnEdit() {
  const passInput = document.getElementById("password");
  if (!passInput) return;

  if (passInput.dataset.savedHash && passInput.value !== MASKED_PASS) {
    delete passInput.dataset.savedHash;
    delete passInput.dataset.savedUser;
  }
}

async function buildDefaultUsersHashMap() {
  const users = {};

  for (const [username, password] of Object.entries(
    DEFAULT_USERS_PLAINTEXT
  )) {
    users[username] = await sha256(password);
  }

  return users;
}

function migrateRememberedAdminUser(users, migratedAdminHash = null) {
  try {
    if (localStorage.getItem("rememberedUser") !== "admin") {
      return;
    }

    const rememberedHash = localStorage.getItem("rememberedHash");
    const salesmanHash = users?.salesman;

    const rememberedHashMatchesSalesman =
      typeof rememberedHash === "string" &&
      rememberedHash.length > 0 &&
      rememberedHash === salesmanHash;

    const migratedHashMatchesSalesman =
      migratedAdminHash !== null &&
      migratedAdminHash !== undefined &&
      migratedAdminHash === salesmanHash;

    const canMigrateRememberedUser =
      typeof salesmanHash === "string" &&
      salesmanHash.length > 0 &&
      (rememberedHashMatchesSalesman ||
        (migratedHashMatchesSalesman &&
          (!rememberedHash || rememberedHash === migratedAdminHash)));

    if (canMigrateRememberedUser) {
      localStorage.setItem("rememberedUser", "salesman");

      const usernameField = document.getElementById("username");
      if (
        usernameField &&
        usernameField.value.trim().toLowerCase() === "admin"
      ) {
        usernameField.value = "salesman";
      }

      const passEl = document.getElementById("password");
      if (passEl && passEl.dataset.savedUser === "admin") {
        if (rememberedHashMatchesSalesman) {
          passEl.dataset.savedUser = "salesman";
        } else {
          delete passEl.dataset.savedHash;
          delete passEl.dataset.savedUser;

          if (passEl.value === MASKED_PASS) {
            passEl.value = "";
          }
        }
      }

      return;
    }

    // The remembered admin credential does not match the retained salesman
    // account, so clear only those obsolete remembered credentials.
    localStorage.removeItem("rememberedUser");
    localStorage.removeItem("rememberedHash");

    const usernameField = document.getElementById("username");
    if (
      usernameField &&
      usernameField.value.trim().toLowerCase() === "admin"
    ) {
      usernameField.value = "";
    }

    const passEl = document.getElementById("password");
    if (passEl && passEl.dataset.savedUser === "admin") {
      passEl.value = "";
      delete passEl.dataset.savedHash;
      delete passEl.dataset.savedUser;
    }

    const rememberMe = document.getElementById("rememberMe");
    if (rememberMe) {
      rememberMe.checked = false;
    }
  } catch {
    // Remembered-login migration is best-effort and must not block login.
  }
}

async function ensureAuthLoaded() {
  if (!isSecureAuthContext()) {
    throw new Error("A secure context is required for authentication.");
  }

  if (authConfig) return authConfig;

  const snap = await db.ref(AUTH_PATH).once("value");

  if (!snap.exists()) {
    const newConfig = {
      users: await buildDefaultUsersHashMap()
    };

    await db.ref(AUTH_PATH).set(newConfig);
    authConfig = newConfig;
    migrateRememberedAdminUser(authConfig.users);
    return authConfig;
  }

  const cfg = snap.val() || {};

  // Current multi-user structure.
  if (cfg.users && typeof cfg.users === "object") {
    const users = { ...cfg.users };
    const defaults = await buildDefaultUsersHashMap();
    const userUpdates = {};
    let migratedAdminHash = null;

    const hasLegacyAdmin = Object.prototype.hasOwnProperty.call(
      users,
      "admin"
    );
    const hasSalesman = Object.prototype.hasOwnProperty.call(
      users,
      "salesman"
    );

    if (hasLegacyAdmin) {
      const legacyAdminHash = users.admin;

      // Move the old admin hash only if there is no salesman entry.
      if (!hasSalesman && legacyAdminHash) {
        users.salesman = legacyAdminHash;
        userUpdates.salesman = legacyAdminHash;
        migratedAdminHash = legacyAdminHash;
      }

      // Remove the retired user ID. A pre-existing salesman hash is retained.
      delete users.admin;
      userUpdates.admin = null;
    }

    // Add missing default accounts without overwriting an existing salesman.
    if (!Object.prototype.hasOwnProperty.call(users, "salesman")) {
      users.salesman = defaults.salesman;
      userUpdates.salesman = defaults.salesman;
    }

    if (!users.secretary) {
      users.secretary = defaults.secretary;
      userUpdates.secretary = defaults.secretary;
    }

    if (Object.keys(userUpdates).length > 0) {
      await db.ref(AUTH_PATH + "/users").update(userUpdates);
    }

    authConfig = { users };
    migrateRememberedAdminUser(authConfig.users, migratedAdminHash);
    return authConfig;
  }

  // Migrate the legacy single-user structure, retaining its password hash.
  if (cfg.username && cfg.passwordHash) {
    const legacyUser = String(cfg.username).trim();
    const legacyHash = String(cfg.passwordHash);
    const defaults = await buildDefaultUsersHashMap();
    const users = {};
    let migratedAdminHash = null;

    if (legacyUser) {
      const migratedUsername =
        legacyUser === "admin" ? "salesman" : legacyUser;

      users[migratedUsername] = legacyHash;

      if (legacyUser === "admin") {
        migratedAdminHash = legacyHash;
      }
    }

    if (!users.secretary) {
      users.secretary = defaults.secretary;
    }

    if (!Object.prototype.hasOwnProperty.call(users, "salesman")) {
      users.salesman = defaults.salesman;
    }

    authConfig = { users };
    await db.ref(AUTH_PATH).set(authConfig);
    migrateRememberedAdminUser(authConfig.users, migratedAdminHash);
    return authConfig;
  }

  // Migrate a legacy direct-user layout such as AppAuth/admin.
  // The existing salesman entry, if present, is kept as the winning record.
  const directUserKeys = ["admin", "salesman", "secretary"];
  const hasDirectLegacyUser = directUserKeys.some(
    (username) => typeof cfg[username] === "string"
  );

  if (hasDirectLegacyUser) {
    const defaults = await buildDefaultUsersHashMap();
    const users = {};
    let migratedAdminHash = null;

    if (Object.prototype.hasOwnProperty.call(cfg, "salesman")) {
      users.salesman = cfg.salesman;
    } else if (typeof cfg.admin === "string" && cfg.admin) {
      users.salesman = cfg.admin;
      migratedAdminHash = cfg.admin;
    }

    if (Object.prototype.hasOwnProperty.call(cfg, "secretary")) {
      users.secretary = cfg.secretary;
    }

    if (!Object.prototype.hasOwnProperty.call(users, "salesman")) {
      users.salesman = defaults.salesman;
    }

    if (!users.secretary) {
      users.secretary = defaults.secretary;
    }

    const rootUpdates = { users };

    for (const username of directUserKeys) {
      if (typeof cfg[username] === "string") {
        rootUpdates[username] = null;
      }
    }

    await db.ref(AUTH_PATH).update(rootUpdates);
    authConfig = { users };
    migrateRememberedAdminUser(authConfig.users, migratedAdminHash);
    return authConfig;
  }

  // Replace an unrecognized structure with the default multi-user structure.
  authConfig = {
    users: await buildDefaultUsersHashMap()
  };
  await db.ref(AUTH_PATH).set(authConfig);
  migrateRememberedAdminUser(authConfig.users);
  return authConfig;
}

async function changePasswordPrompt() {
  try {
    if (!requireSecureAuthContext()) {
      return;
    }

    if (!currentUser) {
      showToast("Please login first", "error");
      return;
    }

    const cfg = await ensureAuthLoaded();
    const userHash = cfg.users?.[currentUser];

    if (!userHash) {
      showToast("Current user not found in AppAuth", "error");
      return;
    }

    const oldPass = prompt("Enter your current password:");
    if (oldPass === null) return;

    if ((await sha256(oldPass.trim())) !== userHash) {
      showToast("Current password is incorrect.", "error");
      return;
    }

    const newPass1 = prompt(
      "Enter a new password (6+ characters, uppercase, lowercase, number and special character):"
    );
    if (newPass1 === null) return;

    const policyError = getStrongPasswordPolicyError(
      newPass1,
      currentUser
    );

    if (policyError) {
      showToast(policyError, "error", 3500);
      return;
    }

    const newPass2 = prompt("Confirm your new password:");
    if (newPass2 === null) return;

    if (newPass1 !== newPass2) {
      showToast("Passwords do not match.", "error");
      return;
    }

    const newHash = await sha256(newPass1);

    await db.ref(`${AUTH_PATH}/users/${currentUser}`).set(newHash);
    authConfig.users[currentUser] = newHash;

    // Preserve the existing Remember behavior for the active remembered user.
    if (localStorage.getItem("rememberedUser") === currentUser) {
      localStorage.setItem("rememberedHash", newHash);
      localStorage.removeItem("rememberedPass");

      const passEl = document.getElementById("password");
      if (passEl) {
        passEl.dataset.savedHash = newHash;
        passEl.dataset.savedUser = currentUser;
        passEl.value = MASKED_PASS;
      }
    }

    void logAuditEvent("password_change");
    showToast("Password updated successfully!", "success");
  } catch {
    console.error("Password change failed.");
    showToast("Password change failed!", "error");
  }
}

async function handleLogin() {
  try {
    const userEl = document.getElementById("username");
    const passEl = document.getElementById("password");
    const loginError = document.getElementById("loginError");

    if (loginError) {
      loginError.style.display = "none";
    }

    if (!requireSecureAuthContext()) {
      return;
    }

    const username = (userEl?.value || "").trim();
    const password = (passEl?.value || "").trim();
    const remember = !!document.getElementById("rememberMe")?.checked;

    const cfg = await ensureAuthLoaded();
    const storedHash = cfg.users?.[username];

    if (!storedHash) {
      if (loginError) loginError.style.display = "block";
      return;
    }

    const canUseSavedHash =
      password === MASKED_PASS &&
      passEl &&
      passEl.dataset.savedHash &&
      passEl.dataset.savedUser === username;

    const enteredHash = canUseSavedHash
      ? passEl.dataset.savedHash
      : await sha256(password);

    if (enteredHash !== storedHash) {
      if (loginError) loginError.style.display = "block";
      return;
    }

    currentUser = username;
    localStorage.removeItem("rememberedPass");

    if (remember) {
      localStorage.setItem("rememberedUser", username);
      localStorage.setItem("rememberedHash", enteredHash);

      if (passEl) {
        passEl.dataset.savedHash = enteredHash;
        passEl.dataset.savedUser = username;
        passEl.value = MASKED_PASS;
      }
    } else {
      localStorage.removeItem("rememberedUser");
      localStorage.removeItem("rememberedHash");

      if (passEl) {
        delete passEl.dataset.savedHash;
        delete passEl.dataset.savedUser;
      }
    }

    const loginSection = document.getElementById("loginSection");
    const appSection = document.getElementById("appSection");

    if (loginSection) loginSection.style.display = "none";
    if (appSection) appSection.style.display = "block";

    void logAuditEvent("login");
    switchTab("salesTab");
    showToast("Login successful", "success");
  } catch {
    console.error("Authentication check failed.");
    showToast("Login error", "error");
  }
}

function handleLogout() {
  if (currentUser) {
    void logAuditEvent("logout");
  }

  currentUser = null;

  const appSection = document.getElementById("appSection");
  const loginSection = document.getElementById("loginSection");

  if (appSection) appSection.style.display = "none";
  if (loginSection) loginSection.style.display = "block";

  // Keep remembered credentials if Remember me was enabled.
  const passEl = document.getElementById("password");
  if (passEl && !localStorage.getItem("rememberedUser")) {
    passEl.value = "";
    delete passEl.dataset.savedHash;
    delete passEl.dataset.savedUser;
  }
}

// =========================
// Date Helpers & Navigation
// =========================
function getLocalDateInputValue(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function setCurrentPeriodFields(monthId, yearId, date = new Date()) {
  const monthField = document.getElementById(monthId);
  const yearField = document.getElementById(yearId);

  if (monthField) {
    monthField.value = String(date.getMonth() + 1).padStart(2, "0");
  }

  if (yearField) {
    yearField.value = String(date.getFullYear());
  }
}

function switchTab(tabId) {
  if (tabId !== "salesTab" && tabId !== "adminTab") return;

  const tabButtons = document.querySelectorAll(".tabs .tab");
  const sections = document.querySelectorAll(".section");

  tabButtons.forEach((tab) => tab.classList.remove("active"));
  sections.forEach((section) => section.classList.remove("active"));

  if (tabId === "salesTab") {
    tabButtons[0]?.classList.add("active");
    document.getElementById("salesTab")?.classList.add("active");
    showSalesSubPage("salesMainMenu");
    return;
  }

  tabButtons[1]?.classList.add("active");
  document.getElementById("adminTab")?.classList.add("active");

  // Set the current period before loading the Cash Book.
  setCurrentPeriodFields("adminMonth", "adminYear");

  if (typeof loadAdminData === "function") {
    loadAdminData();
  }
}

function showSalesSubPage(pageId) {
  const mainMenu = document.getElementById("salesMainMenu");
  const targetPage = document.getElementById(pageId);

  if (!mainMenu || !targetPage) return;

  mainMenu.style.display = "none";

  document.querySelectorAll(".sales-subpage").forEach((page) => {
    page.style.display = "none";
  });

  targetPage.style.display = "block";

  if (pageId === "salesMainMenu") {
    mainMenu.style.display = "block";
  } else if (pageId === "editSalesPage") {
    if (typeof loadSalesList === "function") {
      loadSalesList();
    }
  } else if (pageId === "genPdfPage") {
    // Set the PDF month and year each time this section is opened.
    setCurrentPeriodFields("pdfMonth", "pdfYear");

    // Default the stock report date if the user has not selected one.
    const stockReportDate = document.getElementById("stockReportDate");
    if (stockReportDate && !stockReportDate.value) {
      stockReportDate.value = getLocalDateInputValue();
    }
  }
}

// =========================
// PWA Service Worker
// =========================
async function registerPwaServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return;
  }

  try {
    // Relative URL and scope work when GitHub Pages uses a repository subpath.
    const registration = await navigator.serviceWorker.register("./sw.js", {
      scope: "./",
      updateViaCache: "none"
    });

    console.info("PWA Service Worker registered:", registration.scope);

    // Check for a newer sw.js when the app is opened online.
    if (navigator.onLine) {
      registration.update().catch(() => {
        console.warn("Service Worker update check failed.");
      });
    }
  } catch {
    console.warn("Service Worker registration failed.");
  }
}

// =========================
// App Startup
// =========================
window.addEventListener("load", async () => {
  // Register the Service Worker without blocking app startup.
  registerPwaServiceWorker();

  // Migrate legacy rememberedPass (plain text) to rememberedHash.
  const legacyPlainPass = localStorage.getItem("rememberedPass");

  if (legacyPlainPass) {
    const migratedHash = await sha256(legacyPlainPass);
    localStorage.setItem("rememberedHash", migratedHash);
    localStorage.removeItem("rememberedPass");
  }

  const savedUser = localStorage.getItem("rememberedUser");
  const savedHash = localStorage.getItem("rememberedHash");

  if (savedUser && savedHash) {
    const usernameField = document.getElementById("username");
    const passEl = document.getElementById("password");
    const rememberMe = document.getElementById("rememberMe");

    if (usernameField) usernameField.value = savedUser;

    if (passEl) {
      passEl.value = MASKED_PASS;
      passEl.dataset.savedHash = savedHash;
      passEl.dataset.savedUser = savedUser;
    }

    if (rememberMe) rememberMe.checked = true;
  }

  const today = getLocalDateInputValue();

  const saleDate = document.getElementById("saleDate");
  const filterSaleDate = document.getElementById("filterSaleDate");
  const stockReportDate = document.getElementById("stockReportDate");

  if (saleDate) saleDate.value = today;
  if (filterSaleDate) filterSaleDate.value = today;
  if (stockReportDate && !stockReportDate.value) {
    stockReportDate.value = today;
  }

  // Initialize displayed periods; navigation updates them again when opened.
  setCurrentPeriodFields("pdfMonth", "pdfYear");
  setCurrentPeriodFields("adminMonth", "adminYear");

  // Hook interactions so deferred dropdown refreshes run after the user finishes.
  const searchEl = document.getElementById("salesItemSearch");
  const selectEl = document.getElementById("salesItemSelect");

  [searchEl, selectEl].forEach((el) => {
    if (!el) return;

    el.addEventListener("focus", () => {
      markSalesDropdownInteracting(2500);
    });

    el.addEventListener("pointerdown", () => {
      markSalesDropdownInteracting(2500);
    });

    el.addEventListener("keydown", () => {
      markSalesDropdownInteracting(2500);
    });

    el.addEventListener("input", () => {
      markSalesDropdownInteracting(2500);
    });

    el.addEventListener("blur", () => {
      setTimeout(flushDeferredSalesDropdownRefresh, 0);
    });

    el.addEventListener("change", () => {
      setTimeout(flushDeferredSalesDropdownRefresh, 0);
    });
  });

  // Extra safety: flush deferred refreshes after the user taps elsewhere.
  document.addEventListener(
    "pointerdown",
    () => {
      setTimeout(flushDeferredSalesDropdownRefresh, 0);
    },
    true
  );

  initConnectionMonitor();
  queueInit().catch(() => {
    console.error("Queue initialization error.");
  });

  if (isSecureAuthContext()) {
    ensureAuthLoaded().catch(() => {
      console.error("Authentication initialization failed.");
    });
  }

  if (typeof loadItemsFromFirebase === "function") {
    loadItemsFromFirebase();
  }
});