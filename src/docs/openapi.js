// Keep this contract aligned with server.js; the route coverage test detects missing operations.
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const string = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const id = { type: 'integer', minimum: 1 };
const money = { type: 'number', minimum: 0 };
const array = items => ({ type: 'array', items });
const object = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) });
const size = { type: 'string', enum: Array.from({ length: 12 }, (_, i) => String(i + 33)) };
const envelope = data => object({ success: { type: 'boolean', enum: [true] }, data }, ['success', 'data']);
const response = (schema, description = 'Successful response') => ({ description, content: { 'application/json': { schema } } });
const body = (schema, example) => ({ required: true, content: { 'application/json': { schema, ...(example ? { example } : {}) } } });
const query = (name, schema = string, description) => ({ name, in: 'query', schema, ...(description ? { description } : {}) });
const param = (name = 'id', schema = id) => ({ name, in: 'path', required: true, schema });
const manager = 'Requires an active store membership and admin, owner, or manager access.';
const member = 'Requires an authenticated admin or seller with an active store membership.';

const schemas = {
  TelegramConnection: object({
    configured: { type: 'boolean' }, botUsername: { type: 'string', nullable: true },
    connection: { nullable: true, ...object({ chatId: string, username: { type: 'string', nullable: true }, title: string, autoPublish: { type: 'boolean' }, connectedAt: { type: 'string', nullable: true } }) },
    verification: { nullable: true, ...object({ status: { type: 'string', enum: ['pending', 'failed'] }, expiresAt: string, error: { type: 'string', nullable: true } }) },
  }),
  InstagramConnection: object({ configured: { type: 'boolean' }, accounts: array(object({ id, username: string,
    accountType: { type: 'string', nullable: true }, status: { type: 'string', enum: ['connected','expired','disconnected'] },
    connectedAt: string, expiresAt: { type: 'string', nullable: true }, autoPublish: { type: 'boolean' } })),
    authorization: { nullable: true, ...object({ status: string, error: { type: 'string', nullable: true }, expiresAt: string }) } }),
  InstagramPost: object({ id, accountId: id, username: string, productId: { ...id, nullable: true }, productName: string,
    imagePath: { type: 'string', nullable: true }, status: { type: 'string', enum: ['pending','processing','published','failed','cancelled'] },
    caption: string, scheduledAt: string, createdAt: string, publishedAt: { type: 'string', nullable: true }, retryCount: integer,
    uncertain: { type: 'boolean' }, externalPostId: { type: 'string', nullable: true }, permalink: { type: 'string', nullable: true }, errorMessage: { type: 'string', nullable: true } }),
  SocialPublication: object({
    id, productId: { ...id, nullable: true }, productName: string, imagePath: { type: 'string', nullable: true },
    platform: { type: 'string', enum: ['telegram', 'instagram'] }, status: { type: 'string', enum: ['pending', 'processing', 'published', 'failed'] },
    createdAt: string, publishedAt: { type: 'string', nullable: true }, errorMessage: { type: 'string', nullable: true },
    retryCount: integer, uncertain: { type: 'boolean' }, externalPostId: { type: 'string', nullable: true },
    editStatus: { type: 'string', nullable: true, enum: ['pending', 'processing', 'synced', 'warning', 'failed'] },
    editError: { type: 'string', nullable: true }, editedAt: { type: 'string', nullable: true }, editRetryCount: integer,
  }),
  TelegramOrderItem: object({ orderId: id, productId: id, variantId: id, artNo: string, name: string, colour: string, material: string, size, quantity: integer, unitPrice: money, lineTotal: money, imagePath: { type: 'string', nullable: true } }),
  TelegramOrder: object({ id, customerName: string, phoneNumber: string, latitude: { type: 'number', minimum: -90, maximum: 90 }, longitude: { type: 'number', minimum: -180, maximum: 180 }, deliveryMethod: { type: 'string', enum: ['yandex','uzpost'], nullable: true }, deliveryAddress: { type: 'string', nullable: true }, uzpostBranchIndex: { type: 'string', nullable: true }, uzpostBranchName: { type: 'string', nullable: true }, uzpostBranchAddress: { type: 'string', nullable: true }, status: { type: 'string', enum: ['pending','confirmed','rejected'] }, total: money, handledBy: { ...id, nullable: true }, handledAt: { type: 'string', nullable: true }, createdAt: string, items: array(ref('TelegramOrderItem')) }),
  MiniAppVariant: object({ variantId: id, colour: string, material: string, price: money, sizes: array(object({ size, quantity: integer })) }),
  MiniAppProduct: object({ jobId: id, productId: id, artNo: string, name: string, type: string, images: array(string), variants: array(ref('MiniAppVariant')) }),
  MiniAppDraft: object({ token: string, status: string, storeName: string, customerName: string, phoneNumber: string, activeJobId: id,
    delivery: { type: 'object', nullable: true, properties: { method: { type: 'string', enum: ['yandex','uzpost'] }, address: string, latitude: { type: 'number', nullable: true }, longitude: { type: 'number', nullable: true }, branchIndex: { type: 'string', nullable: true }, branchName: { type: 'string', nullable: true }, branchAddress: { type: 'string', nullable: true } } },
    items: array(object({ id, sourceJobId: id, productId: id, variantId: id, artNo: string, name: string, colour: string, material: string, size, quantity: integer, unitPrice: money })),
    products: array(ref('MiniAppProduct')) }),
  Error: object({ success: { type: 'boolean', enum: [false] }, error: string, message: string }),
  User: object({ id, fname: string, lname: string, email: { type: 'string', format: 'email', nullable: true }, emailVerifiedAt: { type: 'string', nullable: true }, phoneNumber: { type: 'string', nullable: true }, role: string }),
  Store: object({ id, storeName: string, storeRole: { type: 'string', enum: ['owner', 'manager', 'seller'] }, storeImage: { type: 'string', nullable: true }, description: { type: 'string', nullable: true }, telegramName: { type: 'string', nullable: true }, telegramLink: { type: 'string', nullable: true }, telegramId: { type: 'string', nullable: true }, instagram: { type: 'string', nullable: true } }),
  Session: object({ user: ref('User'), store: { type: 'object', nullable: true, properties: { id, storeName: string, storeRole: string, storeImage: { type: 'string', nullable: true } } } }),
  Image: object({ id, name: string, type: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] }, data: { type: 'string', description: 'Base64 image bytes or a data URL.' }, tempId: string, path: string }),
  InventoryRow: object({ size, quantity: integer }, ['size', 'quantity']),
  Box: object({ id, sizeRange: { type: 'string', example: '36,37x2,38', description: 'Comma-separated sizes with optional multiplicity (37x2).' }, quantity: integer }, ['sizeRange', 'quantity']),
  ProductInput: object({
    artNo: { type: 'string', minLength: 1 }, name: string,
    type: { type: 'string', enum: ['Basanochka', 'Tapochka', 'Tufli', 'Makasima', 'Skechers', 'Etik', 'Krasovka', 'Baletka'] },
    seasons: { ...array({ type: 'string', enum: ['Summer', 'Autumn', 'Winter', 'Spring'] }), minItems: 1 },
    price: money, landingPrice: money, colour: { type: 'string', minLength: 1 }, material: { type: 'string', minLength: 1 },
    price_unit: { type: 'string', enum: ['units', 'thousands'], default: 'units', description: 'thousands multiplies price inputs by 1000.' },
    inventory: array(ref('InventoryRow')), boxQuantity: { ...integer, default: 0, description: 'When positive, inventory describes the contents of each unopened box.' },
    images: array(ref('Image')), variantId: id,
  }, ['artNo', 'type', 'seasons', 'price', 'landingPrice', 'colour', 'material']),
  Product: object({ id, variantId: id, artNo: string, name: string, type: string, seasons: array(string), colour: string, material: string,
    price: { oneOf: [{ type: 'number' }, string] }, landingPrice: { oneOf: [{ type: 'number', nullable: true }, string], description: 'Decimal value; hidden from sellers.' },
    quantity: integer, inventory: array(object({ size: id, quantity: integer })), boxStock: array(ref('Box')), images: array(ref('Image')),
    stockAdditions: array(object({ id, stockType: string, sizeRange: string, quantity: integer, isCancelled: { type: 'boolean' } })),
  }),
  ProductSuggestion: object({
    id, variantId: id, artNo: string, name: string, type: string, seasons: array(string), colour: string, material: string,
    price: money, landingPrice: { ...money, nullable: true, description: 'Null for sellers.' },
    primaryImagePath: { type: 'string', nullable: true },
  }, ['id', 'variantId', 'artNo', 'name', 'type', 'seasons', 'colour', 'material', 'price', 'landingPrice', 'primaryImagePath']),
  PriceUpdate: { ...object({ artNo: string, landingPriceUpdate: money, sellingPrice: money, price_unit: { type: 'string', enum: ['units', 'thousands'] } }, ['artNo']),
    anyOf: [{ required: ['landingPriceUpdate'] }, { required: ['sellingPrice'] }] },
  SaleInput: object({
    sale_type: { type: 'string', enum: ['pair', 'box'], default: 'pair' }, art_no: string, colour_name: string, material_type: string,
    size, sold_price: money, pair_price: money, box_price: money, box_stock_id: id,
    quantity: { ...id, default: 1 }, open_box_if_needed: { type: 'boolean', default: false },
    price_unit: { type: 'string', enum: ['units', 'thousands'], default: 'units' },
  }, ['art_no', 'colour_name', 'material_type']),
  SaleResult: object({ success: { type: 'boolean' }, message: string, remaining_quantity: integer, opened_box: { type: 'boolean' } }),
  DailySale: object({
    id: { type: 'string', pattern: '^(pair|box)-[0-9]+$' }, saleType: { type: 'string', enum: ['pair', 'box'] },
    size: string, quantity: integer, soldPrice: money,
    landingPrice: { ...money, nullable: true, description: 'Null for sellers. Box values are total landed cost for the sold quantity.' },
    soldAt: { type: 'string', example: '2026-10-17 14:35:00' }, isCancelled: { type: 'boolean' },
    artNo: string, name: string, type: string, colour: string, material: string, soldBy: string,
    imagePath: { type: 'string', nullable: true },
  }, ['id', 'saleType', 'size', 'quantity', 'soldPrice', 'landingPrice', 'soldAt', 'isCancelled', 'artNo', 'name', 'colour', 'material', 'soldBy', 'imagePath']),
  DailySalesData: object({
    date: { type: 'string', format: 'date' },
    viewer: object({ canViewLandingPrice: { type: 'boolean' } }, ['canViewLandingPrice']),
    items: array(ref('DailySale')),
  }, ['date', 'viewer', 'items']),
  Cancellation: object({ id: string, isCancelled: { type: 'boolean' }, restoredQuantity: integer }),
  VerificationAccepted: object({ accepted: { type: 'boolean', enum: [true] } }, ['accepted']),
  ChallengeStarted: object({ challengeId: { type: 'string', format: 'uuid' }, expiresAt: { type: 'string', format: 'date-time' } }, ['challengeId', 'expiresAt']),
  VerificationCode: object({ challengeId: { type: 'string', format: 'uuid' }, code: { type: 'string', pattern: '^[0-9]{6}$' } }, ['challengeId', 'code']),
  StoreMember: object({ userId: id, fname: string, lname: string, phoneNumber: string, email: { type: 'string', nullable: true }, role: { type: 'string', enum: ['owner', 'manager', 'seller'] }, joinedAt: string }),
  StoreInvitation: object({ id, role: { type: 'string', enum: ['manager', 'seller'] }, storeId: id, storeName: string, createdAt: string }),
  JoinRequest: object({ id, userId: id, fname: string, lname: string, phoneNumber: string, requestedAt: string }),
};

