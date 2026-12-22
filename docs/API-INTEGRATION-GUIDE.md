# Shoe Store API — application builder guide

Verified against the local backend source on 2026-10-05. This document describes
implemented behavior, including limitations. Deployment may lag behind this source.
Use it as the integration brief for an AI agent building a web or mobile client.

## 1. Start here

| Item | Value |
|---|---|
| Production origin | `https://ombor.me` (deployment availability not verified by this document) |
| Local default origin | `http://127.0.0.1:3000` |
| API prefix | `/api` |
| Interactive documentation | `/api/docs/` |
| OpenAPI specification | `/api/openapi.json` |
| Source of truth | `server.js`, `src/auth/`, `src/config.js`, `src/db/` |
| OpenAPI source | `src/docs/openapi.js` |

All endpoint paths below include `/api`; do not add that prefix twice.
Send JSON request bodies with `Content-Type: application/json`. Endpoints accept
the exact field names shown: product requests use camelCase while sale requests
primarily use snake_case. Examples use synthetic IDs; replace them with IDs from
actual responses. Monetary examples are illustrative, not a configured currency.

The backend has 25 application operations. It also serves documentation and image
assets. There is no frontend at `/`; a JSON 404 there is expected.

## 2. Authentication and frontend deployment

Signup and login return an HTTP-only cookie named `session`. Browser clients must
use `credentials: "include"` on requests, including login/signup. Do not invent a
JWT flow, save a password in localStorage, or send a bearer token. The cookie is
signed, has `Path=/`, `SameSite=Lax`, and a seven-day maximum age; production adds
`Secure`. JavaScript cannot read the HTTP-only cookie. Reload the app's session
state using `GET /api/auth/me`.

Native clients and server-side clients need a cookie jar: retain the login/signup
`Set-Cookie` value and send the cookie on subsequent requests. Do not treat HTTP
success as equivalent to authentication: check the returned status and data.

Swagger itself uses separate HTTP Basic credentials configured by
`SWAGGER_USERNAME` and `SWAGGER_PASSWORD`, with `SWAGGER_ENABLED=true`. Those
credentials only unlock documentation. They must not be shipped inside a client
app. Inside Swagger, run signup or login to obtain an application session.

For a browser frontend, prefer a same-origin setup with `/api` and `/uploads`
proxied to this backend. The current Caddy setup routes only those paths and does
not host an app at `/`; adding a frontend requires a deployment configuration change.
For a different origin, configure that exact origin in the backend's comma-separated
`CORS_ORIGINS`. The backend permits credentialed CORS, JSON Content-Type, and
GET/POST/PUT/DELETE/OPTIONS. A completely different site can still be blocked by
`SameSite=Lax`; allowing CORS alone does not make cross-site cookies work. Resolve
the hosting arrangement before building a client around cross-site sessions.

Signup stores a bcrypt password hash (cost 12), not a plaintext password. Phone
numbers are returned in session data and are not masked by the API. Mask sensitive
inputs in the UI and avoid logging credential request bodies.

## 3. Permissions and store selection

| Access label used below | Requirement |
|---|---|
| Public | No application session required |
| Session | A valid session and an existing user |
| Member | Session, user role `admin` or `seller`, and active store membership |
| Manager | Member plus user role `admin` OR store role `owner`/`manager` |

Signup creates `user.role="seller"` and `store.storeRole="owner"`, which grants
manager operations for the newly created store. Clients cannot select a global
admin role or attach themselves to an existing store through signup.

The server derives store scope from the authenticated user, not a `storeId` header,
query, or body field. When several memberships exist, it selects an active store
ordered by owner, manager, staff, then store ID. There is no store-switch endpoint.
The function called `requireStoreOwner` in source actually allows store members;
use the permission table here rather than interpreting that function name literally.

UI rule: manager actions and landing-cost fields are visible when
`user.role === "admin" || ["owner", "manager"].includes(store?.storeRole)`.
The server remains authoritative. Staff can read inventory and record sales, but
cannot change stock/settings/prices or cancel sales. Staff see only their own sales
and receive `landingPrice: null` in supported read responses.

## 4. Responses, errors, and request handling

Most operations return an envelope:

```json
{"success": true, "data": {}}
```

Exceptions:

| Operation | Success response |
|---|---|
| Signup, login, current session | `{ "user": {...}, "store": {...} }` (store can be null) |
| Signout | HTTP 204; no body |
| Health | `{ "ok": true }` |
| Record sale | `{ "success": true, "message": "...", "remaining_quantity": 1, "opened_box": false }` |

