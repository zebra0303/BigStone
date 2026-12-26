# BigStone Project - Research Summary

> **2026-12-26 Updates (Phase 2 Refactoring, Security Hardening & Dependency Upgrades):**
>
> - Upgraded to **@zebra/core@0.3.0** (`github:zebra0303/zCore#v0.3.0`) and modernized workspace dependencies (React 19.3.1, Express 5.3.0, Vitest 5.1.2, Vite 7.3.8, better-sqlite3 13.2.0, helmet 9.0.0, dotenv 18.0.10, i18next 27.2.17, react-i18next 18.0.5, vite-plugin-pwa 2.0.0, jsdom 31.3.0, `@testing-library/jest-dom` 8.0.0) with **`npm audit` = 0 vulnerabilities**.
> - **Server Security & Correctness:**
>   - Adopted `@zebra/core/server` `createCorsDelegate`/`parseAllowedOrigins` (scheme-enforced, opt-in `TRUST_PROXY`) and `sendSlackWebhook`/`isValidSlackWebhookUrl`.
>   - Closed legacy unversioned JWT revocation bypass (`typeof decoded.ver === "number"`), added `COOKIE_SECURE` derivation, and bumped `token_version` on `POST /logout`.
>   - Serialized auth attempts via an in-memory promise queue + transactional lockout check (`checkAccountLockedTx`) and enforced 8-char / 72-byte password policy on `/setup` and `PUT /password`.
>   - Validated all `PUT /config` fields (`timezone`, `language`, `font_family`, `slack_webhook_url`, `theme`, `primary_color`).
>   - Hardened `/api/todos/attachments` with pre-upload `groupId` & quota (max 20) checks, dangerous extension `fileFilter`, and filename control-char/path sanitization.
>   - Removed `any` across server routes/services, batched attachment queries in `GET /api/todos`, persisted `notificationMinutesBefore` in `PUT /api/todos/:id`, restricted `DONE -> TODO` rollback strictly before later `DONE` rows, cleaned up future `TODO` rows on pin, aligned/bounded `complete-virtual`, added timezone-aware `completedAt` filtering in retrospectives, localized/overlap-guarded `notificationService`, verified SQLite connectivity in `/health`, hardened `shutdown()`, and added composite DB indexes.
> - **Client PWA, Timezone, FSD, UX & WCAG 2.1:**
>   - Added `workbox.navigateFallbackDenylist: [/^\/api\//]` (unblocking authenticated attachment downloads), removed dead `/uploads` proxy and duplicate PNG precaching, throttled focus SW update checks, and dynamically loaded only the selected webfont in `theme.ts`.
>   - Replaced `z.coerce.date()` in `TodoSchema` with local-midnight `YYYY-MM-DD` parsing (preventing UTC-west off-by-one shifts) and safe non-null `title` coercion.
>   - Fixed `useProjectedTodos` early-completed `DONE` double-counting against `endOccurrences` and precomputed `displayDateSet`.
>   - Removed redundant `useTodoStore` sync effect in `hooks.ts`, isolated `<GlobalToastContainer />` in `App.tsx`, removed upward FSD import in `shared/lib/recurringDate.ts`, moved `retrospectiveApi` into `entities/retrospective/` with TanStack Query in `RetrospectivePage`, and migrated `AdminPage` off raw `fetch`/`alert`.
>   - Wrapped `TodoCreate` & `TodoEditModal` in `@zebra/core/client` `<Modal>`, replaced all `alert()`/`window.confirm()` with `useToast`/`ConfirmModal`, filled all 14 missing i18n keys + dedicated unit keys (`retro.days_unit`, `common.item_count_unit`), added keyboard Arrow navigation to `PrioritySelect`, `<main>` landmarks, `h1 -> h2` headings, `role="progressbar"`, loading/error/retry states, `<html lang>` sync, and decorative `alt=""` images.
> - **Testing:** Expanded coverage to **19 test files / 148 tests** (client 13 files / 91 tests + server 6 files / 57 tests), including full in-memory SQLite server route integration tests.

## 1. Overview

BigStone is a full-stack, PWA-enabled task management application built around the philosophy of handling "BigStones" (important tasks) first. Built as an npm workspace monorepo (React 19 + Express 5), it features a sophisticated recurring task system with calendar projections, secure cookie-based auth, Slack notifications, multi-language support (ko/en), KPT retrospectives, and account lockout protection.

## 2. Architecture

### Monorepo Structure

- `client/`: React 19 + TypeScript + Vite 7 + Tailwind CSS 3 (FSD Architecture)
- `server/`: Express 5 + TypeScript + better-sqlite3 + ESLint (`server/eslint.config.mjs` with `eslint-config-prettier`)
- `.npmrc`: Configures `allow-git=all` and `allow-scripts` for npm 12 compatibility with `@zebra/core` and native `better-sqlite3`/`bcrypt` builds.
- Workspace managed via root `package.json`.

