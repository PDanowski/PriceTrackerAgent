# 🤖 AI Software Development Life Cycle (AI SDLC) Documentation

This document outlines the software engineering principles, AI integration patterns, state management strategies, and operational practices established for this application.

---

## 📐 Core Engineering & Architecture Rules

### 1. **Modular Architecture & File Size Limits (SOLID Principles)**
- **500-Line Limit**: No source file may exceed 500 lines of code (enforced automatically by `npm run check:guidelines`).
- **SOLID Principles**:
  - **Single Responsibility (SRP)**: Each component, custom hook, service, and module has a focused domain (e.g., UI rendering, storage management, scraping strategies, Gemini orchestration).
  - **Open/Closed (OCP)**: E-commerce scrapers and fallback strategies (e.g., Ceneo candidate disambiguator callback) extend cleanly without modifying core orchestration loops.
  - **Liskov Substitution (LSP)**: Storage adapters (`StateStorageAdapter`) and browser/server price update helpers are fully interchangeable.
  - **Interface Segregation (ISP)**: Data contracts in `src/types.ts` and `src/utils/priceUpdateHelper.ts` stay small and focused.
  - **Dependency Inversion (DIP)**: `server/agentTaskState.ts` accepts an injected `StateStorageAdapter` (auto-isolated in tests), and `server/ceneo.ts` accepts an injected disambiguation callback.
- **Clean Isolation**:
  - `src/components/`: Modular UI presentation components.
  - `src/hooks/`: Custom React hooks encapsulating product state, local storage, agent loops, filtering, and export/import logic.
  - `src/utils/`: Shared pure helpers (`priceUpdateHelper.ts`, `priceTrackerUtils.ts`, `productFilter.ts`, `productManager.ts`).
  - `server/scraper/`: Optimal 4-tier scraping pipeline (`structuredExtractor.ts`, `amazonSession.ts`, `geminiRunner.ts`, `geminiSmartExtractor.ts`, `geminiSearchGrounding.ts`, `ceneoDisambiguator.ts`, `cheerioExtractors.ts`).
  - `server/agentTask.ts` & `server/agentTaskState.ts`: Server background automation and isolated persistence state.

### 2. **Security & Credentials Management**
- **Server-Side API Proxying**: Third-party credentials and AI API keys (`GEMINI_API_KEY`) are kept strictly on the server (`server.ts` / `server/`). They are never exposed to the client bundle.
- **Environment Discipline**: All required and optional environment keys are defined in `.env.example` with zero hardcoded values in code (verified by `npm run check:guidelines`).
- **Runtime State Hygiene**: `agent_server_state.json` is listed in `.gitignore` so runtime caches are never committed.

---

## 🤖 Optimal 4-Tier Hybrid Pipeline & Gemini Patterns

1. **Tier 1 — Fast Structured Data (`structuredExtractor.ts`, `amazonSession.ts`)**: Sub-50ms JSON-LD, OpenGraph, and scoped vendor DOM extraction. On cross-border or geo-blocked Amazon pages (e.g., `amazon.de/-/pl/`), `amazonSession.ts` refreshes delivery location via Amazon's glow API and isolates carousel noise.
2. **Tier 2 — Gemini Smart Extractor (`geminiSmartExtractor.ts`)**: Strips `NOISE_CONTAINER_SELECTORS` and prefers focused PDP containers before calling Gemini to distinguish checkout prices from strikethrough MSRPs, monthly installments, and coupon/promo codes (`promoCode`, `originalPrice`, `dealInsight`).
3. **Tier 3 — Bot Protection Bypass (`geminiSearchGrounding.ts`, `ceneo.ts`, `ceneoDisambiguator.ts`)**:
   - **Google Search Grounding**: Verifies `groundingMetadata.groundingChunks` citations and rejects explicitly ungrounded responses.
   - **Ceneo Comparator + AI Disambiguation**: Collects top 5 Ceneo search candidates and uses a fast Gemini model to pick the exact matching variant or reject mismatched accessories.
4. **Tier 4 — Normalization, Guardrails & Metadata (`priceUpdateHelper.ts`)**: Shared pure helper used by both `server/agentTask.ts` and `src/hooks/usePriceChecker.ts` to preserve AI metadata, avoid updating `lastChecked` on failed scrapes, and flag extreme swings (`< 0.2x` or `> 5x` vs historical median) before overwriting `lowestPrice` or firing alerts.
5. **Shared Gemini Runner (`geminiRunner.ts`)**: Centralizes env-configurable model fallback chains (`GEMINI_SMART_MODELS`, `GEMINI_GROUNDING_MODELS`, `GEMINI_DISAMBIGUATE_MODELS`), real `AbortController` cancellation via `config.abortSignal`, transient `429`/`503` exponential cooldown circuit breakers, and safe JSON parsing.

---

## ⚡ Concurrency & State Management Strategies

### 1. **Deterministic Parallel Job Progress Tracking**
- Multi-process parallel checks (4 concurrent workers) use an atomic **completed count** (`completedCount++`) rather than mutating worker indices.

### 2. **Race-Condition Prevention During Synchronization**
- When the client-side agent loop is actively running (`isClientRunningRef.current === true`), background server synchronization polling (`syncWithServer`) pauses product/log overwrites.

### 3. **Dual-Layer Persistence & Test Isolation**
- **Client Storage**: `localStorage` keeps UI responsive across reloads.
- **Server Persistence**: Local JSON cache (`agent_server_state.json`) + Firestore via `StateStorageAdapter`, automatically switched to a no-op adapter during unit tests (`VITEST` / `NODE_ENV=test`).
- **Google Workspace Sync**: Optional OAuth integration syncs results to Google Sheets, sends price drop alerts via Gmail (`/api/email/send`), and backs up to Google Drive.

---

## 🔄 Quality & Verification Lifecycle

Before committing changes or declaring tasks complete (enforced in `.github/workflows/ci.yml` and locally via `npm run quality-gate`):
1. **Type Safety**: `npm run lint` (`tsc --noEmit`)
2. **Repository Guardrails**: `npm run check:guidelines` (500-line limit, secret scan, `.gitignore`, `tmp/` scratch warning)
3. **Deterministic Unit Tests**: `npm test` (fixture-backed, offline, fast)
4. **Isolated Browser E2E Tests**: `npm run test:e2e` (Playwright, mocks all `/api/*` routes)
5. **Opt-in Live Integration Tests**: `npm run test:live` (hits live e-commerce stores)
6. **Production Build**: `npm run build` / `compile_applet`
7. **Documentation Alignment**: Maintain updated `README.md`, `AGENTS.md`, and `AI_SDLC.md`.