Typical errors: `{"success":false,"error":"...","message":"..."}`.
Unhandled errors also include `requestId`. Messages can be Uzbek or English;
do not branch on their exact text. Handle HTTP status and structured flags instead.

| Status | Client behavior |
|---|---|
| 400 | Show validation/business-rule error; retain the form |
| 401 | Application login required or invalid credentials; documentation Basic auth is separate |
| 403 | Account lacks required role/store access |
| 404 | Missing resource, unavailable stock, unknown path, or disabled documentation |
| 409 | Duplicate signup, cancellation conflict, or sale requiring box opening |
| 413 | JSON body or decoded image too large |
| 500 | Unexpected backend/database failure; retain requestId if supplied |
| 503 | Health endpoint cannot reach the database |

Special sale 409 responses have `requiresBoxOpen: true` and may omit `error`.
The entire JSON request limit is 25 MB; each decoded image must be nonempty and
at most 5 MiB. There is no idempotency-key support. Do not automatically retry
mutating requests after a network timeout: the first request may have committed.
Disable repeated submissions while a request is pending and refetch state afterward.

## 5. Shared data models

### Session

```json
{
  "user": {"id": 7, "fname": "Test", "lname": "Owner", "phoneNumber": "+998901234567", "role": "seller"},
  "store": {"id": 2, "storeName": "My Store", "storeRole": "owner", "storeImage": null}
}
```

### Product and variant

A product is identified by `id` and article number `artNo`. A variant adds
`variantId`, colour, material, prices, and store-specific inventory. The product
list has one item per variant, so several items may share `id`. Use `variantId`
as the UI list key and pass it for edits that accept it. Product master details
can be shared across stores; do not infer that every product field is tenant-local.

Representative product (inventory array abbreviated):

```json
{
  "id": 1, "variantId": 3, "artNo": "SW-001", "name": "Summer shoe",
  "type": "Tufli", "seasons": ["Summer"], "colour": "Black", "material": "Leather",
  "price": 200000, "landingPrice": 150000, "quantity": 4,
  "inventory": [{"size": 38, "quantity": 4}],
  "boxStock": [{"id": 8, "sizeRange": "38,39x2,40", "quantity": 2}],
  "images": [{"id": 5, "path": "/uploads/example.png"}],
  "stockAdditions": [{"id": 12, "stockType": "pair", "size": 38, "sizeRange": "", "quantity": 4, "addedAt": "2026-10-05 09:00:00", "isCancelled": false, "addedBy": "Test Owner"}],
  "createdAt": "2026-10-05 09:00:00", "updatedAt": "2026-10-05 09:00:00"
}
```

Actual inventory read responses contain all sizes 33–44, with zeroes for missing
sizes. `quantity` is loose-pair stock, not boxes or total pairs inside boxes.
`boxStock` includes positive-quantity unopened box rows. `stockAdditions` includes
only the latest 12 additions for that variant/store, including cancelled records.
Extra internal fields can appear; ignore fields your app does not need.

Write size values as strings (`"38"`); read inventory sizes are numbers. Size-range
strings support comma-separated sizes and multiplicities, e.g. `38,39x2,40`.
Price responses are generally numbers; tolerate numeric strings in older deployments.
Dates from MySQL can be strings without a timezone; do not assume they are UTC.

### Product write body

```json
{
  "artNo": "SW-001", "name": "Summer shoe", "type": "Tufli",
  "seasons": ["Summer"], "colour": "Black", "material": "Leather",
  "price": 200000, "landingPrice": 150000,
  "inventory": [{"size": "38", "quantity": 4}],
  "boxQuantity": 0, "images": [], "price_unit": "units"
}
```

Always provide article number, type, at least one supported season, colour, material,
and both prices. Name is optional and defaults to the article number on creation.
Prices must be nonnegative. Send whole monetary amounts for product/price writes:
the current parser removes dots, so `12.50` would be interpreted as `1250`.
Do not use decimal product-price examples. Sales use a separate decimal parser.
`price_unit="thousands"` multiplies monetary inputs by 1000; omit it or use `units`
when sending full amounts. No currency code is stored in this contract.