const paths = {};
function add(method, path, operationId, tag, summary, options = {}) {
  const { schema = envelope({ type: 'object' }), status = 200, public: isPublic = false, ...details } = options;
  const responses = {
    [status]: status === 204 ? { description: 'Signed out; session cookie cleared.' } : response(schema),
    400: response(ref('Error'), 'Invalid request'),
    ...(!isPublic ? { 401: response(ref('Error'), 'Login required'), 403: response(ref('Error'), 'Insufficient store permissions') } : {}),
    404: response(ref('Error'), 'Resource not found'),
    409: response(ref('Error'), 'State conflict'),
    429: response(ref('Error'), 'Rate limit exceeded'),
    500: response(ref('Error'), 'Internal server error'),
    503: response(ref('Error'), 'Service unavailable'),
  };
  paths[path] ||= {};
  paths[path][method] = { operationId, tags: [tag], summary, ...(isPublic ? { security: [] } : {}), responses, ...details };
}

add('post', '/api/auth/signup', 'legacySignup', 'Authentication', 'Retired direct signup endpoint', { public: true, status: 410, schema: ref('Error') });
const signupFields = object({ fname: { type: 'string', minLength: 1, maxLength: 20 }, lname: { type: 'string', minLength: 1, maxLength: 20 }, email: { type: 'string', format: 'email' }, phoneNumber: { type: 'string', pattern: '^\\+[1-9][0-9]{6,13}$', nullable: true }, password: { type: 'string', format: 'password', minLength: 8, maxLength: 72 }, passwordConfirmation: { type: 'string', format: 'password' } }, ['fname', 'lname', 'email', 'password', 'passwordConfirmation']);
add('post', '/api/auth/signup/start', 'startSignup', 'Authentication', 'Send the signup email code', { public: true, status: 202, schema: ref('ChallengeStarted'), requestBody: body(signupFields) });
add('post', '/api/auth/signup/verify', 'verifySignup', 'Authentication', 'Verify signup and create the account', { public: true, status: 201, schema: ref('Session'), requestBody: body(ref('VerificationCode')) });
add('post', '/api/auth/verification/resend', 'resendVerification', 'Authentication', 'Resend an active verification code', { public: true, status: 202, schema: ref('ChallengeStarted'), requestBody: body(object({ challengeId: { type: 'string', format: 'uuid' } }, ['challengeId'])) });
add('post', '/api/auth/password-reset/start', 'startPasswordReset', 'Authentication', 'Send a password reset code when the email exists', { public: true, status: 202, schema: ref('VerificationAccepted'), requestBody: body(object({ email: { type: 'string', format: 'email' } }, ['email'])) });
add('post', '/api/auth/password-reset/verify', 'verifyPasswordReset', 'Authentication', 'Exchange a reset code for a short-lived token', { public: true, schema: object({ resetToken: string }, ['resetToken']), requestBody: body(ref('VerificationCode')) });
add('post', '/api/auth/password-reset/complete', 'completePasswordReset', 'Authentication', 'Set a new password and revoke all sessions', { public: true, status: 204, requestBody: body(object({ resetToken: string, password: { type: 'string', format: 'password' }, passwordConfirmation: { type: 'string', format: 'password' } }, ['resetToken', 'password', 'passwordConfirmation'])) });
add('post', '/api/auth/email/start', 'startEmailAttachment', 'Authentication', 'Send a code to attach an email to the account', { status: 202, schema: ref('VerificationAccepted'), requestBody: body(object({ email: { type: 'string', format: 'email' } }, ['email'])) });
add('post', '/api/auth/email/verify', 'verifyEmailAttachment', 'Authentication', 'Verify and attach the account email', { schema: object({ email: { type: 'string', format: 'email' }, verified: { type: 'boolean', enum: [true] } }), requestBody: body(ref('VerificationCode')) });
add('post', '/api/auth/signout-all', 'signoutAll', 'Authentication', 'Revoke every session for this account', { status: 204 });

