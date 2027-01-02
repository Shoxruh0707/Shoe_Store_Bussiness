# Telegram Mini App Checkout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a buyer open a Telegram Mini App from a product post, select products, choose Yandex delivery destination or an UzPost branch, then submit a pending order without collecting payment.

**Architecture:** Add a public customer checkout route to the existing Expo Router web app. The Express backend validates Telegram Mini App `initData`, owns draft/cart/stock/order validation, receives the shared Telegram contact, and stores delivery details. Product post buttons use a Main Mini App `startapp` link; the existing Caddy SPA export serves `/order`.

**Tech Stack:** Expo Router, React Native Web, TypeScript, Telegram Mini Apps JavaScript API, Express, MySQL migrations, Leaflet and clustered OpenStreetMap markers for the web-only destination/branch map.

**Spec:** `docs/superpowers/specs/2026-12-29-telegram-miniapp-checkout-design.md`

## Global Constraints

- Open from product posts with Telegram `https://t.me/<botusername>?startapp=order_<publishedJobId>` after Main Mini App URL `https://ombor.me/order` is configured in BotFather.
- A checkout order contains products from one seller/store only.
- A buyer selects one available variant and one available size per product; the server owns price and stock validation.
- Yandex checkout stores a map pin and editable address; the seller arranges the courier.
- UzPost checkout stores the explicitly selected branch index, name/address snapshot, and branch coordinates.
- Capture the buyer phone using Telegram Mini App `requestContact`; do not add SMS verification.
- The payment stage is a summary and submit step only; it does not charge or mark an order paid.
- Preserve the existing bot-chat order flow and its historical orders.
- Do not trust frontend Telegram user IDs, product prices, stock quantities, branch fields, or destination coordinates without server-side validation.
- No automated tests are added or run unless the user asks for testing or verification.

## Review Focus

- Invalid, stale, malformed, or replayed Mini App launch data must not create or access another user’s draft.
- A valid signed start parameter for an unpublished, inactive, or wrong-store job must fail closed.
- Contact updates from another Telegram user must not set a draft phone number.
- Stock or price changes between selection and submit must be rechecked and surfaced without creating an order.
- UzPost API outage, empty results, or branch changes must leave the draft recoverable and require a valid branch selection.

---

## File Structure

### Backend repository (`E:\AdminShoeStore`, branch `feature/uzpost-map-explorer`)

- `src/social/telegram-miniapp.js`: signed `initData` verification, customer checkout draft/cart/delivery operations, and cached UzPost office data.
- `src/social/telegram-orders.js`: route Mini App contact updates to the correct open draft while preserving legacy bot contact/location behavior; submit orders with delivery snapshots.
- `server.js`: mount Mini App customer endpoints and preserve owner-only `/api/orders` routes.
- `src/db/migrations/0009-telegram-miniapp-checkout.js`, `src/db/migrations/index.js`, `src/db/schema-inspection.js`: add checkout mode and delivery fields.
- `src/social/publisher.js`: create direct `startapp` product-post buttons.
- `src/docs/openapi.js`: describe the new customer checkout endpoints and order delivery fields.
- `web-static/`: refreshed exported Expo web app, including `/order` route.

### App repository (`E:\AdminShoeStoreApp`, branch `dynamic-product-variants`)

- `mobile/src/app/order.tsx`: public three-stage Telegram checkout route, not coupled to the seller’s authenticated `AppProvider` session.
- `mobile/src/telegram-miniapp.ts`: Telegram WebApp initialization, `initData` transport, and typed customer checkout API calls.
- `mobile/src/order-map-picker.web.tsx`: map pin/address picker plus clustered, searchable UzPost branch selection.
- `mobile/src/models.ts`: Mini App checkout and seller order delivery types.
- `mobile/src/app/(tabs)/orders.tsx`: show delivery method, destination/branch details, and the correct map target to the seller.
- `mobile/src/i18n.ts`: Uzbek and Russian checkout/delivery strings.
- `mobile/package.json` and `mobile/package-lock.json`: Leaflet and marker clustering dependencies.

## Task 1: Add Delivery Schema and Checkout Mode

**Files:**
- Create: `src/db/migrations/0009-telegram-miniapp-checkout.js`
- Modify: `src/db/migrations/index.js`
- Modify: `src/db/schema-inspection.js`

**Interfaces:**
- Draft rows gain `checkout_mode ENUM('bot','miniapp') NOT NULL DEFAULT 'bot'`, nullable `delivery_method ENUM('yandex','uzpost')`, nullable `delivery_address TEXT`, and nullable UzPost index/name/address snapshot fields.
- Draft `location_lat` and `location_lon` are the selected Yandex destination or selected UzPost branch coordinates.
- Order rows gain matching delivery fields; existing `location_lat` and `location_lon` remain the coordinate source for seller map links.
- Legacy order rows retain null delivery method and stay readable as legacy bot orders.

