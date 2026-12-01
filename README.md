# 🌿 Peppara Vanasree Eco Shop — Inventory & Sales Management System

A Vanilla JavaScript web application for **Peppara Eco Tourism EDC (Vanasree Eco Shop)**. It manages sales, inventory, purchases, returns, cash-book remittances, and A4 print/PDF reports. The app uses Firebase Realtime Database and can be installed as a Progressive Web App (PWA).

---

## ✨ Features

### 📱 Installable PWA

- Installable on supported Android, iOS, and desktop browsers.
- Uses relative paths (`./`) for compatibility with GitHub Pages repository subpaths.
- The Service Worker caches the local app shell so it can open after the app has been visited online.
- The Service Worker does **not** cache Firebase Realtime Database or Firebase API requests.

### 🔌 Offline Queue

- Sales, sales edits/deletions, purchases, returns, and remittance changes can be queued while offline.
- Pending operations are stored in IndexedDB (`vanasree_pending_db_v1`), with a `localStorage` fallback.
- Queued operations are retried when the Firebase connection returns.
- Sales and cash-book screens can display applicable pending changes.

**Offline limitations:** This is not a complete offline replica of Firebase. Initial authentication and Firebase-backed reads depend on connectivity. Direct inventory item add/edit/delete and bulk import require an internet connection. Creating a new price-variant item also requires a connection. The app does not provide a guaranteed offline login after a full reload.

### 📦 Inventory & Stock

- Search and manage inventory items.
- Add, edit, and delete items directly in Firebase.
- Add purchases and record stock returns through a searchable modal.
- Queue purchases and returns while offline.
- Create a separate price-variant item when a purchase uses a different MRP, preserving the existing item and its stock.
- For supported queued operations, displayed stock is calculated from Firebase-loaded base stock plus remaining pending stock changes.

### 🧾 Sales

- Record daily sales.
- View, edit, and delete bills.
- Search for items while entering a sale.
- Merge same-day, same-item sales when the relevant pending or server data is available.
- Recalculate the daily sales total after synced sale changes.
- Queue supported sale operations while offline.

### 📒 Cash Book

- Load a selected month and year.
- Calculate daily income, remittances, and opening/closing balances.
- Show pending income and remittance changes.
- Carry the previous month’s closing balance forward as the next month’s opening balance.
- Save the current month’s closing balance when connected and when there are no pending operations.

### 🖨️ Print & PDF Reports

- Monthly Sales PDF.
- Stock Details report for a selected date.
- Cash Book PDF.
- Print layouts target A4 portrait or landscape, depending on the report.
- Stock history is reconstructed from recorded sales, purchases, and returns. Historical stock may not be exact for dates before an unrecorded manual stock adjustment, because manual stock edits are not stored as dated stock transactions.

### 🔐 Authentication & Audit Logging

- The login screen does not display default credential hints.
- Password changes require at least 8 characters, including uppercase, lowercase, numeric, and special characters, and reject several common/default patterns.
- The password policy applies when changing a password; existing accounts are not automatically forced to change their passwords.
- Login and password changes require a secure context, such as HTTPS.
- Audit events include the acting username, action, timestamps, and sanitized details. Events cover login/logout, password changes, sales changes, inventory changes, purchases, returns, bulk imports, and remittance updates.
- Audit events are written to Firebase under `AuditLogs` when possible. Events created offline are held in `localStorage` and retried when connected.

**Security limitations:** Authentication and audit logging are currently client-side. The app compares SHA-256 password digests stored under `AppAuth`; SHA-256 is not a password-storage algorithm, and this is not equivalent to Firebase Authentication. The Remember feature stores a credential hash in browser `localStorage`. Audit events are client-generated and should be treated as best-effort records, not tamper-proof evidence.

The current bootstrap defaults remain in client-side code for compatibility. Removing the login-screen hint does not make those defaults secret or force users to change them. Change them immediately and do not rely on the custom login screen as database access control. For production use, migrate to Firebase Authentication, enforce access with Realtime Database Security Rules, and use trusted server-side logging (for example, Cloud Functions) for authoritative audit records.

---

## 🗂️ Project Structure

```text
├── index.html       # Login and application UI
├── style.css        # Responsive styling and print rules
├── data.js          # Predefined inventory data for bulk import
├── app.js           # Firebase setup, login, offline queue, sync, PWA registration, audit helper
├── inventory.js     # Inventory management, purchases, returns, price variants
├── sales.js         # Billing, sale merging, editing, and deletion
├── cashbook.js      # Monthly cash book, remittances, and balance calculations
├── pdf.js           # Sales, stock-details, and cash-book print/PDF reports
├── manifest.json    # PWA name, theme, start URL, and icons
├── sw.js             # App-shell caching and Service Worker updates
└── logo.png          # App icon