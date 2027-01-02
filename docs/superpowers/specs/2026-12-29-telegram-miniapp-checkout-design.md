# Telegram Mini App Checkout Design

## Intent

Replace the current Telegram bot-chat product picker and location-sharing checkout with a compact checkout Mini App that opens directly from each product post. Customers can build a multi-product order, choose a delivery option and destination, then submit the order for seller confirmation. Real payment collection is intentionally deferred.

## Current State

- Telegram product posts currently use a `Buyurtma berish` URL with a bot `/start=order_<jobId>` deep link.
- `src/social/telegram-orders.js` creates a draft, sends variant and size inline buttons, supports a multi-product cart, asks for Telegram contact and a single shared location, and submits a pending order.
- `telegram_order_drafts` and `telegram_orders` contain the order/cart data. Orders currently have only `location_lat` and `location_lon` for delivery; they do not record a delivery method or an UzPost branch.
- The Expo Router web client is exported to `web-static/` and served by Caddy at `https://ombor.me`; Caddy falls back to the SPA entry point for client-side routes.
- The seller Orders screen already shows order items and can open a location in Yandex Maps. It needs delivery method and branch/address details to show this checkout accurately.

## Customer Flow

```text
Telegram product post
        │ Buyurtma berish
        ▼
1. Mahsulotlar ── select variants/sizes, add more products from this store
        ▼
2. Yetkazib berish ── Yandex destination OR selected UzPost branch; collect phone
        ▼
3. To‘lov ── show order/delivery summary; explain payment is not set up yet
        │ Buyurtmani yuborish
        ▼
Pending order in Ombor ── seller confirms or rejects
```

### Stage 1: Products

- Open with the product associated with the tapped Telegram post already selected or in focus.
- Show the seller’s published products so the buyer can add more than one product to the same store order.
- For each item, require one available variant and one available size, matching the existing order behavior. Show current stock and item price; allow removing items from the cart.
- Keep a single-store cart. Opening a post from another seller starts that seller’s order context rather than mixing stores.
- Recheck inventory and totals on the backend when submitting; do not rely on browser-provided price or stock.

### Stage 2: Delivery

- Collect/confirm the buyer’s phone number in this stage.
- Require one method:
  - **Yandex**: customer chooses a delivery destination on a map or by address. Ombor saves the destination; the seller arranges the Yandex courier separately.
  - **UzPost**: customer searches/browses the branch list and explicitly chooses a convenient branch. Save the branch postal index, name/address snapshot, and branch coordinates.
- For Yandex, require a map pin plus editable address text, including building/apartment details when applicable. Save both coordinates and address text.
- Collect the phone with Telegram Mini App `requestContact`; associate the contact update with the validated Telegram user and the open checkout draft. Do not add SMS verification. Do not continue until the shared contact is received.
- Show the selected destination/branch and allow changing it before continuing.
- Use UzPost’s public map dataset through a backend endpoint so the Mini App is not coupled to third-party browser CORS and can load branch data efficiently.

### Stage 3: Payment Placeholder

- Show products, total, phone, delivery method, and destination/branch for review.
- State plainly that online payment is not available yet and the seller will confirm payment arrangements.
- The final button submits the order as `pending`; do not create a charge, call a payment provider, or mark the order paid.
- Payment-provider choice, merchant onboarding, settlement, refunds, and paid/unpaid states remain a later design.

## Telegram Launch and Identity

- Set the bot’s Main Mini App URL to `https://ombor.me/order` in BotFather.
- Replace the product post button URL with Telegram’s main Mini App direct link: `https://t.me/<botusername>?startapp=order_<publishedJobId>`.
- Read the job ID from Telegram Mini App `start_param`. Treat it as untrusted input.
- The Mini App sends `Telegram.WebApp.initData` to the backend. The backend validates its HMAC using the configured bot token, checks its age, and obtains the Telegram user ID from the validated data. Do not trust a user ID sent separately by frontend JavaScript.
- The backend verifies that the launch job is a currently published Telegram job for an active store and that all selected products/variants belong to that store.
- Without valid Telegram launch data, allow viewing an explanatory screen but reject draft creation and order submission.

## Backend and Data Changes

- Add public Mini App endpoints for launch/bootstrap, store product/variant/stock data, draft cart updates, and final order submission. Keep merchant/admin `/api/orders` authorization unchanged.
- Reuse `telegram_order_drafts`, `telegram_order_draft_items`, and the existing order submission logic where practical. Make draft operations idempotent for the validated Telegram user, store, and open checkout.
- Add a schema migration for delivery method and destination details on `telegram_orders`. Keep existing coordinate fields usable for legacy orders and map links. Legacy rows must remain readable with an unspecified/legacy delivery label.
- Validate submitted product, variant, size, price, phone, store, and destination on the server. Recheck stock in the submit transaction as today.
- Handle the Telegram contact update from `requestContact` as a separate bot update, verify the sender matches the validated draft owner, then make the phone available to the Mini App checkout before final submit.
- Include delivery method, selected branch details or Yandex destination address, and coordinates in the owner’s order response.
- Notify the customer in the existing bot after submit, with the order ID and that it awaits seller confirmation.

## Seller Order View

- Show delivery type clearly: Yandex or UzPost.
- For Yandex, show customer-selected address and an action to open the destination coordinates in Yandex Maps.
- For UzPost, show the selected branch name, postal index, address, and an action to open the branch coordinates in a map.
- Keep existing seller confirm/reject actions and customer/product details.

## Approaches Considered

1. **Expo Router web route (chosen)**: add `/order` to the existing Expo app, use the existing hosted web export and shared UI/API patterns. This keeps the Mini App on the same HTTPS domain and in the current web deployment pipeline.
2. **Separate standalone checkout app**: host an independent customer app beside Ombor. This isolates checkout, but duplicates frontend setup and adds another artifact/deployment path.

The existing Expo app already has a web export and Caddy SPA fallback, so route one is the smaller and more consistent fit.

## Goals

- Open checkout directly from the Telegram channel post in one tap after BotFather configuration.
- Support selecting available variants/sizes and multiple products from one seller in a single order.
- Let the buyer choose Yandex destination or a specific UzPost branch.
- Keep seller confirmation and current Telegram order notifications.
- Save enough delivery data for the seller to fulfill the order.
- Leave actual payment processing out until the payment model is decided.

## Non-Goals

- Charging a card or transferring money to a seller.
- Automatic Yandex courier booking, fare calculation, or courier tracking.
- Mixing products from different sellers in one order.
- Replacing the seller’s Orders screen or the order confirmation policy.
- Changing Instagram publishing or other inventory workflows.

## Constraints and Operational Dependencies

- Direct `startapp` launch requires the Main Mini App URL to be configured in BotFather. Code changes alone cannot enable this setting.
- Telegram Mini App identity must be verified server-side from `initData` before creating or submitting an order.
- Web frontend changes live in the companion app repository; backend API, database migration, and static web export live in the backend repository. Both repositories and the hosted static export need coordinated updates.
- Existing active bot-chat drafts and historical orders must continue to work after the new checkout launches.

## Calls Left to the Builder

- Choose the smallest component structure that fits existing Expo Router conventions.
- Use the existing dark green/mint UI language and compact mobile layout.
- Choose a reasonable, documented lifetime for a Mini App draft and its Telegram `initData` freshness window.
- Keep map/address entry usable on phones; cache public UzPost branch data on the backend with a bounded freshness interval.