- [ ] **Step 1: Add migration registration and schema-inspection entries** for the draft and order delivery fields above, using the repository’s migration conventions and idempotent column checks.
- [ ] **Step 2: Confirm the migration metadata and expected resulting columns** in the migration module and schema-inspection registry. Do not apply it to a production database in this task.

## Task 2: Verify Telegram Launch Data and Serve Checkout Data

**Files:**
- Create: `src/social/telegram-miniapp.js`
- Modify: `server.js`
- Modify: `src/docs/openapi.js`

**Interfaces:**
- `verifyTelegramInitData(initData, botToken, now)` returns validated `{ userId, firstName, lastName, username, startParam }` or a safe authentication error. It checks Telegram’s HMAC and a bounded `auth_date` age.
- `createTelegramMiniAppCheckout({ pool, botToken, clock, fetcher })` exposes:
  - `bootstrap(initData)` → create or resume one same-store Mini App draft from signed `startParam` and return the product context, store display data, and cart.
  - `getDraft(initData, draftToken)` → return same-user cart and checkout state.
  - `addItem(initData, draftToken, { publishedJobId, productId, variantId, size })` → add one server-validated item.
  - `removeItem(initData, draftToken, itemId)` → remove an item owned by that draft.
  - `beginContactShare(initData, draftToken)` → mark the draft as awaiting a Telegram contact update.
  - `setDelivery(initData, draftToken, delivery)` → validate/store either `{ method:'yandex', latitude, longitude, address }` or `{ method:'uzpost', branchIndex }`.
  - `listUzpostOffices()` → return cached public UzPost point data with a bounded refresh interval.
  - `submit(initData, draftToken)` → recheck stock/prices and create a pending seller-confirmation order with delivery snapshots.
- Mini App endpoints use `X-Telegram-Init-Data` on every request; draft ownership is checked against the validated Telegram user ID.
- Routes: `POST /api/telegram/miniapp/bootstrap`, `GET /api/telegram/miniapp/draft/:token`, `POST /api/telegram/miniapp/draft/:token/items`, `DELETE /api/telegram/miniapp/draft/:token/items/:itemId`, `POST /api/telegram/miniapp/draft/:token/contact`, `PUT /api/telegram/miniapp/draft/:token/delivery`, `POST /api/telegram/miniapp/draft/:token/submit`, and `GET /api/telegram/miniapp/uzpost/offices`.

- [ ] **Step 1: Implement Telegram `initData` validation** with the bot token, constant-time signature comparison, an `auth_date` age limit, signed `start_param` parsing, and validated user identity.
- [ ] **Step 2: Implement cached UzPost list/detail retrieval**; return normalized branch index, names, address, service flags, and coordinates. Bound cache freshness and time out upstream requests.
- [ ] **Step 3: Implement bootstrap and draft ownership operations** using current published-job/store queries and existing `telegram_order_drafts` and `telegram_order_draft_items` tables.
- [ ] **Step 4: Implement item and delivery operations** with store ownership, valid published job, existing variant/size, and normalized coordinates/branch index checks.
- [ ] **Step 5: Implement pending order submission** in a transaction, rechecking inventory and authoritative prices and copying delivery details into `telegram_orders`.
- [ ] **Step 6: Mount the routes and update OpenAPI schemas**; retain authentication/owner checks on existing seller endpoints and allow the Mini App auth header through configured CORS for local cross-origin web development.

## Task 3: Handle Telegram Contact Sharing Without Breaking Bot Checkout

**Files:**
- Modify: `src/social/telegram-orders.js`
- Modify: `src/social/telegram-miniapp.js`

**Interfaces:**
- The Mini App marks a draft `checkout_mode='miniapp'` and `status='awaiting_contact'` before calling `Telegram.WebApp.requestContact()`.
- `handleMessage` accepts a contact only when `message.from.id` matches the draft’s validated Telegram user ID; if `contact.user_id` is present, it must match too.
- For `checkout_mode='miniapp'`, save the shared contact and return the draft to a Mini App-readable state without sending the legacy request-location keyboard.
- For `checkout_mode='bot'`, retain the current contact then location keyboard flow unchanged.

- [ ] **Step 1: Branch contact-update handling on `checkout_mode`** and keep current bot-chat checkout behavior byte-for-byte where practical.
- [ ] **Step 2: Expose draft contact readiness to the Mini App** so it waits for the webhook contact before allowing the delivery stage to continue.
- [ ] **Step 3: Keep draft ownership and status transitions transactional** so duplicate Telegram contact updates do not advance or overwrite a different checkout.