`boxQuantity` is a nonnegative integer. When positive, inventory describes each
box's contents and at least one positive size quantity is required. Otherwise it
describes loose pairs. Aliases `box_quantity` and `priceUnit` exist, but use the
canonical names above. Invalid inventory rows may be filtered instead of rejected;
validate size and nonnegative integer quantity in the client.

## 6. Endpoint reference

Unless stated otherwise, successful responses use HTTP 200 and the `success/data`
envelope. Every protected operation can return 401/403, and unexpected failures can
return 500. Empty-body operations require no JSON payload.

### POST /api/auth/signup

**Access:** Public. **Success:** 201, Session (no envelope), plus session cookie.

```json
{"fname":"Test","lname":"Owner","phoneNumber":"+998901234567","password":"choose-a-strong-password","storeName":"My Store"}
```

All five fields required. Trimmed names: 1–20 characters each; storeName: 1–50.
Phone: `+` followed by 7–14 digits, first digit nonzero, no spaces. Password:
at least 8 characters, maximum 72 UTF-8 bytes. A non-ASCII password can reach the
byte limit before the character limit. Returns 400 for invalid input, 409 for an
existing phone. User, new store, and owner membership are created transactionally.
Signup signs the user in; there is no email/SMS verification step.

### POST /api/auth/login

**Access:** Public. **Success:** 200, Session plus session cookie.

```json
{"phoneNumber":"+998901234567","password":"choose-a-strong-password"}
```

Use the same phone formatting used at signup. The login validator accepts some
legacy phone formats but does not canonicalize them for lookup. Invalid user and
wrong password both return 401. The response never contains a password hash.

### GET /api/auth/me

**Access:** Session. No body/query. Returns Session without an envelope. A valid
user can have `store: null`; show an access/setup state instead of crashing. A
missing, invalid, or expired session returns 401.

### POST /api/auth/signout

**Access:** Public. No body. Returns 204 and clears the session cookie. Clear local
user/store/query state without attempting to parse a JSON response.

### GET /api/health

**Access:** Public. No body/query. Returns `{"ok":true}` or HTTP 503 with
`{"ok":false,"message":"Database unavailable"}`. This is connectivity health,
not proof that every endpoint or migration operation succeeds.

### GET /api/meta

**Access:** Member. No body/query. Returns data containing:

```json
{
  "types": ["Basanochka","Tapochka","Tufli","Makasima","Skechers","Etik","Krasovka","Baletka"],
  "shoeTypes": ["Basanochka","Tapochka","Tufli","Makasima","Skechers","Etik","Krasovka","Baletka"],
  "seasons": ["Summer","Autumn","Winter","Spring"],
  "sizes": ["33","34","35","36","37","38","39","40","41","42","43","44"],
  "colours": ["Black"], "materials": ["Leather"]
}
```

Colours/materials are database lookup suggestions and can be empty. Product writes
can create new colours/materials. Fetch metadata for forms rather than inventing enums.

### GET /api/store

**Access:** Member. Returns the current Store in `data`; 404 if it cannot be found.
No store ID parameter or store-list API exists.

### PUT /api/store

**Access:** Manager. Returns updated Store in `data`.

```json
{"storeName":"Updated Store","storeImage":{"name":"store.png","type":"image/png","data":"BASE64_BYTES"}}
```

Only `storeName` is required (1–50 characters). Optional `storeImage` accepts inline
base64 image data and MIME type. Optional `storeImagePath` can reference an existing
path. An omitted/empty path retains the old image; this endpoint has no explicit
image-clear operation. Do not send a temporary-image `tempId` as a storeImage and
expect promotion; that flow is supported for product images.

### GET /api/products

**Access:** Member. Returns `data: Product[]`, one row per variant in the current
store, newest product/variant updates first. Includes zero-stock variants. No
pagination, search, sort, or filter query parameters are implemented. Filter the
loaded list locally for a small app; backend pagination needs a separate feature.

### GET /api/products/match

**Access:** Member. Query: `artNo`, `colour`, `material`.
Example: `/api/products/match?artNo=SW-001&colour=Black&material=Leather`.
Returns `data: []` or an array containing a matching full Product. Missing any
filter returns an empty array. Use URLSearchParams for escaping query values.

### GET /api/products/lookup

**Access:** Member. Query: `artNo`. Missing/unmatched article returns `data: null`.
Successful data:

```json
{
  "product": {"id":1,"artNo":"SW-001","name":"Summer shoe","type":"Tufli","seasons":["Summer"],"landingPrice":150000,"price":200000},
  "colours": ["Black"], "materials": ["Leather"],
  "variants": [{"productId":1,"variantId":3,"colour":"Black","material":"Leather","quantity":4}]
}
```

