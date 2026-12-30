# 🏷️ Smart Price Tracker & Agent

A feature-rich full-stack web application and automated background agent designed for real-time e-commerce product price tracking, price drop alerts via Gmail, Google Sheets data export, and Google Drive cloud backups.

---

## ✨ Key Features

- 🕵️ **Parallel E-Commerce Price Checker**: Automated multi-process worker pool (4 parallel tasks) that periodically checks prices across Allegro, Amazon, Ceneo, Media Expert, RTV EURO AGD, X-Kom, Morele, Empire/Castorama, Zalando, eBay, and generic web stores.
- 🤖 **Optimal 4-Tier Hybrid Extraction Pipeline**:
  - **Tier 1 (Instant Structured Data)**: Sub-50ms high-confidence JSON-LD Schema.org, OpenGraph, and vendor DOM extraction (Amazon with cross-border delivery/VAT matching via `amazonSession.ts` and carousel isolation, Adidas, Ceneo).
  - **Tier 2 (Gemini Smart Extractor)**: Powered by a shared Gemini runner (`geminiRunner.ts`) with env-configurable model fallbacks, native `AbortSignal` timeouts, and `429`/`503` circuit-breaker cooldowns to detect active promo codes, strip noise containers, ignore monthly installments, and select exact variant SKUs.
  - **Tier 3 (Bot Protection Bypass & AI Disambiguation)**: Google Search Grounding with citation verification (`groundingMetadata.groundingChunks`), plus Ceneo price comparator fallback with Gemini disambiguation across top 5 candidates.
  - **Tier 4 (Normalization, Guardrails & Metadata)**: Shared `priceUpdateHelper.ts` preserves promo codes, deal insights, and citations, avoids updating `lastChecked` on failed scrapes, and flags extreme price anomalies (`< 0.2x` or `> 5x`) before overwriting `lowestPrice` or sending alerts.
- 📊 **Google Sheets Integration**: Synchronize tracked product data (title, current price, lowest price, availability, link, last check time) to custom or automatically created Google Sheets spreadsheets in real-time.
- ☁️ **Google Drive Backup & Restore**: Automatic Google Drive JSON backup (`Price_Tracker_Products_Backup.json`) synced on every manual full or single-product refresh and whenever products are added or removed (when signed in with Google), plus manual export/import and browser cache restore options.
- 📧 **Gmail Price Drop Alerts**: Automatic email notifications sent directly through user's Gmail OAuth connection (from both server checks and client checks via `/api/email/send`) whenever a verified price drops significantly (≥5%) or hits your target price.
- 🏷️ **Color Badges & Filter Controls**: Tag products with custom color badges (Blue, Green, Purple, Amber, Rose, Indigo, Cyan, Slate) and filter or search through products instantaneously.
- 📈 **Interactive Price History Charts**: View daily minima, historical price drop percentages, and trend visualizers powered by Recharts.
- ⚡ **Manual Price Override**: Override prices manually whenever stores enforce strict anti-bot protections.

---

## 🛠️ Tech Stack & Architecture

### **Frontend**
- **React 18 / 19 & Vite** - Fast SPA with state hooks, responsive modals, and Lucide icons.
- **Tailwind CSS v4** - Utility-first styling with modern UI components and light layout aesthetics.
- **Recharts** - Dynamic price history visualization and analytics.
- **Motion (`motion/react`)** - Smooth transitions and progress animations.

### **Backend**
- **Node.js & Express** - Full-stack API routes (`/api/*`) for web scraping, agent control, and Google Workspace integrations.
- **Cheerio** - Fast HTML parsing and DOM extraction (JSON-LD, OpenGraph, microdata).
- **Esbuild** - Bundles TypeScript backend into a CJS standalone server (`dist/server.cjs`) for production.

### **Integrations**
- **Google Workspace APIs**: Google Sheets API v4, Google Drive API v3, and Gmail API v1.
- **Google GenAI SDK**: `@google/genai` for server-side AI extraction, citation-verified search grounding, and Ceneo candidate disambiguation.

---

## 🚀 Getting Started

### **1. Prerequisites**
- **Node.js**: v18.0 or higher
- **npm**: v9.0 or higher

### **2. Environment Configuration**
Create a `.env` file in the root directory (refer to `.env.example`):