## Task 4: Build the Expo Telegram Mini App Checkout

**Files:**
- Create: `mobile/src/app/order.tsx`
- Create: `mobile/src/telegram-miniapp.ts`
- Create: `mobile/src/order-map-picker.web.tsx`
- Modify: `mobile/src/i18n.ts`
- Modify: `mobile/package.json`
- Modify: `mobile/package-lock.json`

**Interfaces:**
- `mobile/src/telegram-miniapp.ts` exports typed `initTelegramMiniApp()`, `bootstrapOrder(initData)`, `getOrderDraft(initData, token)`, `addOrderItem(...)`, `removeOrderItem(...)`, `requestOrderContact(...)`, `saveOrderDelivery(...)`, `getUzpostOffices(...)`, and `submitTelegramOrder(...)` functions using the backend contracts from Task 2.
- The map picker emits Yandex `{ method:'yandex', latitude, longitude, address }` or UzPost `{ method:'uzpost', branchIndex }` only.
- The route has exactly three stages: products, delivery, and payment/review placeholder.

- [ ] **Step 1: Add Telegram Mini App SDK loading and route initialization**; call `WebApp.ready()` and `expand()`, read `initData`, and show a clear Telegram-required error outside a valid Telegram launch.
- [ ] **Step 2: Implement product selection and same-store cart** with published product context, available variants/sizes, item prices from the API, one selected size per product, item removal, and subtotal.
- [ ] **Step 3: Implement delivery selection** with required Telegram contact sharing, a Yandex map pin plus editable address, and an UzPost map/list selector with search and clustered points.
- [ ] **Step 4: Implement the payment placeholder/review stage** with complete product/contact/delivery summary, explicit no-online-payment-yet text, and a submit action that creates only a pending order.
- [ ] **Step 5: Add Uzbek/Russian copy and responsive dark-green mobile styles** consistent with Ombor; keep desktop Telegram WebApp usable.

## Task 5: Open Directly from Channel Posts and Show Delivery in Seller Orders

**Files:**
- Modify: `src/social/publisher.js`
- Modify: `src/social/telegram-orders.js`
- Modify: `src/docs/openapi.js`
- Modify: `mobile/src/models.ts`
- Modify: `mobile/src/app/(tabs)/orders.tsx`
- Modify: `mobile/src/i18n.ts`

**Interfaces:**
- Product post button URL is `https://t.me/${botUsername}?startapp=order_${job.id}`.
- Seller `TelegramOrder` response adds nullable `deliveryMethod`, `deliveryAddress`, `uzpostBranchIndex`, `uzpostBranchName`, and `uzpostBranchAddress`.
- Yandex map action uses the saved Yandex destination coordinates. UzPost map action uses the saved branch coordinates.

- [ ] **Step 1: Replace the channel post’s bot `/start` link with the signed-start-parameter `startapp` direct link** while keeping the existing `Buyurtma berish` button label.
- [ ] **Step 2: Include delivery snapshots in owner order listing responses and OpenAPI schemas** without changing store scoping or confirm/reject behavior.
- [ ] **Step 3: Update the seller Orders screen** to show Yandex destination/address or UzPost selected branch/index/address and open the corresponding saved coordinates in Yandex Maps.

## Task 6: Export the Hosted Web Mini App

**Files:**
- Modify generated export under: `web-static/`
- Source route and assets: `E:\AdminShoeStoreApp\mobile\src\app\order.tsx` and web assets/dependencies from Task 4

- [ ] **Step 1: Run `npm run build:web` from `E:\AdminShoeStoreApp\mobile`** so Expo exports the `/order` route and web-only map assets.
- [ ] **Step 2: Replace the backend repository `web-static/` contents with the generated `mobile/dist` export**, preserving the generated root and route assets expected by Caddy.
- [ ] **Step 3: Check that Caddy’s existing SPA fallback serves `/order` and that API/upload routes retain their current proxy rules.**

## Self-Review Notes

- Coverage: product post direct launch is Task 5; validated Telegram identity/bootstrap/cart/delivery/submit and UzPost data are Task 2; phone sharing and legacy compatibility are Task 3; the three customer stages are Task 4; seller delivery details are Task 5; hosted route is Task 6.
- Automated tests are omitted per the explicit global constraint; implementation proceeds without adding or running test suites unless the user later requests verification.
- Payment processing, Yandex courier booking, cross-store cart, and historical order conversion are explicitly out of scope in the spec.