This is a lookup summary, not a full Product. Top-level product prices come from
the first selected variant, not a price range or guaranteed price for every variant.

### GET /api/products/{id}

**Access:** Member. Numeric product ID. Returns a full Product or 404. This endpoint
does not accept a variant selector. For a particular variant, use the products
list or matching endpoint; do not assume GET by product ID selects the row you edited.

### POST /api/products

**Access:** Manager. Body: Product write body above. Returns a Product in `data`.
Creates a product/variant (201), or adds stock to an existing article/colour/material
variant (200 with `inventoryIncremented: true`). A matching variant's selling and
landing prices are updated. This endpoint is therefore not safe to retry blindly.
Positive `boxQuantity` adds unopened boxes using inventory as each box's contents;
otherwise inventory quantities add loose pairs. New additions are recorded in history.
Inline images or temporary image IDs are appended. Validation errors return 400.

### PUT /api/products/{id}

**Access:** Manager. Body: full Product write body plus optional `variantId`.
Always send the intended variant ID. When absent, an editable variant is chosen by
recent update/create time. Returns updated Product; 404 for unavailable variant/product.
Updates article/name/type/seasons, colour/material, and replaces the image set.
Although the shared validator accepts prices and inventory, this route does **not**
update prices or stock: use the dedicated endpoints below. Preserve existing images
by sending their `id`; omitting them removes them. `images: []` removes all images
of the selected variant. Do not use this endpoint as a partial PATCH.

### DELETE /api/products/{id}

**Access:** Manager. No body. Returns `data: {"id":1}`.
**Current implementation clears loose inventory rows for all variants of this
product in the current store. It does not delete the product, variants, images,
unopened boxes, or sale history.** With no loose inventory rows to remove, it returns
404 even when the product exists. Label the UI action accordingly; a true catalogue
delete requires a backend change. Refetch products after the operation.

### POST /api/products/prices

**Access:** Manager.

```json
{"artNo":"SW-001","sellingPrice":220000,"landingPriceUpdate":160000,"price_unit":"units"}
```

Require artNo and at least one nonblank price. Both must be nonnegative. Updates
all matching article variants within the current store, not just a selected variant.
Returns `data: {artNo, updatedVariants, lookup}` where lookup uses the lookup shape
above. 400 for invalid/no prices; 404 when no variants match. Legacy aliases:
`art_no`, `selling_price`, `landing_price_update`, `priceUnit`.

### PUT /api/products/{id}/pair-inventory

**Access:** Manager.

```json
{"variantId":3,"inventory":[{"size":"38","quantity":4},{"size":"39","quantity":2}]}
```

Replaces all loose-pair quantities for the selected variant/store; omitted sizes
become zero. Empty/missing inventory can clear stock. Send a complete, validated
inventory array. Does not replace unopened boxes. Returns updated Product; 404 for
unavailable product/variant. This direct stock correction does not create additions
history like POST /api/products does.

### PUT /api/products/{id}/box-stock

**Access:** Manager.

```json
{"variantId":3,"boxes":[{"id":8,"sizeRange":"38,39x2,40","quantity":2},{"sizeRange":"40,41","quantity":1}]}
```

Replaces the active box-stock set. Existing IDs update rows; entries without ID add
stock. Existing active rows omitted from the array are set to zero. Empty/missing
boxes can clear all unopened boxes. Quantity is a nonnegative integer; sizeRange
must be valid even when submitting a zero quantity for an existing row. Returns
updated Product. Invalid quantity/range: 400; unavailable variant/box: 404. This is
a stock correction and does not record additions history.

### POST /api/box-stock/{id}/open

**Access:** Manager. Path ID is a boxStock row ID, not product ID. No body.
Opens exactly one box and transfers all its contents into loose-pair inventory.
Returns `data: {opened, product}`; opened contains `productVariantId`, `productId`,
`remainingQuantity` (boxes), and `inventory` (the transferred size quantities).
Invalid/empty box: 400; missing box: 404. Repeated requests open additional boxes.

### POST /api/stock-additions/{id}/cancel

**Access:** Manager. ID comes from Product.stockAdditions. No body. Removes the
quantity previously added and marks that history record cancelled. This subtracts
stock, unlike sale cancellation. Insufficient current stock or already cancelled:
409; missing record: 404; invalid ID: 400.
Returns `data: {addition: {id, isCancelled: true, restoredQuantity}, product}`.
Despite its name, `restoredQuantity` here reports the amount removed.