add('post', '/api/auth/login', 'login', 'Authentication', 'Sign in with an existing account', {
  public: true, schema: ref('Session'),
  description: 'Execute this first. The browser stores the HTTP-only session cookie and sends it on subsequent Try it out requests. Sign in with the verified email address and password for your application account.',
  requestBody: body(object({ email: { type: 'string', format: 'email', example: 'owner@example.com' }, password: { type: 'string', format: 'password', maxLength: 1024 } }, ['email', 'password']), { email: 'owner@example.com', password: 'your-account-password' }),
});
paths['/api/auth/login'].post.responses[401] = response(ref('Error'), 'Invalid email or password');
add('patch', '/api/auth/phone', 'setPhoneNumber', 'Authentication', 'Add or update the current account phone number', { requestBody: body(object({ phoneNumber: { type: 'string', pattern: '^\\+[1-9][0-9]{6,13}$' } }, ['phoneNumber'])), schema: envelope(object({ phoneNumber: string }, ['phoneNumber'])) });
paths['/api/auth/login'].post.responses[200].headers = { 'Set-Cookie': { description: 'HTTP-only session cookie managed by the browser.', schema: string } };
add('get', '/api/auth/me', 'currentSession', 'Authentication', 'Read your current user and store', { schema: ref('Session') });
add('post', '/api/auth/signout', 'signout', 'Authentication', 'Clear the session cookie', { public: true, status: 204 });
add('get', '/api/auth/store-invitations', 'listMyStoreInvitations', 'Store access', 'List the current user pending invitations', { schema: envelope(array(ref('StoreInvitation'))) });
add('post', '/api/auth/store-invitations/{id}/accept', 'acceptStoreInvitation', 'Store access', 'Accept a pending invitation', { parameters: [param()], schema: envelope(object({ accepted: { type: 'boolean' }, storeId: id, store: ref('Store') })) });
add('post', '/api/auth/store-invitations/{id}/reject', 'rejectStoreInvitation', 'Store access', 'Reject a pending invitation', { parameters: [param()], schema: envelope(object({ accepted: { type: 'boolean', enum: [false] } })) });
add('get', '/api/health', 'health', 'System', 'Check database connectivity', { public: true, schema: object({ ok: { type: 'boolean' } }) });
add('get', '/api/integrations/telegram', 'telegramConnectionStatus', 'Integrations', 'Read the store Telegram connection', { description: 'Owner only.', schema: envelope(ref('TelegramConnection')) });
add('post', '/api/integrations/telegram/connect', 'telegramConnectionStart', 'Integrations', 'Verify a channel and generate a one-time Telegram bot link', {
  description: 'Owner only. Open the returned link from a Telegram account that administers the channel.', status: 201,
  requestBody: body(object({ channel: string }, ['channel']), { channel: '@example_store' }),
  schema: envelope(object({ verificationUrl: string, expiresAt: string })),
});
add('patch', '/api/integrations/telegram', 'telegramAutoPublish', 'Integrations', 'Enable or disable publishing new products', {
  description: 'Owner only.', requestBody: body(object({ autoPublish: { type: 'boolean' } }, ['autoPublish'])), schema: envelope(ref('TelegramConnection')),
});
add('delete', '/api/integrations/telegram', 'telegramDisconnect', 'Integrations', 'Disconnect the store Telegram channel', { description: 'Owner only.', schema: envelope(ref('TelegramConnection')) });
add('get', '/api/integrations/telegram/jobs', 'telegramPublishingHistory', 'Integrations', 'Read recent store publications', { description: 'Owner only.', schema: envelope(object({ items: array(ref('SocialPublication')) })) });
add('post', '/api/integrations/telegram/jobs/{id}/retry', 'telegramPublishingRetry', 'Integrations', 'Retry a failed publication', {
  description: 'Owner only. If delivery is uncertain, verify that the pending message is absent from the original channel before confirming retry.',
  parameters: [param()], requestBody: body(object({ confirmNotPublished: { type: 'boolean' } })), schema: envelope(object({ queued: { type: 'boolean' } })),
});
add('post', '/api/integrations/telegram/jobs/{id}/retry-edit', 'telegramEditRetry', 'Integrations', 'Retry a failed in-place Telegram edit', {
  description: 'Owner only. Keeps the original message IDs.', parameters: [param()], schema: envelope(object({ queued: { type: 'boolean' } })),
});
add('get', '/api/integrations/instagram', 'instagramStatus', 'Integrations', 'Read store Instagram publishing configuration', {
  description: 'Owner only. Credentials are never returned.', schema: envelope(ref('InstagramConnection'))
});
add('post', '/api/integrations/instagram/connect', 'instagramConnect', 'Integrations', 'Start Instagram Login authorization', {
  description: 'Owner only. The optional account ID is Ombor’s internal social account ID for reauthorization.', requestBody: body(object({ accountId: id })),
  schema: envelope(object({ authorizationUrl: string, expiresAt: string }))
});
add('get', '/api/integrations/instagram/callback', 'instagramCallback', 'Integrations', 'Instagram Login callback', {
  public: true, parameters: [query('state'), query('code'), query('error')], schema: string
});
for (const status of [200, 400]) paths['/api/integrations/instagram/callback'].get.responses[status] = { description: 'Return to the Ombor app', content: { 'text/html': { schema: string } } };
add('patch', '/api/integrations/instagram/accounts/{id}', 'instagramAutoPublish', 'Integrations', 'Set account automatic publishing', {
  parameters: [param()], requestBody: body(object({ autoPublish: { type: 'boolean' } }, ['autoPublish'])), schema: envelope(ref('InstagramConnection'))
});
add('delete', '/api/integrations/instagram/accounts/{id}', 'instagramDisconnect', 'Integrations', 'Disconnect an account and cancel its queued posts', {
  parameters: [param()], schema: envelope(ref('InstagramConnection'))
});
add('get', '/api/integrations/instagram/draft/{id}', 'instagramDraft', 'Integrations', 'Generate a product post draft', {
  parameters: [param()], schema: envelope(object({ productName: string, caption: string, photos: array(string), maxPhotos: integer, requestKey: { type: 'string', format: 'uuid' } }))
});
add('get', '/api/integrations/instagram/jobs', 'instagramHistory', 'Integrations', 'Read Instagram publishing history', {
  description: 'Owner only.', schema: envelope(object({ items: array(ref('InstagramPost')) }))
});
add('post', '/api/integrations/instagram/jobs', 'instagramCreatePost', 'Integrations', 'Publish or schedule an Instagram post', {
  status: 201, requestBody: body(object({ accountId: id, productId: id, requestKey: { type: 'string', format: 'uuid' },
    caption: { type: 'string', maxLength: 2200 }, photos: array(string), scheduledAt: { type: 'string', format: 'date-time', nullable: true } }, ['accountId','productId','requestKey','caption','photos'])), schema: envelope(object({ id }))
});
add('post', '/api/integrations/instagram/jobs/{id}/cancel', 'instagramCancelPost', 'Integrations', 'Cancel a queued Instagram post', {
  parameters: [param()], schema: envelope(object({ cancelled: { type: 'boolean' } }))
});
add('post', '/api/integrations/instagram/jobs/{id}/retry', 'instagramRetry', 'Integrations', 'Retry a failed Instagram publication', {
  description: 'Owner only. Verify uncertain delivery before retrying.', parameters: [param()], requestBody: body(object({ confirmNotPublished: { type: 'boolean' } })), schema: envelope(object({ queued: { type: 'boolean' } }))
});
paths['/api/health'].get.responses[503] = response(object({ ok: { type: 'boolean', enum: [false] }, message: string }), 'Database unavailable');
add('get', '/api/meta', 'metadata', 'System', 'List supported product attributes', {
  description: member, schema: envelope(object(Object.fromEntries(['types', 'shoeTypes', 'seasons', 'sizes', 'colours', 'materials'].map(key => [key, array(string)])))),
});
const storeSettings = object({ storeName: { type: 'string', minLength: 1, maxLength: 50 }, description: { type: 'string', nullable: true }, storeImagePath: { type: 'string', nullable: true }, telegramName: { type: 'string', nullable: true }, telegramLink: { type: 'string', nullable: true }, telegramId: { type: 'string', nullable: true }, instagram: { type: 'string', nullable: true } }, ['storeName']);
add('post', '/api/store', 'createStore', 'Store', 'Create the caller one store and owner membership', { status: 201, requestBody: body(storeSettings), schema: envelope(object({ store: ref('Store'), entryCode: { type: 'string', pattern: '^[A-F0-9]{10}$' } })) });
add('get', '/api/store', 'getStore', 'Store', 'Read the active store', { description: member, schema: envelope(ref('Store')) });
add('put', '/api/store', 'updateStore', 'Store', 'Update store settings', {
  description: 'Owner only.', schema: envelope(ref('Store')),
  requestBody: body(storeSettings, { storeName: 'My shoe store' }),
});
add('post', '/api/store/entry-code/regenerate', 'regenerateStoreEntryCode', 'Store access', 'Replace the store entry code', { description: 'Owner only. The plaintext code is returned once.', schema: envelope(object({ entryCode: { type: 'string', pattern: '^[A-F0-9]{10}$' } })) });
add('post', '/api/store/join-requests', 'requestStoreAccess', 'Store access', 'Request access using a store entry code', { status: 201, requestBody: body(object({ entryCode: string }, ['entryCode'])), schema: envelope(object({ id, storeId: id, status: string })) });
add('get', '/api/store/join-requests', 'listStoreJoinRequests', 'Store access', 'List pending store join requests', { description: manager, schema: envelope(array(ref('JoinRequest'))) });
add('post', '/api/store/join-requests/{id}/approve', 'approveStoreJoinRequest', 'Store access', 'Approve a join request with the selected role', { description: manager, parameters: [param()], requestBody: body(object({ role: { type: 'string', enum: ['manager', 'seller'] } }, ['role'])), schema: envelope(object({ approved: { type: 'boolean', enum: [true] }, role: string })) });
add('post', '/api/store/join-requests/{id}/reject', 'rejectStoreJoinRequest', 'Store access', 'Reject a join request', { description: manager, parameters: [param()], schema: envelope(object({ approved: { type: 'boolean', enum: [false] } })) });
add('post', '/api/store/invitations', 'inviteStoreUser', 'Store access', 'Invite an existing user by exact phone number', { description: manager, status: 201, requestBody: body(object({ phoneNumber: string, role: { type: 'string', enum: ['manager', 'seller'] } }, ['phoneNumber', 'role'])), schema: envelope(object({ id, role: string, status: string })) });
add('get', '/api/store/members', 'listStoreMembers', 'Store access', 'List store members', { description: manager, schema: envelope(array(ref('StoreMember'))) });
add('patch', '/api/store/members/{userId}', 'changeStoreMemberRole', 'Store access', 'Promote or demote a non-owner member', { description: 'Owner only.', parameters: [param('userId')], requestBody: body(object({ role: { type: 'string', enum: ['manager', 'seller'] } }, ['role'])), schema: envelope(object({ userId: id, role: string })) });
add('delete', '/api/store/members/{userId}', 'removeStoreMember', 'Store access', 'Remove a member according to the role hierarchy', { description: manager, parameters: [param('userId')], schema: envelope(object({ removed: { type: 'boolean' }, userId: id })) });
add('get', '/api/products', 'listProducts', 'Products', 'List product variants in the active store', { description: member, schema: envelope(array(ref('Product'))) });
add('get', '/api/products/suggestions', 'suggestProducts', 'Products', 'Suggest matching variants in the active store', {
  description: member + ' Results rank exact article number, article prefix, then other substring matches. Landing cost is null for sellers.',
  parameters: [
    { ...query('q', { type: 'string', minLength: 1, maxLength: 100 }, 'Case-insensitive article, name, colour, or material text.'), required: true },
    query('limit', { type: 'integer', minimum: 1, maximum: 20, default: 6 }),
  ],
  schema: envelope(object({ items: array(ref('ProductSuggestion')) }, ['items'])),
});
add('get', '/api/products/match', 'matchProducts', 'Products', 'Match article number, colour, and material', {
  description: member + ' Returns an empty array if any filter is missing or nothing matches.',
  parameters: ['artNo', 'colour', 'material'].map(name => query(name)), schema: envelope(array(ref('Product'))),
});
add('get', '/api/products/lookup', 'lookupProduct', 'Products', 'Look up article variants', {
  description: member, parameters: [query('artNo')], schema: envelope({ type: 'object', nullable: true, properties: { product: ref('Product'), colours: array(string), materials: array(string), variants: array({ type: 'object' }) } }),
});
const productExample = { artNo: 'SW-001', name: 'Summer shoe', type: 'Tufli', seasons: ['Summer'], price: 200000, landingPrice: 150000, colour: 'Black', material: 'Leather', inventory: [{ size: '38', quantity: 2 }], boxQuantity: 0, images: [] };
const { colour, material, variantId: _variantId, ...sharedProductProperties } = schemas.ProductInput.properties;
schemas.ProductBatchInput = object({
  ...sharedProductProperties,
  variants: { ...array(object({ colour, material }, ['colour', 'material'])), minItems: 1, maxItems: 50 },
}, ['artNo', 'type', 'seasons', 'price', 'landingPrice', 'variants']);
const productCreateResponse = envelope({ oneOf: [
  ref('Product'),
  object({ variants: array(ref('Product')) }, ['variants']),
] });
add('post', '/api/products', 'createProduct', 'Products', 'Create variants or add stock to matching variants', {
  description: manager + ' A batch applies the shared stock to every explicit colour/material pair in one transaction. Existing matching variants receive additional stock and updated prices. Returns 201 when any variant was created and 200 when all matched.',
  schema: productCreateResponse, status: 201,
  requestBody: body({ anyOf: [ref('ProductInput'), ref('ProductBatchInput')] }, productExample),
});
paths['/api/products'].post.responses[200] = response(productCreateResponse, 'Matching variants updated and inventory incremented');
add('get', '/api/products/{id}', 'getProduct', 'Products', 'Get a product in the active store', { description: member, parameters: [param()], schema: envelope(ref('Product')) });
add('put', '/api/products/{id}', 'updateProduct', 'Products', 'Update product details and images', {
  description: manager + ' Requires the full product payload. This operation updates details and seasons; use price and inventory endpoints to change prices or stock. When images is present its array order is authoritative and omitted entries are removed. Omitting images preserves current images. variantId selects a variant; if omitted the most recently updated variant is selected.',
  parameters: [param()], schema: envelope(ref('Product')), requestBody: body(ref('ProductInput'), productExample),
});
add('delete', '/api/products/{id}', 'deleteProduct', 'Products', 'Delete product variants belonging to the active store', { description: manager, parameters: [param()], schema: envelope(object({ id })) });
add('post', '/api/products/prices', 'updatePrices', 'Products', 'Update prices for all variants of an article in the store', {
  description: manager + ' Supply at least one of landingPriceUpdate or sellingPrice.',
  requestBody: body(ref('PriceUpdate'), { artNo: 'SW-001', sellingPrice: 220000 }),
  schema: envelope(object({ artNo: string, updatedVariants: integer, lookup: { type: 'object' } })),
});
add('put', '/api/products/{id}/pair-inventory', 'replacePairInventory', 'Inventory', 'Replace loose-pair inventory', {
  description: manager + ' Replaces all loose-pair quantities for the selected variant. Omitted sizes are removed.', parameters: [param()], schema: envelope(ref('Product')),
  requestBody: body(object({ variantId: id, inventory: array(ref('InventoryRow')) }, ['inventory']), { variantId: 1, inventory: [{ size: '38', quantity: 4 }] }),
});
add('put', '/api/products/{id}/box-stock', 'replaceBoxStock', 'Inventory', 'Replace unopened box stock', {
  description: manager + ' Existing box IDs omitted from boxes are zeroed. Supply an id to update a box row; omit id to add one.', parameters: [param()], schema: envelope(ref('Product')),
  requestBody: body(object({ variantId: id, boxes: array(ref('Box')) }, ['boxes']), { variantId: 1, boxes: [{ sizeRange: '36,37x2,38', quantity: 2 }] }),
});
add('post', '/api/box-stock/{id}/open', 'openBox', 'Inventory', 'Open one box and transfer its contents into loose-pair stock', {
  description: manager, parameters: [param()], schema: envelope(object({ opened: { type: 'object' }, product: ref('Product') })),
});
add('post', '/api/stock-additions/{id}/cancel', 'cancelStockAddition', 'Inventory', 'Cancel a stock addition and remove its remaining stock', {
  description: manager, parameters: [param()], schema: envelope(object({ addition: ref('Cancellation'), product: ref('Product') })),
});
add('post', '/api/inventory/sold', 'recordSale', 'Sales', 'Record a pair or box sale', {
  description: member + ' Pair sales require size and sold_price. Box sales require pair_price and box_price (or sold_price). quantity counts pairs or boxes respectively. open_box_if_needed permits opening a box for a pair sale.',
  schema: ref('SaleResult'), requestBody: { required: true, content: { 'application/json': { schema: ref('SaleInput'), examples: {
    pair: { summary: 'Sell one loose pair', value: { sale_type: 'pair', art_no: 'SW-001', colour_name: 'Black', material_type: 'Leather', size: '38', sold_price: 200000, quantity: 1 } },
    box: { summary: 'Sell one unopened box', value: { sale_type: 'box', art_no: 'SW-001', colour_name: 'Black', material_type: 'Leather', box_stock_id: 1, pair_price: 200000, box_price: 800000, quantity: 1 } },
  } } } },
});
add('get', '/api/sold-products', 'listSales', 'Sales', 'List sales for a date', {
  description: member + ' Defaults to the current date in APP_TIMEZONE. Staff see only their own sales; landing costs require manager access. Cancelled sales remain visible.', parameters: [query('date', { type: 'string', format: 'date' }, 'Exact YYYY-MM-DD local calendar date.')],
  schema: envelope(ref('DailySalesData')),
});
add('get', '/api/orders', 'listTelegramOrders', 'Orders', 'List Telegram customer orders for the active store', {
  description: member + ' Every store role can review orders. The response contains customer contact and delivery coordinates; do not expose it across stores.',
  parameters: [query('status', { type: 'string', enum: ['all','pending','confirmed','rejected'], default: 'all' })], schema: envelope(array(ref('TelegramOrder'))),
});
const miniAppIdentityHeader = [{ name: 'X-Telegram-Init-Data', in: 'header', required: true, schema: string, description: 'Raw Telegram.WebApp.initData. The backend validates its HMAC and age.' }];
add('post', '/api/telegram/miniapp/bootstrap', 'bootstrapTelegramMiniAppOrder', 'Telegram Mini App', 'Create or resume a store-scoped customer checkout from the signed Telegram start parameter', {
  public: true, status: 201, parameters: miniAppIdentityHeader, schema: envelope(ref('MiniAppDraft')),
});
add('get', '/api/telegram/miniapp/draft/{token}', 'getTelegramMiniAppDraft', 'Telegram Mini App', 'Read the signed Telegram user’s checkout draft', {
  public: true, parameters: [...miniAppIdentityHeader, param('token', string)], schema: envelope(ref('MiniAppDraft')),
});
add('get', '/api/telegram/miniapp/draft/{token}/contact', 'getTelegramMiniAppContactStatus', 'Telegram Mini App', 'Read the shared-contact status without reloading the product catalog', {
  public: true, parameters: [...miniAppIdentityHeader, param('token', string)], schema: envelope(object({ contactReady: { type: 'boolean' }, phoneNumber: string, customerName: string })),
});
add('post', '/api/telegram/miniapp/draft/{token}/items', 'addTelegramMiniAppOrderItem', 'Telegram Mini App', 'Add one available product variant and size to the seller-scoped cart', {
  public: true, status: 201, parameters: [...miniAppIdentityHeader, param('token', string)], requestBody: body(object({ jobId: id, variantId: id, size }, ['jobId','variantId','size'])), schema: envelope(ref('MiniAppDraft')),
});
add('delete', '/api/telegram/miniapp/draft/{token}/items/{itemId}', 'removeTelegramMiniAppOrderItem', 'Telegram Mini App', 'Remove one item belonging to the signed user’s draft', {
  public: true, parameters: [...miniAppIdentityHeader, param('token', string), param('itemId')], schema: envelope(ref('MiniAppDraft')),
});
add('post', '/api/telegram/miniapp/draft/{token}/contact', 'requestTelegramMiniAppContact', 'Telegram Mini App', 'Prepare the draft to receive the contact shared through Telegram.WebApp.requestContact', {
  public: true, status: 202, parameters: [...miniAppIdentityHeader, param('token', string)], schema: envelope(object({ awaitingContact: { type: 'boolean' } })),
});
add('put', '/api/telegram/miniapp/draft/{token}/delivery', 'setTelegramMiniAppDelivery', 'Telegram Mini App', 'Save a Yandex destination or an explicitly selected UzPost branch', {
  public: true, parameters: [...miniAppIdentityHeader, param('token', string)],
  requestBody: body(object({ method: { type: 'string', enum: ['yandex','uzpost'] }, latitude: { type: 'number' }, longitude: { type: 'number' }, address: string, branchIndex: string }, ['method'])), schema: envelope(ref('MiniAppDraft')),
});
add('post', '/api/telegram/miniapp/draft/{token}/submit', 'submitTelegramMiniAppOrder', 'Telegram Mini App', 'Create a pending seller-confirmation order after server-side stock and price validation; no payment is collected', {
  public: true, status: 201, parameters: [...miniAppIdentityHeader, param('token', string)], schema: envelope(object({ id, total: money, status: { type: 'string', enum: ['pending'] } })),
});
add('get', '/api/telegram/miniapp/uzpost/offices', 'listTelegramMiniAppUzpostOffices', 'Telegram Mini App', 'List cached UzPost branch indexes and map coordinates', {
  public: true, schema: envelope(array(object({ index: string, latitude: { type: 'number' }, longitude: { type: 'number' } }))),
});
add('get', '/api/telegram/miniapp/uzpost/offices/{index}', 'getTelegramMiniAppUzpostOffice', 'Telegram Mini App', 'Read a selected UzPost branch name and address', {
  public: true, parameters: [param('index', { type: 'string', pattern: '^\\d{5,6}$' })], schema: envelope(object({ index: string, latitude: { type: 'number' }, longitude: { type: 'number' }, name: string, address: string })),
});
add('patch', '/api/orders/{id}', 'resolveTelegramOrder', 'Orders', 'Confirm or reject a pending Telegram customer order', {
  description: member + ' Confirming atomically records pair sales and deducts stock after checking availability. Rejection leaves inventory unchanged and notifies the buyer.',
  parameters: [param()], requestBody: body(object({ status: { type: 'string', enum: ['confirmed','rejected'] } }, ['status']), { status: 'confirmed' }),
  schema: envelope(object({ id, status: { type: 'string', enum: ['confirmed','rejected'] } })),
});
add('post', '/api/sold-products/{id}/cancel', 'cancelSale', 'Sales', 'Cancel a sale and restore inventory', {
  description: manager, parameters: [param('id', { type: 'string', pattern: '^(pair|box)-[0-9]+$', example: 'pair-1' })], schema: envelope(ref('Cancellation')),
});
add('post', '/api/uploads/temp', 'uploadTemporaryImage', 'Uploads', 'Upload an image as JSON with base64 data', {
  description: manager, status: 201, schema: envelope(object({ tempId: string, path: string })),
  requestBody: body(object({ image: ref('Image') }, ['image']), { image: { name: 'shoe.png', type: 'image/png', data: 'data:image/png;base64,REPLACE_WITH_IMAGE_DATA' } }),
});
add('delete', '/api/uploads/temp/{tempId}', 'deleteTemporaryImage', 'Uploads', 'Delete a temporary image', {
  description: manager, parameters: [param('tempId', string)], schema: envelope(object({ deleted: { type: 'boolean' } })),
});

module.exports = {
  openapi: '3.0.3',
  info: {
    title: 'Admin Shoe Store API', version: '1.0.0',
    description: 'Swagger page access uses the credentials configured in .env. New users: execute POST /api/auth/signup to create your account and store and sign in. Existing users: execute POST /api/auth/login with your application account. Then try GET /api/auth/me. The browser sends the session cookie automatically on this same origin; do not paste cookies into Authorize. POST /api/auth/signout ends the API session. Inventory mutations affect the connected database.',
  },
  servers: [{ url: '/' }],
  tags: ['Authentication', 'System', 'Store', 'Store access', 'Products', 'Inventory', 'Sales', 'Uploads', 'Integrations'].map(name => ({ name })),
  security: [{ sessionCookie: [] }],
  components: { schemas, securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'session', description: 'Set by POST /api/auth/login. Managed automatically by the browser; manual cookie entry is not supported by Swagger UI.' } } },
  paths,
};