### Client - FSD (Feature-Sliced Design)

The client architecture rigorously follows FSD. Slices communicate via Public APIs (`index.ts` files).

- `app/`: Global providers, routing, `ErrorBoundary`, isolated `<GlobalToastContainer />`, and CSS initialization.
- `pages/`: Full route components (Home, Admin, Search, Retrospective) with `<main>` landmarks and loading/error/retry states.
- `widgets/`: Composite UI blocks (`widgets/page-header`, `widgets/footer`).
- `features/`: User interaction and business logic (`features/todo/` CRUD hooks, projections, accessible `<Modal>` forms, keyboard-navigable `PrioritySelect`, Public API `index.ts`).
- `entities/`: Domain slices (`entities/todo/` schema, API, store, `PriorityXi`; `entities/retrospective/` API & types), Public API `index.ts`.
- `shared/`: `shared/api/client.ts` (`@zebra/core/client` `ApiClient` with `VITE_API_URL` override), toast store (`createToastStore`), self-contained `recurringDate.ts`, dynamic webfont/HSL theme loader (`theme.ts`), error helpers, locales (`ko.json`, `en.json`), and `@zebra/core` UI re-exports.

### Server

- **Database:** `better-sqlite3` in WAL mode (`DB_PATH` overridable for isolated tests). `todo_groups` holds recurring configurations; `todos` holds instances. Composite indexes cover `todos(groupId, dueDate)`, `todos(dueDate, status)`, `todo_groups(slackEnabled, slackNotificationTime)`, and `todo_attachments(groupId)`.
- **Security:** Helmet 9, rate limiting, cookie-parser, `resolveJwtSecret` (`@zebra/core/server`), scheme-enforced same-origin CORS delegate (`@zebra/core/server` `createCorsDelegate` with opt-in `TRUST_PROXY`), strict versioned `HttpOnly` JWT cookies (`ver` required, revoked on password change & logout), serialized login lockout protection, and pre-upload attachment validation + dangerous-extension blocking.
- **Cron Jobs:** `notificationService.ts` runs every minute with an overlap guard, localized ko/en Slack payloads, and bounded `Promise.allSettled` batches via `@zebra/core/server` `sendSlackWebhook`.

## 3. Key Business Logic

### Recurring Task System (Dual Layer)

1. **Virtual Projections (Client-Side):**
   - Managed by `useProjectedTodos`. Generates future instances of recurring tasks purely in memory (`virtual-{id}-{index}`) without double-counting early-completed `DONE` occurrences against `endOccurrences`.
   - Uses local-midnight `YYYY-MM-DD` parsing (`safeParseDate` + `TodoSchema`) to prevent UTC-west timezone shifts.
2. **Task Spawning (Server-Side):**
   - Completing a task (`DONE`) spawns the next occurrence atomically in SQLite; rolling back (`DONE` -> `TODO`) deletes only future `TODO` instances strictly before any later `DONE` occurrence; pinning a task cleans up future spawned `TODO` instances.
   - `complete-virtual` verifies exact rule alignment with `targetDate` and enforces `endDate` and `endOccurrences` inside the generation loop.

### Authentication

- Versioned `HttpOnly` JWTs (`role: "admin"`, numeric `ver`) are issued via `Set-Cookie` (`COOKIE_SECURE` / `NODE_ENV` aware) and immediately revoked on logout or password change via `token_version` bumps.
- Serialized auth queue + transactional lockout (5 failures = 15 min lock) eliminates concurrent `bcrypt.compare` race conditions.

### PWA and Caching

- `vite-plugin-pwa` v2 registers a service worker (`autoUpdate` mode) with `navigateFallbackDenylist: [/^\/api\//]` so authenticated API downloads bypass SPA HTML fallback.
- Focus-triggered SW update checks are throttled to at most once every 5 minutes.

## 4. State Management

- **TanStack Query:** Primary server state across todos and retrospectives, persisted via `PersistQueryClientProvider` (`localStorage` sync persister) without redundant Zustand mirroring.
- **Zustand:** Client-side UI toast notifications (`createToastStore`) and standalone todo store.

## 5. Testing & CI

- **Vitest 5 & React Testing Library** across the workspace: **19 test files / 148 tests** (client 13 files / 91 tests + server 6 files / 57 tests).
- **ESLint + Prettier**: Configured with `eslint-config-prettier` for both `client/` and `server/`.
- Husky runs `lint-staged` on pre-commit and tests on pre-push.
- Coverage highlights: server route integration tests (in-memory SQLite + ephemeral HTTP server covering settings lockout/revocation/validation, todos CRUD/rollback/`complete-virtual`, attachment security filters, timezone-aware retrospectives), Slack SSRF blocking, CORS scheme/proxy guards, UTC-west schema date parsing, `useProjectedTodos` early-DONE occurrence limits, and modal accessibility tests.