### POST /api/inventory/sold

**Access:** Member. Records a sale and subtracts stock. Uses snake_case fields.

Pair example:

```json
{"sale_type":"pair","art_no":"SW-001","colour_name":"Black","material_type":"Leather","size":"38","sold_price":200000,"quantity":1,"open_box_if_needed":false,"price_unit":"units"}
```

Require article, colour, material, supported size, and nonnegative sold_price.
Quantity defaults to 1 and must be a positive integer. `sold_price` is per pair.
Each pair sold creates its own sale-history row, even when quantity is greater than 1.

Box example:

```json
{"sale_type":"box","art_no":"SW-001","colour_name":"Black","material_type":"Leather","box_stock_id":8,"pair_price":200000,"box_price":800000,"quantity":1}
```

Require article, colour, material, nonnegative pair_price and box_price (sold_price
can substitute for box_price). `box_price` is the price per entire box; quantity
counts boxes. `pair_price` is validated but the persisted box sale uses box_price;
do not assume the backend checks price consistency. Supply box_stock_id to select
the intended size range. Insufficient unopened boxes returns 400.

Success (no data envelope):

```json
{"success":true,"message":"...","remaining_quantity":3,"opened_box":false}
```

remaining_quantity counts loose pairs of the selected size or unopened boxes,
depending on sale_type. Pair-sale opened_box currently reflects the request's
open_box_if_needed flag; refresh inventory instead of using it as a precise audit.

If pairs are insufficient but a matching unopened box exists, the server returns
409 without committing a sale:

```json
{"success":false,"requiresBoxOpen":true,"message":"...","boxStock":{"id":8,"quantity":2,"sizeRange":"38,39x2,40"}}
```

Show a confirmation dialog. If accepted, resubmit the same sale with
`open_box_if_needed: true`. The server opens one box transactionally and attempts
the sale; if still insufficient, it returns 400 and rolls back. Missing product or
available stock can return 404. Staff can use this sale-confirmation flow even
though standalone box opening is manager-only.

### GET /api/sold-products

**Access:** Member. Optional `date=YYYY-MM-DD`; defaults to the database's current
date, not necessarily the browser's local date. Invalid date: 400.
Returns `data: {date, viewer: {canViewLandingPrice}, items: Sale[]}` ordered newest first.
No pagination or date-range parameter. Manager access sees all store sales; staff
see their own. Cancelled sales remain present; exclude isCancelled rows from totals.

Sale fields: `id` (`pair-123` or `box-456`), `saleType`, `size`, `quantity`,
`soldPrice`, `landingPrice`, `soldAt`, `isCancelled`, `artNo`, `name`, `type`,
`colour`, `material`, `soldBy`, `imagePath` (nullable).
Pair size can be numeric/string and box size is a size-range string.
For a pair row, quantity is 1 and soldPrice is the pair price. For a box row,
soldPrice is the total for all boxes in that row, but landingPrice is per box.
For manager profit calculations on boxes: soldPrice minus landingPrice times
quantity. Do not multiply box soldPrice by quantity again. Hidden landingPrice is
null, not zero; do not show fabricated profit for staff.

### POST /api/sold-products/{id}/cancel

**Access:** Manager. Full string sale ID required: e.g. `pair-123`, `box-456`.
No body. Restores the sold pair or boxes and marks the sale cancelled.
Returns `data: {id, isCancelled: true, restoredQuantity}`. Pair restoration is 1;
box restoration is the number of boxes originally sold. Malformed ID: 400; missing
sale: 404; already cancelled: 409. Refetch inventory and sales after success.

### POST /api/uploads/temp

**Access:** Manager. JSON, not multipart/FormData.

```json
{"image":{"name":"shoe.png","type":"image/png","data":"data:image/png;base64,REPLACE_WITH_REAL_BASE64"}}
```

Supports image/jpeg, image/png, image/webp, image/gif. Raw base64 is also accepted.
Returns 201 with `data: {tempId, path}`. Pass `{tempId}` inside a product write's
images array to promote the upload. Temporary files are eligible for cleanup after
six hours (cleanup runs at startup and hourly). Empty image: 400; oversized image:
413. Resolve relative paths against the API origin for display.

### DELETE /api/uploads/temp/{tempId}