```env
# Optional: Google Gemini API Key for AI extraction, grounding & disambiguation
GEMINI_API_KEY=your_gemini_api_key_here

# Optional: Override default Gemini model fallback chains & timeouts
GEMINI_SMART_MODELS=gemini-3.7-flash,gemini-3.1-flash-lite
GEMINI_GROUNDING_MODELS=gemini-3.7-flash,gemini-3.1-flash-lite
GEMINI_DISAMBIGUATE_MODELS=gemini-3.1-flash-lite,gemini-3.7-flash
GEMINI_TIMEOUT_MS=5500
GEMINI_GROUNDING_TIMEOUT_MS=8500

# Optional: Shared secret for Google Apps Script / cron trigger (POST /api/agent/trigger)
AGENT_TRIGGER_SECRET=your_random_secret_here

# Required for Google Workspace OAuth (Sheets, Drive, Gmail)
VITE_GOOGLE_CLIENT_ID=your_google_oauth_client_id
```

### **3. Installation**
Install all dependencies:
```bash
npm install
```

### **4. Development**
Run the development server on `http://localhost:3000` (Express backend with Vite middleware):
```bash
npm run dev
```

### **5. Production Build & Start**
To build the application and start the production server:
```bash
npm run build
npm start
```

### **6. Code Linting, Guardrails & Testing**
Validate TypeScript typing, repository rules, and unit/live test suites:
```bash
# Type check code
npm run lint

# Check 500-line limit, secret scan, and .gitignore hygiene
npm run check:guidelines

# Run deterministic offline Vitest unit & fixture tests
npm test

# Run isolated Playwright E2E browser tests (mocks /api/*)
npm run test:e2e

# Run all quality gates in sequence (guidelines, lint, unit tests, build, E2E)
npm run quality-gate

# Fast pre-commit check (guidelines, lint, unit tests only)
npm run quality-gate:fast

# Run opt-in live network scraper integration tests
npm run test:live
```

---

## ⚙️ Server-Driven Agent & Google Apps Script Trigger (Mobile-Safe)

1. **Manual Runs (Safe on Android Chrome)**: Clicking **Run Price Check** dispatches a fire-and-forget `POST /api/agent/run` (`202 Accepted`) to the server and polls `/api/agent/state`. You can lock your phone or close Chrome immediately and the server completes scraping, Google Drive JSON backup, Google Sheets sync, and Gmail alerts.
2. **Guaranteed Scheduled Runs (Google Apps Script)**: Because cloud containers can scale to zero when idle and browser OAuth tokens expire after ~1 hour, use [`scripts/google-apps-script/PriceTrackerTrigger.gs`](./scripts/google-apps-script/PriceTrackerTrigger.gs) for bulletproof scheduling:
   - Set `AGENT_TRIGGER_SECRET` in your app's **Settings → Secrets**.
   - Open your Google Sheet → **Extensions → Apps Script**, paste `PriceTrackerTrigger.gs`, and set `APP_URL`, `AGENT_SECRET`, and optional `SHEET_ID` / `ALERT_EMAIL` in **Project Settings → Script Properties**.
   - Run `installEvery3HoursTrigger()` (or `installDailyNoonTrigger()`) once. Optionally deploy as a private Web App (`Access: Only myself`) for a one-tap Android home screen shortcut.
   - The trigger calls `POST /api/agent/trigger` with header `X-Agent-Secret`, then writes the Drive JSON backup, updates your Sheet, and sends price-drop emails under your own Google account.

---

## 🤖 AI SDLC & Project Guidelines

This repository follows standard AI SDLC guidelines documented in [`AGENTS.md`](./AGENTS.md) and [`AI_SDLC.md`](./AI_SDLC.md), enforced via `.github/workflows/ci.yml`:
- **Continuous Quality Verification**: Automated linting (`npm run lint`), guideline checks (`npm run check:guidelines`), offline unit tests (`npm test`), and build validation (`npm run build`).
- **500-Line Code Discipline**: Files are kept modular and under 500 lines of code.
- **Credential Security**: Zero hardcoded credentials or API keys committed to repository.
- **State Synchronization**: Isolated background agent state management (via `StateStorageAdapter` in tests) and deterministic job progress tracking.

---

## 📄 License

MIT License. Designed and built with Google AI Studio.