**Access:** Manager. No body. Deletes a temporary image; returns
`data: {deleted: true}`. Encode tempId as one URL segment. Invalid filename: 400.
A syntactically valid already-missing file is treated as successfully deleted.

## 7. Other HTTP surfaces

| Surface | Behavior |
|---|---|
| GET /api/docs/ | Swagger UI and subordinate assets; Basic authentication; disabled => 404 |
| GET /api/openapi.json | OpenAPI JSON; same documentation Basic authentication |
| GET /uploads/{filename} | Public persisted image bytes; no application login |
| GET /uploads/temp/{tempId} | Public temporary image bytes while present |
| OPTIONS requests | CORS preflight handling; does not itself authenticate the API call |
| Unknown routes | JSON 404 |

Images are public by URL in the current implementation. There is no dedicated
private-download API. Product image retention/removal is managed through the
product PUT endpoint, not a permanent-image DELETE endpoint.

## 8. Minimal browser API client

Return the original body so the caller can handle differing response envelopes.
Preserve structured error payloads, especially requiresBoxOpen.

```ts
const API_ORIGIN = ""; // Same-origin deployment. Otherwise use the configured origin.

class ApiError extends Error {
  constructor(public status: number, public payload: any) {
    super(payload?.message ?? payload?.error ?? `HTTP ${status}`);
  }
}

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${API_ORIGIN}${path}`, {
    method,
    credentials: "include",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload: any;
  try { payload = text ? JSON.parse(text) : undefined; }
  catch { throw new ApiError(response.status, { message: "Unexpected non-JSON response" }); }
  if (!response.ok) throw new ApiError(response.status, payload);
  return payload as T;
}

// On application startup, handle 401 by showing the sign-in screen.
const session = await api<{ user: any; store: any }>("/api/auth/me");
const products = await api<{ success: true; data: any[] }>("/api/products");
await api<void>("/api/auth/signout", "POST");
```

Replace illustrative `any` types with the models in this guide/OpenAPI. A network
failure rejects fetch before an HTTP response exists; show a retry affordance for
reads and reconcile state before resubmitting mutations. Never treat every 409 as
a box confirmation: check `error.payload?.requiresBoxOpen === true`.

## 9. Suggested application workflows

1. **Onboarding:** signup form -> session/store state -> metadata and inventory.
2. **Returning user:** login -> session -> inventory. On reload use auth/me.
3. **Catalogue:** list by variant, local search, product detail, role-aware cost display.
4. **New stock:** lookup/match article -> upload images if needed -> POST products
   with pairs or boxes -> refetch products. This adds stock rather than replacing it.
5. **Edit:** PUT product details with all retained image IDs; use separate price,
   pair-inventory, and box-stock forms. Explain replacement semantics before saving.
6. **Checkout:** select article/variant/size or box -> record sale -> handle explicit
   box-opening confirmation -> refresh stock and the selected day's sales.
7. **Sales history:** date picker, cancelled-state display, manager-only cancel,
   role-aware totals with box pricing semantics above.
8. **Store settings:** manager-only store name/image editing.
9. **Signout:** clear server cookie then discard all cached store data.

Do not implement UI actions that presume endpoints for password reset/change,
SMS verification, staff invitations, membership management, store switching,
server-side search/pagination, payment processing, or a permanent catalogue delete.
Those APIs are not implemented. There is also no general stock-additions listing
endpoint beyond the latest additions embedded in each Product.

## 10. Handoff prompt for another AI agent

> Build a client for the Shoe Store backend using this guide and the repository's
> OpenAPI source. Implement signup/login, session restoration, role-aware inventory,
> stock entry/correction, sales with box-opening confirmation, sales history, image
> upload, and store settings. Use HTTP-only cookie authentication with credentials
> included and a compatible frontend hosting arrangement. Preserve differing response
> envelopes, product versus variant IDs, replacement semantics, and sale totals.
> Do not invent endpoints, bearer tokens, permissions, or data. Identify backend
> limitations before designing unsupported features. Use a disposable test account
> and its own store for end-to-end testing; do not alter existing business stock.

Acceptance checks: signup then auth/me works; session survives reload; signout returns
to login; staff see no manager controls/costs; product and variant IDs stay distinct;
pair and box mutations refresh correctly; a sale requiring a box prompts once;
cancelled sales are excluded from totals; image promotion and retained-image edits
work; missing/expired sessions and validation errors have usable UI states.
