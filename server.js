const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const { databaseTimestamp, localTimestamp, resolveLocalDateRange } = require("./src/local-date");




function createApp({ pool, config = {}, clock = Date.now, uploads = {}, logger = console, mailer, services = {} }) {
const env = config;
async function testConnection() { const connection = await pool.getConnection(); try { await connection.ping(); } finally { connection.release(); } }
const app = express();
app.set("trust proxy", 1);
function route(method, url, ...handlers) {
  app[method](url, ...handlers.map(handler => (request, response, next) => {
    try { Promise.resolve(handler(request, response, next)).catch(next); } catch (error) { next(error); }
  }));
}
const port = Number(env.PORT || 3000);
const host = env.HOST || "0.0.0.0";
const defaultStoreId = Number(env.DEFAULT_STORE_ID || 1);
const defaultBrandName = env.DEFAULT_BRAND_NAME || "Unbranded";
const defaultStoreName = env.DEFAULT_STORE_NAME || "Default Store";
const defaultOwnerPhone = env.DEFAULT_OWNER_PHONE || "+998000000001";
const defaultPasswordHash =
  env.DEFAULT_OWNER_PASSWORD_HASH || "$2b$10$0000000000000000000000000000000000000000000000000000";
const sessionSecret = env.SESSION_SECRET || "change-this-session-secret";
const appTimeZone = env.APP_TIMEZONE || "Asia/Tashkent";
const apiAuthRequired = env.API_AUTH_REQUIRED !== "false";
const domain = cleanDomain(env.DOMAIN || "");
const publicUrl = normalizeUrl(env.PUBLIC_URL || (domain ? `https://${domain}` : ""));
const sessionCookieSecure = env.SESSION_COOKIE_SECURE
  ? env.SESSION_COOKIE_SECURE === "true"
  : publicUrl.startsWith("https://");
const corsOrigins = buildCorsOrigins();

const SHOE_TYPES = [
  "Basanochka",
  "Tapochka",
  "Tufli",
  "Makasima",
  "Skechers",
  "Etik",
  "Krasovka",
  "Baletka"
];

const SEASONS = ["Summer", "Autumn", "Winter", "Spring"];
const SEASON_DB_VALUES = {
  Spring: "spring",
  Summer: "summer",
  Autumn: "autumn",
  Winter: "winter"
};
const SIZES = ["33", "34", "35", "36", "37", "38", "39", "40", "41", "42", "43", "44"];
const UPLOAD_DIR = uploads.rootDir || path.join(__dirname, "public", "uploads");
const TEMP_UPLOAD_DIR = uploads.tempDir || path.join(UPLOAD_DIR, "temp");
const IMAGE_MIME_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif"
};

const { createTelegramClient } = require('./src/social/telegram');
const { createTelegramConnections } = require('./src/social/telegram-connection');
const { enqueueNewProduct, publishingHistory, retryFailedJob, createSocialPublisher } = require('./src/social/publisher');
const { enqueueProductEdit, retryFailedEdit, createSocialEditor } = require('./src/social/editor');
const { startSocialRuntime } = require('./src/social/runtime');
const { createTelegramOrders } = require('./src/social/telegram-orders');
const { createTelegramMiniAppCheckout } = require('./src/social/telegram-miniapp');
const { instagramConfig, createInstagramClient } = require('./src/social/instagram-api');
const { createInstagramAccounts } = require('./src/social/instagram-accounts');
const { enqueueInstagramProduct, createInstagramPublishing, startInstagramRuntime } = require('./src/social/instagram-publishing');
let instagram = null;
try { instagram = instagramConfig(env); }
catch { logger.error?.({ event: 'instagram_configuration_invalid' }); }
const telegramBotUsername = String(env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
let telegram = services.telegram || null;
if (!telegram && env.TELEGRAM_PUBLISHING_ENABLED === 'true') {
  try {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(telegramBotUsername)) throw new Error('Invalid bot username');
    telegram = createTelegramClient({ token: env.TELEGRAM_BOT_TOKEN, username: telegramBotUsername });
  } catch {
    // A missing or malformed bot configuration must never prevent inventory startup.
    logger.error?.({ event: 'telegram_configuration_invalid' });
  }
}
const telegramConnections = createTelegramConnections({ pool, telegram, botUsername: telegram ? telegramBotUsername : null, clock });
const telegramOrders = createTelegramOrders({ pool, telegram, botUsername: telegramBotUsername, uploadRoot: UPLOAD_DIR, logger, clock });
const telegramMiniApp = createTelegramMiniAppCheckout({ pool, botToken: env.TELEGRAM_BOT_TOKEN, telegram, logger, clock });

const publishingDependencies = { pool, telegram, uploadRoot: UPLOAD_DIR, logger,
    async loadProducts(productId, storeId) {
      const [variants] = await pool.execute('SELECT id FROM product_variant WHERE product_id=? AND store_id=? ORDER BY id', [productId, storeId]);
      const [stores] = await pool.execute('SELECT channel_name_telegram AS telegramUsername FROM store WHERE id=? LIMIT 1', [storeId]);
      const telegramUsername = stores[0]?.telegramUsername || null;
      return (await Promise.all(variants.map(variant => fetchProduct(productId, storeId, variant.id))))
        .filter(Boolean)
        .map(product => ({ ...product, telegramUsername }));
    }
};
const socialStarters = [];
if (telegram && telegramBotUsername) {
  const publisher = createSocialPublisher({ ...publishingDependencies, botUsername: telegramBotUsername });
  const editor = createSocialEditor(publishingDependencies);
  socialStarters.push(() => startSocialRuntime({ pool, telegram, botUsername: telegramBotUsername, connections: telegramConnections, orders: telegramOrders, publisher, editor, logger }));
}
const instagramClient = instagram ? createInstagramClient(instagram) : null;
const instagramAccounts = createInstagramAccounts({ pool, config: instagram, client: instagramClient, clock });
const instagramPublishing = createInstagramPublishing({ ...publishingDependencies, config: instagram, client: instagramClient, accounts: instagramAccounts, clock });
if (instagram) socialStarters.push(() => startInstagramRuntime(instagramPublishing, logger));
if (socialStarters.length) app.locals.startSocialPublishing = () => {
  const stops = socialStarters.map(start => start());
  return async () => { await Promise.all(stops.map(stop => stop())); };
};

function cleanDomain(value) {
  return String(value || "")
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .trim();
}

function normalizeUrl(value) {
  return String(value || "")
    .trim()
    .replace(/\/$/, "");
}

function buildCorsOrigins() {
  return [...new Set(String(env.CORS_ORIGINS || "")
    .split(",")
    .map(normalizeUrl)
    .filter(Boolean))];
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(TEMP_UPLOAD_DIR, { recursive: true });

app.use(express.json({ limit: "25mb" }));
require("./src/docs/swagger").mountSwagger(app, env);
app.use("/uploads", express.static(UPLOAD_DIR));

app.use((request, response, next) => {
  const origin = request.get("Origin");
  if (origin && corsOrigins.includes(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Credentials", "true");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Telegram-Init-Data");
    response.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  }

  if (request.method === "OPTIONS") {
    response.status(204).end();
    return;
  }

  next();
});

function cleanText(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function escapeLikeText(value) {
  return String(value).replace(/[!%_]/g, "!$&");
}

const sessionCodec = require("./src/auth/legacy-session").createLegacySessionCodec({ secret: sessionSecret, clock });
const { verifyPassword } = require("./src/auth/password");
const effectiveMailer = mailer || require("./src/email/smtp-mailer").createSmtpMailer(env, { logger });
const challengeService = services.challengeService || require("./src/auth/challenges").createChallengeService({
  pool, mailer: effectiveMailer, clock, digestSecret: env.OTP_SECRET || sessionSecret
});
const membershipService = services.membershipService || require("./src/store/memberships").createMembershipService({
  pool, digestSecret: env.OTP_SECRET || sessionSecret, hiddenPhoneNumber: defaultOwnerPhone
});
const { permissionsForRole } = require("./src/store/permissions");
const DUMMY_PASSWORD_HASH = "$2b$10$esc2kYYKPeZ1pFrXx9PESOCMk9zq.y2swfX5DqxMmz0e0tHuF.hdG";
function readSession(request) { return sessionCodec.decode(request.headers.cookie); }

function setSessionCookie(response, user) {
  const token = sessionCodec.encode({ userId: user.id, sessionVersion: user.sessionVersion || 1 });
  const secure = sessionCookieSecure ? "; Secure" : "";
  response.setHeader("Set-Cookie", `session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`);
}

function clearSessionCookie(response) {
  const secure = sessionCookieSecure ? "; Secure" : "";
  response.setHeader("Set-Cookie", `session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function userForClient(user) {
  if (!user) return user;
  const { passwordHash, sessionVersion, ...safeUser } = user;
  return safeUser;
}

function parsePositiveNumber(value) {
  const number = Number(String(value ?? "").replace(/\./g, ""));
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function priceUnitMultiplier(payload) {
  const unit = cleanText(payload?.price_unit || payload?.priceUnit).toLowerCase();
  return unit === "thousands" ? 1000 : 1;
}

function applyPriceMultiplier(value, multiplier) {
  return value === null || value === undefined ? value : value * multiplier;
}

function parseOptionalPrice(value, multiplier = 1) {
  const text = cleanText(value);
  if (!text) return undefined;
  return applyPriceMultiplier(parsePositiveNumber(text), multiplier);
}

function parseNonNegativeInteger(value) {
  const text = cleanText(value);
  if (!/^\d+$/.test(text)) return null;

  const number = Number(text);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

// New sold-product feature code starts.
function parseNonNegativeDecimal(value, multiplier = 1) {
  const text = cleanText(value).replace(/,/g, ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;

  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number * multiplier : null;
}
// New sold-product feature code ends.

function validatePhone(value) {
  const phone = cleanText(value);
  return /^\+?[0-9\s-]{7,20}$/.test(phone) ? phone : "";
}

function normalizeSeasons(seasons) {
  const source = Array.isArray(seasons) ? seasons : String(seasons || "").split(",");
  return [...new Set(source.map(cleanText).filter((season) => SEASONS.includes(season)))];
}

function seasonsForDatabase(seasons) {
  return normalizeSeasons(seasons).map((season) => SEASON_DB_VALUES[season]);
}

function seasonsForClient(value) {
  const seasons = String(value || "")
    .split(",")
    .map(cleanText)
    .filter(Boolean);

  if (seasons.some((season) => season.toLowerCase() === "all_season")) return [...SEASONS];

  return seasons
    .map((season) => Object.entries(SEASON_DB_VALUES).find(([, dbValue]) => dbValue === season.toLowerCase())?.[0])
    .filter(Boolean);
}

function normalizeInventoryRows(rows) {
  if (!Array.isArray(rows)) return [];

  return rows
    .map((row) => ({
      size: cleanText(row.size),
      quantity: Number(row.quantity || 0)
    }))
    .filter((row) => SIZES.includes(row.size) && Number.isInteger(row.quantity) && row.quantity >= 0);
}

function sizeRangeFromInventory(inventory) {
  return inventory
    .filter((row) => row.quantity > 0)
    .map((row) => (row.quantity === 1 ? row.size : `${row.size}x${row.quantity}`))
    .join(",");
}

function inventoryFromSizeRange(sizeRange) {
  const quantitiesBySize = new Map(SIZES.map((size) => [size, 0]));

  for (const token of String(sizeRange || "").split(",")) {
    const part = cleanText(token);
    if (!part) continue;

    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)(?:x(\d+))?$/);
    if (rangeMatch) {
      const startIndex = SIZES.indexOf(rangeMatch[1]);
      const endIndex = SIZES.indexOf(rangeMatch[2]);
      const quantity = rangeMatch[3] === undefined ? 1 : Number(rangeMatch[3]);

      if (startIndex === -1 || endIndex === -1 || startIndex > endIndex || !Number.isInteger(quantity) || quantity <= 0) {
        throw Object.assign(new Error("Box size range is invalid."), { expose: true, statusCode: 400 });
      }

      for (const size of SIZES.slice(startIndex, endIndex + 1)) {
        quantitiesBySize.set(size, (quantitiesBySize.get(size) || 0) + quantity);
      }
      continue;
    }

    const match = part.match(/^(\d+)(?:x(\d+))?$/);
    const normalizedSize = match?.[1] || "";
    const quantity = match?.[2] === undefined ? 1 : Number(match[2]);

    if (!match || !SIZES.includes(normalizedSize) || !Number.isInteger(quantity) || quantity <= 0) {
      throw Object.assign(new Error("Box size range is invalid."), { expose: true, statusCode: 400 });
    }

    quantitiesBySize.set(normalizedSize, (quantitiesBySize.get(normalizedSize) || 0) + quantity);
  }

  return SIZES.map((size) => ({
    size,
    quantity: quantitiesBySize.get(size) || 0
  })).filter((row) => row.quantity > 0);
}

function normalizeSizeRange(sizeRange) {
  const inventory = inventoryFromSizeRange(sizeRange);
  if (!inventory.length) {
    throw Object.assign(new Error("Box size range is invalid."), { expose: true, statusCode: 400 });
  }
  return sizeRangeFromInventory(inventory);
}

function pairCountFromSizeRange(sizeRange) {
  return inventoryFromSizeRange(sizeRange).reduce((total, row) => total + row.quantity, 0);
}

function inventoryForClient(rows) {
  const quantitiesBySize = new Map(
    (Array.isArray(rows) ? rows : []).map((row) => [cleanText(row.size), Number(row.quantity || 0)])
  );

  return SIZES.map((size) => ({
    size: Number(size),
    quantity: quantitiesBySize.get(size) || 0
  }));
}

function boxStockForClient(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      id: Number(row.id),
      sizeRange: cleanText(row.sizeRange),
      quantity: Number(row.quantity || 0)
    }))
    .filter((row) => row.id && row.sizeRange && row.quantity > 0);
}

function stockAdditionsForClient(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: Number(row.id),
    stockType: cleanText(row.stockType),
    size: row.size === null || row.size === undefined ? null : Number(row.size),
    sizeRange: cleanText(row.sizeRange),
    quantity: Number(row.quantity || 0),
    addedAt: row.addedAt,
    isCancelled: Boolean(row.isCancelled),
    addedBy: cleanText(row.addedBy)
  }));
}

function apiData(response, data, statusCode = 200) {
  response.status(statusCode).json({ success: true, data });
}

function apiMessage(response, message, statusCode = 400) {
  response.status(statusCode).json({ success: false, error: message, message });
}

function normalizeImages(images) {
  if (!Array.isArray(images)) return [];

  return images
    .map((image) => ({
      id: Number(image.id || 0),
      name: cleanText(image.name),
      type: cleanText(image.type),
      data: cleanText(image.data),
      tempId: cleanText(image.tempId),
      path: cleanText(image.path)
    }))
    .filter((image) => image.data || image.tempId || image.path || image.id);
}

function validateStoreSettingsPayload(payload) {
  const storeName = cleanText(payload.storeName);
  const image = payload.storeImage;

  if (!storeName || storeName.length > 50) {
    return { error: "Do'kon nomi 1-50 ta belgi bo'lishi kerak." };
  }

  if (image && image.data && !image.type) {
    return { error: "Do'kon rasmi turi topilmadi." };
  }

  const optionalLimits = { description: 5000, telegramName: 100, telegramLink: 255, telegramId: 45, instagram: 255 };
  const optional = {};
  for (const [field, maximum] of Object.entries(optionalLimits)) {
    if (payload[field] === undefined) optional[field] = undefined;
    else {
      const value = cleanText(payload[field]);
      if (value.length > maximum) return { error: `${field} is too long.` };
      optional[field] = value || null;
    }
  }

  return {
    store: {
      storeName,
      storeImage: image,
      ...optional
    }
  };
}

function imageExtensionForType(type) {
  if (!IMAGE_MIME_EXTENSIONS[type]) {
    throw Object.assign(new Error("Faqat JPG, PNG, WEBP va GIF rasmlarni yuklash mumkin."), { expose: true, statusCode: 400 });
  }
  return IMAGE_MIME_EXTENSIONS[type];
}

function imageBufferFromData(image) {
  const extension = imageExtensionForType(image.type);
  const prefix = `data:${image.type};base64,`;
  const base64 = image.data.startsWith(prefix) ? image.data.slice(prefix.length) : image.data;
  const buffer = Buffer.from(base64, "base64");

  if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
    throw Object.assign(new Error("Har bir rasm 5 MB yoki undan kichik bo'lishi kerak."), { expose: true, statusCode: 413 });
  }

  return { buffer, extension };
}

async function saveImageFile(image) {
  const { buffer, extension } = imageBufferFromData(image);

  const fileName = `${Date.now()}-${crypto.randomUUID()}${extension}`;
  const filePath = path.join(UPLOAD_DIR, fileName);
  await fs.promises.writeFile(filePath, buffer);
  return `/uploads/${fileName}`;
}

function tempUploadFilePath(tempId) {
  const safeTempId = cleanText(tempId);
  if (!/^[0-9]+-[0-9a-f-]+\.(jpg|png|webp|gif)$/i.test(safeTempId)) {
    throw Object.assign(new Error("Vaqtinchalik rasm topilmadi."), { expose: true, statusCode: 400 });
  }
  return path.join(TEMP_UPLOAD_DIR, safeTempId);
}

async function saveTempImageFile(image) {
  const { buffer, extension } = imageBufferFromData(image);
  const tempId = `${Date.now()}-${crypto.randomUUID()}${extension}`;
  const filePath = path.join(TEMP_UPLOAD_DIR, tempId);
  await fs.promises.writeFile(filePath, buffer);
  return {
    tempId,
    path: `/uploads/temp/${tempId}`
  };
}

async function deleteTempImageFile(tempId) {
  try {
    await fs.promises.unlink(tempUploadFilePath(tempId));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function cleanupStaleTempUploads(maxAgeMs = 6 * 60 * 60 * 1000) {
  const now = Date.now();
  let entries = [];
  try {
    entries = await fs.promises.readdir(TEMP_UPLOAD_DIR, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return;
  }

  await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const filePath = path.join(TEMP_UPLOAD_DIR, entry.name);
        try {
          const stats = await fs.promises.stat(filePath);
          if (now - stats.mtimeMs > maxAgeMs) {
            await fs.promises.unlink(filePath);
          }
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      })
  );
}

async function promoteTempImageFile(tempId, copy = false) {
  const sourcePath = tempUploadFilePath(tempId);
  const extension = path.extname(sourcePath).toLowerCase();
  const fileName = `${Date.now()}-${crypto.randomUUID()}${extension}`;
  const destinationPath = path.join(UPLOAD_DIR, fileName);
  if (copy) {
    try {
      await fs.promises.copyFile(sourcePath, destinationPath, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code === "ENOENT") throw imageWriteError("Vaqtinchalik rasm topilmadi.");
      throw error;
    }
  } else {
    await fs.promises.rename(sourcePath, destinationPath);
  }
  return `/uploads/${fileName}`;
}

function validateProductPayload(payload) {
  const artNo = cleanText(payload.artNo);
  const name = cleanText(payload.name);
  const type = cleanText(payload.type);
  const seasons = normalizeSeasons(payload.seasons);
  const priceMultiplier = priceUnitMultiplier(payload);
  const price = applyPriceMultiplier(parsePositiveNumber(payload.price), priceMultiplier);
  const landingPrice = applyPriceMultiplier(parsePositiveNumber(payload.landingPrice), priceMultiplier);
  const colour = cleanText(payload.colour);
  const material = cleanText(payload.material);
  const inventory = normalizeInventoryRows(payload.inventory);
  const boxQuantity = parseNonNegativeInteger(payload.box_quantity ?? payload.boxQuantity ?? 0);
  const imagesProvided = Object.prototype.hasOwnProperty.call(payload, "images");
  const images = normalizeImages(payload.images);

  if (!artNo) return { error: "Artno kiritilishi kerak." };
  if (!SHOE_TYPES.includes(type)) return { error: "To'g'ri oyoq kiyim turini tanlang." };
  if (!seasons.length) return { error: "Kamida bitta mavsum tanlang." };
  if (price === null) return { error: "Narx musbat son bo'lishi kerak." };
  if (landingPrice === null) return { error: "Kelish narxi musbat son bo'lishi kerak." };
  if (!colour) return { error: "Rang kiritilishi kerak." };
  if (!material) return { error: "Material kiritilishi kerak." };
  if (boxQuantity === null) return { error: "Box quantity must be a whole number greater than or equal to 0." };
  if (boxQuantity > 0 && !inventory.some((row) => row.quantity > 0)) {
    return { error: "At least one size quantity is required when adding boxes." };
  }

  return {
    product: {
      artNo,
      name,
      type,
      seasons,
      price,
      landingPrice,
      colour,
      material,
      inventory,
      boxQuantity,
      imagesProvided,
      images
    }
  };
}

function imageWriteError(message) {
  return Object.assign(new Error(message), { expose: true, statusCode: 400 });
}

async function saveProductImages(connection, variantId, images, startOrder, fileChanges, { copyTemp = false } = {}) {
  const savedImages = [];

  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    if (!image.data && !image.tempId) continue;

    const imagePath = image.tempId ? await promoteTempImageFile(image.tempId, copyTemp) : await saveImageFile(image);
    fileChanges.createdPaths.push(imagePath);

    const sortOrder = startOrder + index;
    const [insert] = await connection.execute("INSERT INTO product_images (product_variant_id, image_path, sort_order) VALUES (?, ?, ?)", [
      variantId,
      imagePath,
      sortOrder
    ]);

    savedImages.push({
      id: insert.insertId,
      path: imagePath,
      sortOrder
    });
  }

  return savedImages;
}

async function deleteUploadedImageFile(imagePath) {
  const cleanPath = cleanText(imagePath);
  if (!cleanPath.startsWith("/uploads/") || cleanPath.startsWith("/uploads/temp/")) return;

  const fileName = path.basename(cleanPath);
  try {
    await fs.promises.unlink(path.join(UPLOAD_DIR, fileName));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function cleanupUploadedImageFiles(paths) {
  for (const imagePath of new Set(paths)) {
    try {
      await deleteUploadedImageFile(imagePath);
    } catch (error) {
      logger.error(error);
    }
  }
}

async function replaceProductImages(connection, variantId, images, fileChanges) {
  const [existingImages] = await connection.execute(
    "SELECT id, image_path AS path, sort_order AS sortOrder FROM product_images WHERE product_variant_id = ? ORDER BY sort_order, id",
    [variantId]
  );
  const existingById = new Map(existingImages.map((image) => [Number(image.id), image]));
  const submittedIds = images.map((image) => Number(image.id || 0)).filter(Boolean);
  if (new Set(submittedIds).size !== submittedIds.length) {
    throw imageWriteError("Bir xil rasm bir necha marta yuborilmasligi kerak.");
  }
  if (submittedIds.some((imageId) => !existingById.has(imageId))) {
    throw imageWriteError("Rasm bu mahsulot variantiga tegishli emas.");
  }

  const retainedIds = new Set();
  const savedImages = [];

  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    const imageId = Number(image.id || 0);
    if (imageId && existingById.has(imageId) && !image.data && !image.tempId) {
      retainedIds.add(imageId);
      await connection.execute(
        "UPDATE product_images SET sort_order = ? WHERE id = ? AND product_variant_id = ?",
        [index, imageId, variantId]
      );
      savedImages.push({ ...existingById.get(imageId), sortOrder: index });
      continue;
    }

    if (image.data || image.tempId) {
      const [savedImage] = await saveProductImages(connection, variantId, [image], index, fileChanges);
      if (savedImage?.id) {
        retainedIds.add(Number(savedImage.id));
        savedImages.push(savedImage);
      }
    }
  }

  const imagesToDelete = existingImages.filter((image) => !retainedIds.has(Number(image.id)));
  for (const image of imagesToDelete) {
    await connection.execute("DELETE FROM product_images WHERE id = ? AND product_variant_id = ?", [image.id, variantId]);
    fileChanges.obsoletePaths.push(image.path);
  }

  return savedImages;
}

async function columnExists(tableName, columnName) {
  const [rows] = await pool.execute(
    `SELECT 1
     FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = ?
       AND COLUMN_NAME = ?
     LIMIT 1`,
    [tableName, columnName]
  );

  return rows.length > 0;
}

function validateSoldProductPayload(payload) {
  const saleType = cleanText(payload?.sale_type || "pair").toLowerCase();
  const artNo = cleanText(payload?.art_no);
  const colourName = cleanText(payload?.colour_name);
  const materialType = cleanText(payload?.material_type);
  const size = cleanText(payload?.size);
  const priceMultiplier = priceUnitMultiplier(payload);
  const soldPrice = parseNonNegativeDecimal(payload?.sold_price, priceMultiplier);
  const pairPrice = parseNonNegativeDecimal(payload?.pair_price, priceMultiplier);
  const boxPrice = parseNonNegativeDecimal(payload?.box_price ?? payload?.sold_price, priceMultiplier);
  const quantity = Number(payload?.quantity || 1);
  const boxStockId = Number(payload?.box_stock_id || 0);
  const openBoxIfNeeded = payload?.open_box_if_needed === true;

  if (!["pair", "box"].includes(saleType)) return { error: "Sotuv turi to'g'ri kiritilishi kerak." };
  if (!artNo) return { error: "Art no kiritilishi kerak." };
  if (!colourName) return { error: "Rang kiritilishi kerak." };
  if (!materialType) return { error: "Material turi kiritilishi kerak." };
  if (!Number.isInteger(quantity) || quantity <= 0) return { error: "Sotilgan son musbat butun son bo'lishi kerak." };

  if (saleType === "pair") {
    if (!SIZES.includes(size)) return { error: "To'g'ri razmer kiritilishi kerak." };
    if (soldPrice === null) return { error: "Sotilgan narx 0 yoki undan katta son bo'lishi kerak." };
  }

  if (saleType === "box") {
    if (pairPrice === null) return { error: "Bir juft narxi 0 yoki undan katta son bo'lishi kerak." };
    if (boxPrice === null) return { error: "Butun quti narxi 0 yoki undan katta son bo'lishi kerak." };
  }

  return {
    sale: {
      saleType,
      artNo,
      colourName,
      materialType,
      size,
      soldPrice,
      pairPrice,
      boxPrice,
      quantity,
      boxStockId,
      openBoxIfNeeded
    }
  };
}

function validatePriceUpdatePayload(payload) {
  const artNo = cleanText(payload?.artNo ?? payload?.art_no);
  const priceMultiplier = priceUnitMultiplier(payload);
  const landingPrice = parseOptionalPrice(payload?.landingPriceUpdate ?? payload?.landing_price_update, priceMultiplier);
  const sellingPrice = parseOptionalPrice(payload?.sellingPrice ?? payload?.selling_price, priceMultiplier);

  if (!artNo) return { error: "Art no kiritilishi kerak." };
  if (landingPrice === null) return { error: "Kelish narxi 0 yoki undan katta son bo'lishi kerak." };
  if (sellingPrice === null) return { error: "Sotish narxi 0 yoki undan katta son bo'lishi kerak." };
  if (landingPrice === undefined && sellingPrice === undefined) {
    return { error: "Kamida bitta narx maydonini to'ldiring." };
  }

  return {
    priceUpdate: {
      artNo,
      landingPrice,
      sellingPrice
    }
  };
}

async function userIdForSale(connection, request) {
  if (request.user?.id) return request.user.id;

  const [owners] = await connection.execute("SELECT id FROM users WHERE phone_number = ? LIMIT 1", [defaultOwnerPhone]);
  if (owners.length) return owners[0].id;

  await ensureDefaultStore(connection);
  const [createdOwners] = await connection.execute("SELECT id FROM users WHERE phone_number = ? LIMIT 1", [
    defaultOwnerPhone
  ]);
  return createdOwners[0]?.id || request.user?.id;
}
// New sold-product feature code ends.

async function getOrCreateLookup(connection, table, idColumn, valueColumn, value) {
  const [existing] = await connection.execute(
    `SELECT ${idColumn} AS id FROM ${table} WHERE ${valueColumn} = ? LIMIT 1`,
    [value]
  );

  if (existing.length) return existing[0].id;

  const [inserted] = await connection.execute(`INSERT INTO ${table} (${valueColumn}) VALUES (?)`, [value]);
  return inserted.insertId;
}

async function ensureDefaultStore(connection) {
  const [stores] = await connection.execute("SELECT id FROM store WHERE id = ? LIMIT 1", [defaultStoreId]);
  if (!stores.length) {
    await connection.execute(
      `INSERT INTO store (id, store_name, is_active)
       VALUES (?, ?, TRUE)`,
      [defaultStoreId, defaultStoreName]
    );
  }

  const [owners] = await connection.execute("SELECT id FROM users WHERE phone_number = ? LIMIT 1", [defaultOwnerPhone]);
  let ownerId = owners[0]?.id;

  if (!ownerId) {
    return defaultStoreId;
  }

  await connection.execute(
    `INSERT IGNORE INTO store_users (user_id, store_id, role)
     VALUES (?, ?, 'owner')`,
    [ownerId, defaultStoreId]
  );

  return defaultStoreId;
}

async function storeForUser(userId) {
  const [stores] = await pool.execute(
    `SELECT
       s.id,
       s.store_name AS storeName,
       su.role AS storeRole,
       s.store_image AS storeImage,
       s.description,
       s.channel_name_telegram AS telegramName,
       s.channel_link_telegram AS telegramLink,
       s.channel_id AS telegramId,
       s.instagram
     FROM store_users su
     INNER JOIN store s ON s.id = su.store_id
     WHERE su.user_id = ?
       AND s.is_active = TRUE
     ORDER BY FIELD(su.role, 'owner', 'manager', 'seller'), s.id
     LIMIT 1`,
    [userId]
  );
  return stores[0] || null;
}

async function hydrateAuthenticatedUser(user, response) {
  if (response) setSessionCookie(response, user);
  return {
    user: userForClient(user),
    store: ["admin", "seller"].includes(user.role) ? await storeForUser(user.id) : null
  };
}

async function requireAuth(request, response, next) {
  try {
    if (!apiAuthRequired) {
      request.user = {
        id: 0,
        fname: "Development",
        lname: "User",
        phoneNumber: defaultOwnerPhone,
        role: "admin"
      };
      request.store = { id: defaultStoreId, storeName: defaultStoreName, storeRole: "owner" };
      next();
      return;
    }

    const session = readSession(request);
    const userId = session?.userId;

    if (!userId) {
      apiMessage(response, "Authentication required.", 401);
      return;
    }

    const [users] = await pool.execute(
      "SELECT id, fname, lname, email, email_verified_at AS emailVerifiedAt, phone_number AS phoneNumber, role, session_version AS sessionVersion FROM users WHERE id = ? LIMIT 1",
      [userId]
    );

    if (!users.length) {
      clearSessionCookie(response);
      apiMessage(response, "Tizimga qayta kiring.", 401);
      return;
    }

    request.user = users[0];
    if (request.user.sessionVersion !== session.sessionVersion) {
      clearSessionCookie(response);
      apiMessage(response, "Tizimga qayta kiring.", 401);
      return;
    }
    request.store = ["admin", "seller"].includes(request.user.role) ? await storeForUser(request.user.id) : null;
    next();
  } catch (error) {
    next(error);
  }
}

function requireStoreOwner(request, response, next) {
  if (!request.store) {
    apiMessage(response, "Avval do'kon ro'yxatdan o'tkazilishi kerak.", 403);
    return;
  }

  next();
}

function hasStoreManagerAccess(request) {
  return ["owner", "manager"].includes(request.store?.storeRole);
}

function requireStoreManager(request, response, next) {
  if (!hasStoreManagerAccess(request)) {
    apiMessage(response, "Bu amal faqat do'kon egasi yoki menejer uchun.", 403);
    return;
  }

  next();
}

function requireStoreOwnerRole(request, response, next) {
  if (request.store?.storeRole !== "owner") {
    apiMessage(response, "Bu amal faqat do'kon egasi uchun.", 403);
    return;
  }
  next();
}

function positiveId(value) {
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function currentStoreId(request) {
  return request.store?.id || defaultStoreId;
}

function canViewLandingPrice(request) {
  return hasStoreManagerAccess(request);
}

function productForClient(request, product) {
  if (!product || canViewLandingPrice(request)) return product;

  return {
    ...product,
    landingPrice: null
  };
}

async function writeInventoryRows(connection, variantId, inventory, storeId) {
  await connection.execute("DELETE FROM inventory WHERE product_variant_id = ? AND store_id = ?", [variantId, storeId]);

  const rowsToInsert = inventory.filter((row) => row.quantity > 0);
  if (rowsToInsert.length && storeId === defaultStoreId) {
    await ensureDefaultStore(connection);
  }

  for (const row of rowsToInsert) {
    await connection.execute(
      "INSERT INTO inventory (product_variant_id, size, quantity, store_id) VALUES (?, ?, ?, ?)",
      [variantId, row.size, row.quantity, storeId]
    );
  }
}

async function writeProductSeasons(connection, productId, seasons) {
  await connection.execute("DELETE FROM product_seasons WHERE product_id = ?", [productId]);

  for (const season of seasonsForDatabase(seasons)) {
    await connection.execute("INSERT INTO product_seasons (product_id, season) VALUES (?, ?)", [productId, season]);
  }
}

async function addInventoryRows(connection, variantId, inventory, storeId) {
  const rowsToAdd = inventory.filter((row) => row.quantity > 0);
  if (!rowsToAdd.length) return;

  if (storeId === defaultStoreId) {
    await ensureDefaultStore(connection);
  }

  for (const row of rowsToAdd) {
    const [updated] = await connection.execute(
      `UPDATE inventory
       SET quantity = quantity + ?
       WHERE product_variant_id = ? AND store_id = ? AND size = ?`,
      [row.quantity, variantId, storeId, row.size]
    );

    if (!updated.affectedRows) {
      await connection.execute(
        "INSERT INTO inventory (product_variant_id, size, quantity, store_id) VALUES (?, ?, ?, ?)",
        [variantId, row.size, row.quantity, storeId]
      );
    }
  }
}

async function writeBoxStockRow(connection, variantId, inventory, boxQuantity, storeId) {
  if (boxQuantity <= 0) return;

  const sizeRange = normalizeSizeRange(sizeRangeFromInventory(inventory));
  if (!sizeRange) {
    throw Object.assign(new Error("At least one size quantity is required when adding boxes."), { expose: true, statusCode: 400 });
  }

  const [existingBoxes] = await connection.execute(
    "SELECT id, size_range AS sizeRange FROM box_stock WHERE product_variant_id = ? AND store_id = ? FOR UPDATE",
    [variantId, storeId]
  );
  const existingBox = existingBoxes.find((box) => {
    try {
      return normalizeSizeRange(box.sizeRange) === sizeRange;
    } catch (_error) {
      return false;
    }
  });

  if (existingBox) {
    await connection.execute("UPDATE box_stock SET size_range = ?, quantity = quantity + ?, updated_at = NOW() WHERE id = ?", [
      sizeRange,
      boxQuantity,
      existingBox.id
    ]);
    return { id: existingBox.id, sizeRange, quantity: boxQuantity };
  }

  const [insert] = await connection.execute(
    "INSERT INTO box_stock (product_variant_id, size_range, quantity, store_id) VALUES (?, ?, ?, ?)",
    [variantId, sizeRange, boxQuantity, storeId]
  );
  return { id: insert.insertId, sizeRange, quantity: boxQuantity };
}

async function writeStockRowsForProduct(connection, variantId, inventory, storeId, boxQuantity) {
  if (boxQuantity > 0) {
    return { type: "box", box: await writeBoxStockRow(connection, variantId, inventory, boxQuantity, storeId) };
  }

  await writeInventoryRows(connection, variantId, inventory, storeId);
  return { type: "pair", inventory: inventory.filter((row) => row.quantity > 0) };
}

async function addStockRowsForProduct(connection, variantId, inventory, storeId, boxQuantity) {
  if (boxQuantity > 0) {
    return { type: "box", box: await writeBoxStockRow(connection, variantId, inventory, boxQuantity, storeId) };
  }

  await addInventoryRows(connection, variantId, inventory, storeId);
  return { type: "pair", inventory: inventory.filter((row) => row.quantity > 0) };
}

async function recordStockAddition(connection, variantId, storeId, userId, stockChange) {
  if (!stockChange) return;

  if (stockChange.type === "box" && stockChange.box?.quantity > 0) {
    await connection.execute(
      `INSERT INTO stock_additions
         (store_id, user_id, product_variant_id, stock_type, size_range, quantity, box_stock_id)
       VALUES (?, ?, ?, 'box', ?, ?, ?)`,
      [storeId, userId || null, variantId, stockChange.box.sizeRange, stockChange.box.quantity, stockChange.box.id || null]
    );
    return;
  }

  if (stockChange.type !== "pair") return;

  for (const row of stockChange.inventory || []) {
    if (row.quantity <= 0) continue;
    await connection.execute(
      `INSERT INTO stock_additions
         (store_id, user_id, product_variant_id, stock_type, size, quantity)
       VALUES (?, ?, ?, 'pair', ?, ?)`,
      [storeId, userId || null, variantId, row.size, row.quantity]
    );
  }
}

async function findEditableProductVariant(connection, productId, requestedVariantId, storeId) {
  const existingParams = requestedVariantId ? [productId, requestedVariantId, storeId] : [productId, storeId];
  const [[existing]] = await connection.execute(
    `SELECT p.id AS productId, pv.id AS variantId
     FROM products p
     INNER JOIN product_variant pv ON pv.product_id = p.id
     WHERE p.id = ?
       ${requestedVariantId ? "AND pv.id = ?" : ""}
       AND pv.store_id = ?
     ORDER BY pv.updated_at DESC, pv.created_at DESC
     LIMIT 1
     FOR UPDATE`,
    existingParams
  );

  return existing || null;
}

function inventoryIncludesSize(inventory, size) {
  return inventory.some((row) => row.size === size && row.quantity > 0);
}

async function findSaleVariant(connection, sale, storeId) {
  const [matches] = await connection.execute(
    `SELECT
       p.id AS productId,
       pv.price,
       pv.landing_price AS landingPrice,
       pv.id AS productVariantId
     FROM products p
     INNER JOIN product_variant pv ON pv.product_id = p.id
     INNER JOIN colours c ON c.id = pv.colour_id
     INNER JOIN materials m ON m.id = pv.material_id
     WHERE p.art_no = ?
       AND pv.store_id = ?
       AND c.colour_name = ?
       AND m.material_type = ?
     ORDER BY p.updated_at DESC, p.created_at DESC
     LIMIT 1`,
    [sale.artNo, storeId, sale.colourName, sale.materialType]
  );

  return matches[0] || null;
}

async function findOpenableBoxStock(connection, variantId, size, storeId, lock = false) {
  const [boxes] = await connection.execute(
    `SELECT id, product_variant_id AS productVariantId, size_range AS sizeRange, quantity
     FROM box_stock
     WHERE product_variant_id = ?
       AND store_id = ?
       AND quantity > 0
     ORDER BY id
     ${lock ? "FOR UPDATE" : ""}`,
    [variantId, storeId]
  );

  return boxes.find((box) => inventoryIncludesSize(inventoryFromSizeRange(box.sizeRange), size)) || null;
}

async function openBoxStockInTransaction(connection, boxStock, storeId) {
  if (!boxStock || Number(boxStock.quantity) <= 0) {
    throw Object.assign(new Error("No unopened boxes are available."), { expose: true, statusCode: 400 });
  }

  const inventory = inventoryFromSizeRange(boxStock.sizeRange);

  await connection.execute("UPDATE box_stock SET quantity = quantity - 1, updated_at = NOW() WHERE id = ?", [
    boxStock.id
  ]);
  await addInventoryRows(connection, boxStock.productVariantId, inventory, storeId);
  await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [boxStock.productVariantId]);

  return inventory;
}

async function openBoxStock(boxStockId, storeId = defaultStoreId) {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [[boxStock]] = await connection.execute(
      `SELECT
         bs.id,
         bs.product_variant_id AS productVariantId,
         p.id AS productId,
         bs.size_range AS sizeRange,
         bs.quantity,
         pv.price
       FROM box_stock bs
       INNER JOIN product_variant pv ON pv.id = bs.product_variant_id
       INNER JOIN products p ON p.id = pv.product_id
       WHERE bs.id = ?
         AND bs.store_id = ?
       FOR UPDATE`,
      [boxStockId, storeId]
    );

    if (!boxStock) {
      throw Object.assign(new Error("Box stock record was not found."), { expose: true, statusCode: 404 });
    }

    if (Number(boxStock.quantity) <= 0) {
      throw Object.assign(new Error("No unopened boxes are available."), { expose: true, statusCode: 400 });
    }

    const inventory = inventoryFromSizeRange(boxStock.sizeRange);

    await connection.execute("UPDATE box_stock SET quantity = quantity - 1, updated_at = NOW() WHERE id = ?", [
      boxStock.id
    ]);
    await addInventoryRows(connection, boxStock.productVariantId, inventory, storeId);
    await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [boxStock.productVariantId]);

    await enqueueProductEdit(connection, storeId, boxStock.productId);
    await connection.commit();
    return {
      productVariantId: boxStock.productVariantId,
      productId: boxStock.productId,
      remainingQuantity: Number(boxStock.quantity) - 1,
      inventory
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function findBoxStockForSale(connection, sale, storeId) {
  const variant = await findSaleVariant(connection, sale, storeId);
  if (!variant) return null;

  const params = sale.boxStockId > 0 ? [sale.boxStockId, variant.productVariantId, storeId] : [variant.productVariantId, storeId];
  const idFilter = sale.boxStockId > 0 ? "bs.id = ? AND" : "";
  const [boxes] = await connection.execute(
     `SELECT
       bs.id,
       bs.product_variant_id AS productVariantId,
       bs.size_range AS sizeRange,
       bs.quantity,
       p.id AS productId,
       pv.price,
       pv.landing_price AS landingPrice
     FROM box_stock bs
     INNER JOIN product_variant pv ON pv.id = bs.product_variant_id
     INNER JOIN products p ON p.id = pv.product_id
     WHERE ${idFilter} bs.product_variant_id = ?
       AND bs.store_id = ?
       AND bs.quantity > 0
     ORDER BY bs.id
     LIMIT 1
     FOR UPDATE`,
    params
  );

  return boxes[0] || null;
}

async function findMatchingProductVariant(connection, data, colourId, materialId, storeId) {
  const [matches] = await connection.execute(
    `SELECT p.id AS productId, pv.id AS variantId
     FROM products p
     INNER JOIN product_variant pv ON pv.product_id = p.id
     WHERE p.art_no = ?
       AND pv.store_id = ?
       AND pv.colour_id = ?
       AND pv.material_id = ?
     ORDER BY p.updated_at DESC, p.created_at DESC
     LIMIT 1`,
    [data.artNo, storeId, colourId, materialId]
  );

  return matches[0] || null;
}

async function findProductByArtNo(connection, artNo) {
  const [matches] = await connection.execute(
    `SELECT p.id AS productId
     FROM products p
     WHERE p.art_no = ?
     ORDER BY p.updated_at DESC, p.created_at DESC
     LIMIT 1`,
    [artNo]
  );

  return matches[0] || null;
}

async function findMatchingProductByText(artNo, colour, material, storeId = defaultStoreId) {
  const [matches] = await pool.execute(
    `SELECT p.id AS productId, pv.id AS variantId
     FROM products p
     INNER JOIN product_variant pv ON pv.product_id = p.id
     INNER JOIN colours c ON c.id = pv.colour_id
     INNER JOIN materials m ON m.id = pv.material_id
     WHERE p.art_no = ?
       AND pv.store_id = ?
       AND c.colour_name = ?
       AND m.material_type = ?
     ORDER BY p.updated_at DESC, p.created_at DESC
     LIMIT 1`,
    [artNo, storeId, colour, material]
  );

  return matches[0] || null;
}

async function fetchProductLookupByArtNo(artNo, storeId = defaultStoreId) {
  const [rows] = await pool.execute(
    `SELECT
       p.id,
       p.art_no AS artNo,
       p.name,
       st.type,
       (SELECT GROUP_CONCAT(ps.season ORDER BY ps.season SEPARATOR ',')
       FROM product_seasons ps
        WHERE ps.product_id = p.id) AS seasonValues,
       pv.landing_price AS landingPrice,
       pv.price,
       pv.id AS variantId,
       c.colour_name AS colour,
       m.material_type AS material,
       COALESCE(SUM(i.quantity), 0) AS quantity
     FROM products p
     LEFT JOIN shoe_type st ON st.id = p.type_id
     LEFT JOIN product_variant pv ON pv.product_id = p.id
     LEFT JOIN colours c ON c.id = pv.colour_id
     LEFT JOIN materials m ON m.id = pv.material_id
     LEFT JOIN inventory i ON i.product_variant_id = pv.id AND i.store_id = ?
     WHERE p.art_no = ?
       AND pv.store_id = ?
     GROUP BY
       p.id, p.art_no, p.name, st.type, pv.landing_price, pv.price,
       pv.id, c.colour_name, m.material_type
     ORDER BY p.updated_at DESC, p.created_at DESC, pv.updated_at DESC, pv.created_at DESC`,
    [storeId, artNo, storeId]
  );

  if (!rows.length) return null;

  const product = rows[0];
  const variants = rows
    .filter((row) => row.variantId)
    .map((row) => ({
      productId: row.id,
      variantId: row.variantId,
      colour: row.colour,
      material: row.material,
      quantity: Number(row.quantity || 0)
    }));

  return {
    product: {
      id: product.id,
      artNo: product.artNo,
      name: product.name,
      type: product.type,
      seasons: seasonsForClient(product.seasonValues),
      landingPrice: product.landingPrice,
      price: product.price
    },
    colours: [...new Set(variants.map((variant) => variant.colour).filter(Boolean))],
    materials: [...new Set(variants.map((variant) => variant.material).filter(Boolean))],
    variants
  };
}

async function fetchProduct(id, storeId = defaultStoreId, variantId = null) {
  const variantFilter = variantId ? "AND pv.id = ?" : "";
  const [rows] = await pool.execute(
    `SELECT
       p.id,
       p.art_no AS artNo,
       p.name,
       st.type,
       (SELECT GROUP_CONCAT(ps.season ORDER BY ps.season SEPARATOR ',')
       FROM product_seasons ps
       WHERE ps.product_id = p.id) AS seasonValues,
       pv.landing_price AS landingPrice,
       pv.price,
       p.created_at AS createdAt,
       p.updated_at AS updatedAt,
       pv.id AS variantId,
       c.colour_name AS colour,
       m.material_type AS material,
       COALESCE(SUM(i.quantity), 0) AS quantity
     FROM products p
     LEFT JOIN shoe_type st ON st.id = p.type_id
     LEFT JOIN product_variant pv ON pv.product_id = p.id
     LEFT JOIN colours c ON c.id = pv.colour_id
     LEFT JOIN materials m ON m.id = pv.material_id
     LEFT JOIN inventory i ON i.product_variant_id = pv.id AND i.store_id = ?
     WHERE p.id = ?
       AND pv.store_id = ?
       ${variantFilter}
     GROUP BY
       p.id, p.art_no, p.name, st.type, pv.landing_price, pv.price, p.created_at, p.updated_at,
       pv.id, c.colour_name, m.material_type`,
    variantId ? [storeId, id, storeId, variantId] : [storeId, id, storeId]
  );

  if (!rows.length) return null;

  const product = rows[0];
  const [inventoryRows] = await pool.execute(
    "SELECT size, quantity FROM inventory WHERE product_variant_id = ? AND store_id = ? ORDER BY size",
    [product.variantId, storeId]
  );
  const [imageRows] = await pool.execute(
    `SELECT id, image_path AS path
     FROM product_images
     WHERE product_variant_id = (
       SELECT MIN(id) FROM product_variant WHERE product_id = ? AND store_id = ?
     )
     ORDER BY sort_order, id`,
    [id, storeId]
  );
  const [boxStockRows] = await pool.execute(
    "SELECT id, size_range AS sizeRange, quantity FROM box_stock WHERE product_variant_id = ? AND store_id = ? AND quantity > 0 ORDER BY id",
    [product.variantId, storeId]
  );
  const [stockAdditionRows] = await pool.execute(
    `SELECT
       sa.id,
       sa.stock_type AS stockType,
       sa.size,
       sa.size_range AS sizeRange,
       sa.quantity,
       sa.added_at AS addedAt,
       sa.isCancelled AS isCancelled,
       CONCAT(u.fname, ' ', u.lname) AS addedBy
     FROM stock_additions sa
     LEFT JOIN users u ON u.id = sa.user_id
     WHERE sa.product_variant_id = ?
       AND sa.store_id = ?
     ORDER BY sa.added_at DESC, sa.id DESC
     LIMIT 12`,
    [product.variantId, storeId]
  );

  return {
    ...product,
    seasons: seasonsForClient(product.seasonValues),
    inventory: inventoryForClient(inventoryRows),
    boxStock: boxStockForClient(boxStockRows),
    stockAdditions: stockAdditionsForClient(stockAdditionRows),
    images: imageRows
  };
}

route("post", "/api/auth/signup", (_request, response) => {
  apiMessage(response, "SIGNUP_VERIFICATION_REQUIRED", 410);
});

route("post", "/api/auth/signup/start", async (request, response) => {
  const result = await challengeService.startSignup(request.body || {}, { ip: request.ip });
  response.status(202).json(result);
});

route("post", "/api/auth/signup/verify", async (request, response) => {
  const user = await challengeService.verifySignup(request.body || {});
  setSessionCookie(response, user);
  response.status(201).json({ user: userForClient(user), store: null, onboardingRequired: true, permissions: permissionsForRole(null) });
});

route("post", "/api/auth/verification/resend", async (request, response) => {
  response.status(202).json(await challengeService.resend(request.body || {}, { ip: request.ip }));
});

route("post", "/api/auth/password-reset/start", async (request, response) => {
  await challengeService.startPasswordReset(request.body || {}, { ip: request.ip });
  response.status(202).json({ accepted: true });
});

route("post", "/api/auth/password-reset/verify", async (request, response) => {
  response.json(await challengeService.verifyPasswordReset(request.body || {}));
});

route("post", "/api/auth/password-reset/complete", async (request, response) => {
  await challengeService.consumeResetToken(request.body || {});
  clearSessionCookie(response);
  response.status(204).end();
});

route("post", "/api/auth/login", async (request, response, next) => {
  try {
    const email = require('./src/auth/identifiers').normalizeEmail(request.body?.email);
    const password = typeof request.body?.password === "string" ? request.body.password : "";
    let user = null;
    if (email && password && password.length <= 1024) {
      const [users] = await pool.execute(
        `SELECT id, fname, lname, email, email_verified_at AS emailVerifiedAt, phone_number AS phoneNumber, password_hash AS passwordHash, role,
                session_version AS sessionVersion
         FROM users
         WHERE email = ?
         LIMIT 1`,
        [email]
      );
      user = users[0] || null;
    }
    const valid = await verifyPassword(password, user?.passwordHash || DUMMY_PASSWORD_HASH);
    if (!user || !valid) {
      apiMessage(response, "Invalid email or password.", 401);
      return;
    }
    delete user.passwordHash;
    response.json(await hydrateAuthenticatedUser(user, response));
  } catch (error) {
    next(error);
  }
});

route("get", "/api/auth/me", requireAuth, (request, response) => {
  response.json({
    user: userForClient(request.user),
    store: request.store,
    onboardingRequired: !request.store,
    permissions: permissionsForRole(request.store?.storeRole)
  });
});

route("patch", "/api/auth/phone", requireAuth, async (request, response) => {
  const phoneNumber = validatePhone(request.body?.phoneNumber);
  if (!phoneNumber || phoneNumber.length > 15) return apiMessage(response, "Enter a valid phone number.", 400);
  try {
    const [result] = await pool.execute("UPDATE users SET phone_number=? WHERE id=?", [phoneNumber, request.user.id]);
    if (!result.affectedRows) return apiMessage(response, "User not found.", 404);
    apiData(response, { phoneNumber });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") return apiMessage(response, "This phone number is already linked to an account.", 409);
    throw error;
  }
});

route("post", "/api/auth/email/start", requireAuth, async (request, response) => {
  response.status(202).json(await challengeService.startEmailAttachment({ userId: request.user.id, email: request.body?.email }, { ip: request.ip }));
});

route("post", "/api/auth/email/verify", requireAuth, async (request, response) => {
  response.json(await challengeService.verifyEmailAttachment({ userId: request.user.id, ...(request.body || {}) }));
});

route("post", "/api/auth/signout-all", requireAuth, async (request, response) => {
  await pool.execute("UPDATE users SET session_version=session_version+1 WHERE id=?", [request.user.id]);
  clearSessionCookie(response);
  response.status(204).end();
});

route("post", "/api/store", requireAuth, async (request, response, next) => {
  try {
    let storeImagePath = cleanText(request.body?.storeImagePath);
    if (request.body?.storeImage?.data) storeImagePath = await saveImageFile(request.body.storeImage);
    const created = await membershipService.createStore(request.user.id, { ...(request.body || {}), storeImagePath });
    apiData(response, { store: await storeForUser(request.user.id), entryCode: created.entryCode }, 201);
  } catch (error) {
    next(error);
  }
});

route("get", "/api/store", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const store = await storeForUser(request.user.id);
    if (!store) {
      apiMessage(response, "Do'kon topilmadi.", 404);
      return;
    }

    apiData(response, store);
  } catch (error) {
    next(error);
  }
});

route("put", "/api/store", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response, next) => {
  const validation = validateStoreSettingsPayload(request.body || {});
  if (validation.error) {
    apiMessage(response, validation.error, 400);
    return;
  }

  const data = validation.store;
  const storeId = currentStoreId(request);

  try {
    let storeImagePath = cleanText(request.body.storeImagePath);
    if (data.storeImage?.data) {
      storeImagePath = await saveImageFile(data.storeImage);
    }

    await pool.execute(
      `UPDATE store
       SET store_name = ?,
           store_image = COALESCE(NULLIF(?, ''), store_image),
           description = ?,
           channel_name_telegram = ?,
           channel_link_telegram = ?,
           channel_id = ?,
           instagram = ?
       WHERE id = ?`,
      [
        data.storeName,
        storeImagePath,
        data.description === undefined ? request.store.description : data.description,
        data.telegramName === undefined ? request.store.telegramName : data.telegramName,
        data.telegramLink === undefined ? request.store.telegramLink : data.telegramLink,
        data.telegramId === undefined ? request.store.telegramId : data.telegramId,
        data.instagram === undefined ? request.store.instagram : data.instagram,
        storeId
      ]
    );

    apiData(response, await storeForUser(request.user.id));
  } catch (error) {
    next(error);
  }
});

route("post", "/api/store/entry-code/regenerate", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  apiData(response, await membershipService.regenerateEntryCode(request.store.id));
});

route("post", "/api/store/join-requests", requireAuth, async (request, response) => {
  apiData(response, await membershipService.requestJoin(request.user.id, request.body || {}), 201);
});

route("get", "/api/store/join-requests", requireAuth, requireStoreOwner, requireStoreManager, async (request, response) => {
  apiData(response, await membershipService.listJoinRequests(request.store.id));
});

route("post", "/api/store/join-requests/:id/approve", requireAuth, requireStoreOwner, requireStoreManager, async (request, response) => {
  const requestId = positiveId(request.params.id);
  if (!requestId) return apiMessage(response, "Invalid join request ID.", 400);
  apiData(response, await membershipService.resolveJoinRequest(request.store.id, request.user.id, request.store.storeRole, requestId, cleanText(request.body?.role)));
});

route("post", "/api/store/join-requests/:id/reject", requireAuth, requireStoreOwner, requireStoreManager, async (request, response) => {
  const requestId = positiveId(request.params.id);
  if (!requestId) return apiMessage(response, "Invalid join request ID.", 400);
  apiData(response, await membershipService.resolveJoinRequest(request.store.id, request.user.id, request.store.storeRole, requestId, null));
});

route("post", "/api/store/invitations", requireAuth, requireStoreOwner, requireStoreManager, async (request, response) => {
  apiData(response, await membershipService.invite(request.store.id, request.user.id, request.store.storeRole, request.body || {}), 201);
});

route("get", "/api/auth/store-invitations", requireAuth, async (request, response) => {
  apiData(response, await membershipService.listInvitations(request.user.id));
});

route("post", "/api/auth/store-invitations/:id/accept", requireAuth, async (request, response) => {
  const invitationId = positiveId(request.params.id);
  if (!invitationId) return apiMessage(response, "Invalid invitation ID.", 400);
  const accepted = await membershipService.resolveInvitation(request.user.id, invitationId, true);
  apiData(response, { ...accepted, store: await storeForUser(request.user.id) });
});

route("post", "/api/auth/store-invitations/:id/reject", requireAuth, async (request, response) => {
  const invitationId = positiveId(request.params.id);
  if (!invitationId) return apiMessage(response, "Invalid invitation ID.", 400);
  apiData(response, await membershipService.resolveInvitation(request.user.id, invitationId, false));
});

route("get", "/api/store/members", requireAuth, requireStoreOwner, requireStoreManager, async (request, response) => {
  apiData(response, await membershipService.listMembers(request.store.id));
});

route("patch", "/api/store/members/:userId", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const userId = positiveId(request.params.userId);
  if (!userId) return apiMessage(response, "Invalid user ID.", 400);
  apiData(response, await membershipService.changeRole(request.store.id, userId, cleanText(request.body?.role)));
});

route("delete", "/api/store/members/:userId", requireAuth, requireStoreOwner, requireStoreManager, async (request, response) => {
  const userId = positiveId(request.params.userId);
  if (!userId) return apiMessage(response, "Invalid user ID.", 400);
  apiData(response, await membershipService.removeMember(request.store.id, request.store.storeRole, userId));
});

route("post", "/api/auth/signout", (_request, response) => {
  clearSessionCookie(response);
  response.status(204).end();
});

route("get", "/api/health", async (request, response) => {
  try {
    await testConnection();
    response.json({ ok: true });
  } catch (error) {
    response.status(503).json({ ok: false, message: "Database unavailable" });
  }
});

route("get", "/api/integrations/telegram", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  apiData(response, await telegramConnections.status(currentStoreId(request)));
});

route("get", "/api/orders", requireAuth, requireStoreOwner, async (request, response) => {
  const status = typeof request.query.status === 'string' ? request.query.status : 'all';
  apiData(response, await telegramOrders.list(currentStoreId(request), status));
});

function miniAppInitData(request) { return String(request.get('X-Telegram-Init-Data') || ''); }
route("post", "/api/telegram/miniapp/bootstrap", async (request, response) => {
  apiData(response, await telegramMiniApp.bootstrap(miniAppInitData(request)), 201);
});
route("get", "/api/telegram/miniapp/draft/:token", async (request, response) => {
  apiData(response, await telegramMiniApp.getDraft(miniAppInitData(request), request.params.token));
});
route("get", "/api/telegram/miniapp/draft/:token/contact", async (request, response) => {
  apiData(response, await telegramMiniApp.contactStatus(miniAppInitData(request), request.params.token));
});
route("post", "/api/telegram/miniapp/draft/:token/items", async (request, response) => {
  apiData(response, await telegramMiniApp.addItem(miniAppInitData(request), request.params.token, request.body || {}), 201);
});
route("delete", "/api/telegram/miniapp/draft/:token/items/:itemId", async (request, response) => {
  apiData(response, await telegramMiniApp.removeItem(miniAppInitData(request), request.params.token, request.params.itemId));
});
route("post", "/api/telegram/miniapp/draft/:token/contact", async (request, response) => {
  apiData(response, await telegramMiniApp.beginContactShare(miniAppInitData(request), request.params.token), 202);
});
route("put", "/api/telegram/miniapp/draft/:token/delivery", async (request, response) => {
  apiData(response, await telegramMiniApp.setDelivery(miniAppInitData(request), request.params.token, request.body || {}));
});
route("post", "/api/telegram/miniapp/draft/:token/submit", async (request, response) => {
  apiData(response, await telegramMiniApp.submit(miniAppInitData(request), request.params.token, request.body || {}), 201);
});
route("get", "/api/telegram/miniapp/uzpost/offices", async (request, response) => {
  apiData(response, await telegramMiniApp.listUzpostOffices());
});
route("get", "/api/telegram/miniapp/uzpost/offices/:index", async (request, response) => {
  apiData(response, await telegramMiniApp.officeDetail(request.params.index));
});

route("patch", "/api/orders/:id", requireAuth, requireStoreOwner, async (request, response) => {
  const orderId = positiveId(request.params.id);
  if (!orderId) return apiMessage(response, 'Buyurtma raqami noto‘g‘ri.', 400);
  const status = request.body?.status;
  if (!['confirmed', 'rejected'].includes(status)) return apiMessage(response, 'Buyurtma holati noto‘g‘ri.', 400);
  apiData(response, await telegramOrders.setStatus(currentStoreId(request), orderId, status, request.user.id));
});

route("post", "/api/integrations/telegram/connect", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const challenge = await telegramConnections.start(currentStoreId(request), request.user.id, request.body?.channel);
  apiData(response, challenge, 201);
});

route("patch", "/api/integrations/telegram", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  if (typeof request.body?.autoPublish !== 'boolean') return apiMessage(response, 'autoPublish must be a boolean.', 400);
  await telegramConnections.setAutoPublish(currentStoreId(request), request.body.autoPublish);
  apiData(response, await telegramConnections.status(currentStoreId(request)));
});

route("delete", "/api/integrations/telegram", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  await telegramConnections.disconnect(currentStoreId(request));
  apiData(response, await telegramConnections.status(currentStoreId(request)));
});

route("get", "/api/integrations/telegram/jobs", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  apiData(response, await publishingHistory(pool, currentStoreId(request)));
});

route("post", "/api/integrations/telegram/jobs/:id/retry", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const jobId = positiveId(request.params.id);
  if (!jobId) return apiMessage(response, 'Invalid publication ID.', 400);
  await retryFailedJob(pool, currentStoreId(request), jobId, request.body?.confirmNotPublished === true);
  apiData(response, { queued: true });
});

route("post", "/api/integrations/telegram/jobs/:id/retry-edit", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const jobId = positiveId(request.params.id);
  if (!jobId) return apiMessage(response, 'Invalid publication ID.', 400);
  await retryFailedEdit(pool, currentStoreId(request), jobId);
  apiData(response, { queued: true });
});

route("get", "/api/integrations/instagram", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  apiData(response, await instagramAccounts.status(currentStoreId(request)));
});

route("post", "/api/integrations/instagram/connect", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const accountId = request.body?.accountId == null ? null : positiveId(request.body.accountId);
  if (request.body?.accountId != null && !accountId) return apiMessage(response, 'Invalid Instagram account.', 400);
  apiData(response, await instagramAccounts.start(currentStoreId(request), request.user.id, request.user.sessionVersion, accountId));
});

route("get", "/api/integrations/instagram/callback", async (request, response) => {
  response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" });
  let connected = false;
  try { connected = await instagramAccounts.callback(request.query); }
  catch { /* The store-scoped status endpoint provides the sanitized failure. */ }
  const message = connected ? 'Instagram ulandi. Ombor ilovasiga qayting.' : 'Instagram ulanmagan. Ombor ilovasiga qaytib, qayta urinib ko‘ring.';
  response.status(connected ? 200 : 400).type('html').send(`<!doctype html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ombor · Instagram</title><body style="background:#101a17;color:#f0f5f1;font:18px system-ui;padding:32px"><h1>Instagram</h1><p>${message}</p></body></html>`);
});

route("patch", "/api/integrations/instagram/accounts/:id", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const accountId = positiveId(request.params.id);
  if (!accountId || typeof request.body?.autoPublish !== 'boolean') return apiMessage(response, 'Invalid Instagram account or publishing preference.', 400);
  await instagramAccounts.setAutoPublish(currentStoreId(request), request.user.id, accountId, request.body.autoPublish);
  apiData(response, await instagramAccounts.status(currentStoreId(request)));
});

route("delete", "/api/integrations/instagram/accounts/:id", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const accountId = positiveId(request.params.id);
  if (!accountId) return apiMessage(response, 'Invalid Instagram account.', 400);
  await instagramAccounts.disconnect(currentStoreId(request), request.user.id, accountId);
  apiData(response, await instagramAccounts.status(currentStoreId(request)));
});

route("get", "/api/integrations/instagram/draft/:id", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const productId = positiveId(request.params.id);
  if (!productId) return apiMessage(response, 'Invalid product.', 400);
  apiData(response, { ...await instagramPublishing.draft(currentStoreId(request), productId), requestKey: crypto.randomUUID() });
});

route("get", "/api/integrations/instagram/jobs", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  apiData(response, await instagramPublishing.history(currentStoreId(request)));
});

route("post", "/api/integrations/instagram/jobs", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  apiData(response, await instagramPublishing.create(currentStoreId(request), request.user.id, request.body), 201);
});

route("post", "/api/integrations/instagram/jobs/:id/cancel", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const jobId = positiveId(request.params.id);
  if (!jobId) return apiMessage(response, 'Invalid publication ID.', 400);
  await instagramPublishing.cancel(currentStoreId(request), jobId);
  apiData(response, { cancelled: true });
});

route("post", "/api/integrations/instagram/jobs/:id/retry", requireAuth, requireStoreOwner, requireStoreOwnerRole, async (request, response) => {
  const jobId = positiveId(request.params.id);
  if (!jobId) return apiMessage(response, 'Invalid publication ID.', 400);
  await instagramPublishing.retry(currentStoreId(request), jobId, request.body?.confirmNotPublished === true);
  apiData(response, { queued: true });
});

route("get", "/api/meta", requireAuth, requireStoreOwner, async (_request, response, next) => {
  try {
    const [colours] = await pool.execute("SELECT colour_name AS colour FROM colours ORDER BY colour_name");
    const [materials] = await pool.execute("SELECT material_type AS material FROM materials ORDER BY material_type");

    apiData(response, {
      types: SHOE_TYPES,
      shoeTypes: SHOE_TYPES,
      seasons: SEASONS,
      sizes: SIZES,
      colours: colours.map((row) => row.colour),
      materials: materials.map((row) => row.material)
    });
  } catch (error) {
    next(error);
  }
});

route("post", "/api/uploads/temp", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  try {
    const image = normalizeImages([request.body?.image])[0];
    if (!image?.data) {
      apiMessage(response, "Rasm yuklash uchun fayl tanlang.", 400);
      return;
    }

    apiData(response, await saveTempImageFile(image), 201);
  } catch (error) {
    next(error);
  }
});

route("delete", "/api/uploads/temp/:tempId", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  try {
    await deleteTempImageFile(request.params.tempId);
    apiData(response, { deleted: true });
  } catch (error) {
    next(error);
  }
});

// New sold-product feature code starts.
route("post", "/api/inventory/sold", requireAuth, requireStoreOwner, async (request, response, next) => {
  const validation = validateSoldProductPayload(request.body);
  if (validation.error) {
    apiMessage(response, validation.error, 400);
    return;
  }

  const sale = validation.sale;
  const soldAt = databaseTimestamp(clock());
  const storeId = currentStoreId(request);
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    if (sale.saleType === "box") {
      const boxStock = await findBoxStockForSale(connection, sale, storeId);

      if (!boxStock) {
        await connection.rollback();
        apiMessage(response, "Mahsulot mavjud emas.", 404);
        return;
      }

      if (Number(boxStock.quantity || 0) < sale.quantity) {
        await connection.rollback();
        apiMessage(response, "Ochilmagan qutilar yetarli emas.", 400);
        return;
      }

      const saleUserId = await userIdForSale(connection, request);
      if (!saleUserId) {
        await connection.rollback();
        apiMessage(response, "Sotuv tarixi uchun sotuvchi topilmadi.", 403);
        return;
      }

      const pairCount = pairCountFromSizeRange(boxStock.sizeRange);
      const landingPrice = Number(boxStock.landingPrice || 0) * pairCount;
      const remainingQuantity = Number(boxStock.quantity) - sale.quantity;

      await connection.execute(
        `INSERT INTO sold_products_box
           (store_id, seller_user_id, box_stock_id, quantity, sold_price, landing_price, sold_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [storeId, saleUserId, boxStock.id, sale.quantity, sale.boxPrice, landingPrice, soldAt]
      );

      await connection.execute("UPDATE box_stock SET quantity = ?, updated_at = NOW() WHERE id = ?", [
        remainingQuantity,
        boxStock.id
      ]);
      await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [boxStock.productVariantId]);
      await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [boxStock.productId]);
      await enqueueProductEdit(connection, storeId, boxStock.productId);
      await connection.commit();

      response.json({
        success: true,
        message: "Quti sotuv saqlandi",
        remaining_quantity: remainingQuantity,
        opened_box: false
      });
      return;
    }

    const [matches] = await connection.execute(
      `SELECT
         p.id AS productId,
         pv.landing_price AS landingPrice,
         pv.id AS productVariantId,
         i.id AS inventoryId,
         i.quantity
       FROM products p
       INNER JOIN product_variant pv ON pv.product_id = p.id
       INNER JOIN colours c ON c.id = pv.colour_id
       INNER JOIN materials m ON m.id = pv.material_id
       INNER JOIN inventory i ON i.product_variant_id = pv.id
       WHERE p.art_no = ?
         AND c.colour_name = ?
         AND m.material_type = ?
         AND i.size = ?
         AND i.store_id = ?
       ORDER BY p.updated_at DESC, p.created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [sale.artNo, sale.colourName, sale.materialType, sale.size, storeId]
    );

    const match = matches[0];
    let saleMatch = match;

    if (!saleMatch || Number(saleMatch.quantity || 0) < sale.quantity) {
      const variant = await findSaleVariant(connection, sale, storeId);

      if (!variant) {
        await connection.rollback();
        apiMessage(response, "Mahsulot mavjud emas.", 404);
        return;
      }

      const boxStock = await findOpenableBoxStock(
        connection,
        variant.productVariantId,
        sale.size,
        storeId,
        sale.openBoxIfNeeded
      );

      if (!boxStock) {
        await connection.rollback();
        apiMessage(response, "Mahsulot mavjud emas.", 404);
        return;
      }

      if (!sale.openBoxIfNeeded) {
        await connection.rollback();
        response.status(409).json({
          success: false,
          requiresBoxOpen: true,
          message: "Bu razmer ochilmagan quti zaxirasida bor. Bitta quti ochilsinmi?",
          boxStock: {
            id: boxStock.id,
            quantity: Number(boxStock.quantity || 0),
            sizeRange: boxStock.sizeRange
          }
        });
        return;
      }

      await openBoxStockInTransaction(connection, boxStock, storeId);

      const [openedMatches] = await connection.execute(
        `SELECT
           p.id AS productId,
           pv.landing_price AS landingPrice,
           pv.id AS productVariantId,
           i.id AS inventoryId,
           i.quantity
         FROM products p
         INNER JOIN product_variant pv ON pv.product_id = p.id
         INNER JOIN inventory i ON i.product_variant_id = pv.id
         WHERE pv.id = ?
           AND i.size = ?
           AND i.store_id = ?
         LIMIT 1
         FOR UPDATE`,
        [variant.productVariantId, sale.size, storeId]
      );

      saleMatch = openedMatches[0];
    }

    if (!saleMatch || Number(saleMatch.quantity || 0) < sale.quantity) {
      await connection.rollback();
      apiMessage(response, "Quti ochilgandan keyin ham omborda yetarli miqdor yo'q.", 400);
      return;
    }

    const saleUserId = await userIdForSale(connection, request);
    if (!saleUserId) {
      await connection.rollback();
      apiMessage(response, "Sotuv tarixi uchun sotuvchi topilmadi.", 403);
      return;
    }

    for (let index = 0; index < sale.quantity; index += 1) {
      await connection.execute(
        `INSERT INTO sold_products_pair
           (store_id, seller_user_id, product_variant_id, size, sold_price, landing_price, sold_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [storeId, saleUserId, saleMatch.productVariantId, sale.size, sale.soldPrice, saleMatch.landingPrice, soldAt]
      );
    }

    const remainingQuantity = Number(saleMatch.quantity) - sale.quantity;
    if (remainingQuantity > 0) {
      await connection.execute("UPDATE inventory SET quantity = ?, updated_at = NOW() WHERE id = ?", [
        remainingQuantity,
        saleMatch.inventoryId
      ]);
    } else {
      await connection.execute("DELETE FROM inventory WHERE id = ?", [saleMatch.inventoryId]);
    }

    await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [saleMatch.productVariantId]);
    await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [saleMatch.productId]);
    await enqueueProductEdit(connection, storeId, saleMatch.productId);
    await connection.commit();

    response.json({
      success: true,
      message: sale.openBoxIfNeeded ? "Quti ochildi va mahsulot sotilgan deb belgilandi" : "Mahsulot sotilgan deb belgilandi",
      remaining_quantity: remainingQuantity,
      opened_box: sale.openBoxIfNeeded
    });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

route("get", "/api/sold-products", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const dateRange = resolveLocalDateRange(request.query.date, appTimeZone, clock());
    if (!dateRange) {
      apiMessage(response, "To'g'ri sana kiritilishi kerak.", 400);
      return;
    }
    const saleDate = dateRange.date;

    const sellerOnly = !canViewLandingPrice(request);
    const storeId = currentStoreId(request);
    const boxSoldPriceExpression = (await columnExists("sold_products_box", "overall_price"))
      ? "spb.overall_price"
      : "(spb.sold_price * spb.quantity)";
    const queryParams = sellerOnly
      ? [storeId, dateRange.start, dateRange.end, request.user.id, storeId, dateRange.start, dateRange.end, request.user.id]
      : [storeId, dateRange.start, dateRange.end, storeId, dateRange.start, dateRange.end];
    const [rows] = await pool.execute(
      `SELECT *
       FROM (
         SELECT
           spp.id AS saleId,
           CONCAT('pair-', spp.id) AS id,
           'pair' AS saleType,
           spp.size,
           1 AS quantity,
           spp.sold_price AS soldPrice,
           spp.landing_price AS landingPrice,
           spp.sold_at AS soldAt,
           spp.isCancelled AS isCancelled,
           p.art_no AS artNo,
           p.name,
           st.type,
           c.colour_name AS colour,
           m.material_type AS material,
           COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.fname, u.lname)), ''), 'Unknown user') AS soldBy,
           (
             SELECT pi.image_path
             FROM product_images pi
             WHERE pi.product_variant_id = pv.id
             ORDER BY pi.sort_order, pi.id
             LIMIT 1
           ) AS imagePath
         FROM sold_products_pair spp
         INNER JOIN product_variant pv ON pv.id = spp.product_variant_id
         INNER JOIN products p ON p.id = pv.product_id
         LEFT JOIN shoe_type st ON st.id = p.type_id
         INNER JOIN colours c ON c.id = pv.colour_id
         INNER JOIN materials m ON m.id = pv.material_id
         LEFT JOIN users u ON u.id = spp.seller_user_id
         WHERE spp.store_id = ?
           AND spp.sold_at >= ?
           AND spp.sold_at < ?
           ${sellerOnly ? "AND spp.seller_user_id = ?" : ""}

         UNION ALL

         SELECT
           spb.id AS saleId,
           CONCAT('box-', spb.id) AS id,
           'box' AS saleType,
           bs.size_range AS size,
           spb.quantity,
           ${boxSoldPriceExpression} AS soldPrice,
           (spb.landing_price * spb.quantity) AS landingPrice,
           spb.sold_at AS soldAt,
           spb.isCancelled AS isCancelled,
           p.art_no AS artNo,
           p.name,
           st.type,
           c.colour_name AS colour,
           m.material_type AS material,
           COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.fname, u.lname)), ''), 'Unknown user') AS soldBy,
           (
             SELECT pi.image_path
             FROM product_images pi
             WHERE pi.product_variant_id = pv.id
             ORDER BY pi.sort_order, pi.id
             LIMIT 1
           ) AS imagePath
         FROM sold_products_box spb
         INNER JOIN box_stock bs ON bs.id = spb.box_stock_id
         INNER JOIN product_variant pv ON pv.id = bs.product_variant_id
         INNER JOIN products p ON p.id = pv.product_id
         LEFT JOIN shoe_type st ON st.id = p.type_id
         INNER JOIN colours c ON c.id = pv.colour_id
         INNER JOIN materials m ON m.id = pv.material_id
         LEFT JOIN users u ON u.id = spb.seller_user_id
         WHERE spb.store_id = ?
           AND spb.sold_at >= ?
           AND spb.sold_at < ?
           ${sellerOnly ? "AND spb.seller_user_id = ?" : ""}
       ) sales
       ORDER BY soldAt DESC, saleId DESC, saleType DESC`,
      queryParams
    );

    apiData(response, {
      date: saleDate,
      viewer: {
        canViewLandingPrice: canViewLandingPrice(request)
      },
      items: rows.map((row) => {
        const { saleId, ...item } = row;
        const quantity = Number(row.quantity || 0);
        const soldPrice = Number(row.soldPrice || 0);
        const landingPrice = Number(row.landingPrice || 0);
        if (![quantity, soldPrice, landingPrice].every(Number.isSafeInteger)) {
          throw new Error("Sale contains a non-whole or unsafe monetary value.");
        }
        return {
          ...item,
          soldAt: localTimestamp(row.soldAt, appTimeZone),
          quantity,
          soldPrice,
          landingPrice: canViewLandingPrice(request) ? landingPrice : null,
          isCancelled: Boolean(row.isCancelled)
        };
      })
    });
  } catch (error) {
    next(error);
  }
});

route("post", "/api/sold-products/:id/cancel", requireAuth, requireStoreOwner, async (request, response, next) => {
  if (!hasStoreManagerAccess(request)) {
    apiMessage(response, "Sotuvni faqat do'kon egasi yoki menejer bekor qilishi mumkin.", 403);
    return;
  }

  const match = cleanText(request.params.id).match(/^(pair|box)-(\d+)$/);
  if (!match) {
    apiMessage(response, "Sotuv yozuvi noto'g'ri.", 400);
    return;
  }

  const [, saleType, saleIdText] = match;
  const saleId = Number(saleIdText);
  const storeId = currentStoreId(request);
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    if (saleType === "pair") {
      const [[sale]] = await connection.execute(
        `SELECT
           spp.id,
           spp.product_variant_id AS productVariantId,
           spp.size,
           spp.isCancelled,
           p.id AS productId
         FROM sold_products_pair spp
         INNER JOIN product_variant pv ON pv.id = spp.product_variant_id
         INNER JOIN products p ON p.id = pv.product_id
         WHERE spp.id = ?
           AND spp.store_id = ?
         LIMIT 1
         FOR UPDATE`,
        [saleId, storeId]
      );

      if (!sale) {
        await connection.rollback();
        apiMessage(response, "Sotuv yozuvi topilmadi.", 404);
        return;
      }

      if (sale.isCancelled) {
        await connection.rollback();
        apiMessage(response, "Bu sotuv allaqachon bekor qilingan.", 409);
        return;
      }

      await addInventoryRows(connection, sale.productVariantId, [{ size: sale.size, quantity: 1 }], storeId);
      const pairCancelColumns = ["isCancelled"];
      if (await columnExists("sold_products_pair", "isCanceled")) {
        pairCancelColumns.push("isCanceled");
      }
      await connection.execute(
        `UPDATE sold_products_pair
         SET ${pairCancelColumns.map((columnName) => `\`${columnName}\` = TRUE`).join(", ")}
         WHERE id = ?`,
        [sale.id]
      );
      await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [sale.productVariantId]);
      await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [sale.productId]);
      await enqueueProductEdit(connection, storeId, sale.productId);
      await connection.commit();

      apiData(response, { id: request.params.id, isCancelled: true, restoredQuantity: 1 });
      return;
    }

    const [[sale]] = await connection.execute(
      `SELECT
         spb.id,
         spb.box_stock_id AS boxStockId,
         spb.quantity,
         spb.isCancelled,
         bs.product_variant_id AS productVariantId,
         p.id AS productId
       FROM sold_products_box spb
       INNER JOIN box_stock bs ON bs.id = spb.box_stock_id
       INNER JOIN product_variant pv ON pv.id = bs.product_variant_id
       INNER JOIN products p ON p.id = pv.product_id
       WHERE spb.id = ?
         AND spb.store_id = ?
       LIMIT 1
       FOR UPDATE`,
      [saleId, storeId]
    );

    if (!sale) {
      await connection.rollback();
      apiMessage(response, "Sotuv yozuvi topilmadi.", 404);
      return;
    }

    if (sale.isCancelled) {
      await connection.rollback();
      apiMessage(response, "Bu sotuv allaqachon bekor qilingan.", 409);
      return;
    }

    await connection.execute("UPDATE box_stock SET quantity = quantity + ?, updated_at = NOW() WHERE id = ?", [
      sale.quantity,
      sale.boxStockId
    ]);
    await connection.execute("UPDATE sold_products_box SET isCancelled = TRUE WHERE id = ?", [sale.id]);
    await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [sale.productVariantId]);
    await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [sale.productId]);
    await enqueueProductEdit(connection, storeId, sale.productId);
    await connection.commit();

    apiData(response, { id: request.params.id, isCancelled: true, restoredQuantity: Number(sale.quantity || 0) });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});
// New sold-product feature code ends.

route("get", "/api/products", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const storeId = currentStoreId(request);
    const [rows] = await pool.execute(
      `SELECT
         p.id,
         pv.id AS variantId
       FROM products p
       INNER JOIN product_variant pv ON pv.product_id = p.id
       LEFT JOIN inventory i ON i.product_variant_id = pv.id AND i.store_id = ?
       WHERE pv.store_id = ?
       GROUP BY p.id, pv.id
       ORDER BY p.updated_at DESC, p.created_at DESC, pv.updated_at DESC, pv.created_at DESC`,
      [storeId, storeId]
    );

    const products = (await Promise.all(rows.map((row) => fetchProduct(row.id, storeId, row.variantId))))
      .filter(Boolean)
      .map((product) => productForClient(request, product));
    apiData(response, products);
  } catch (error) {
    next(error);
  }
});

route("get", "/api/products/match", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const artNo = cleanText(request.query.artNo);
    const colour = cleanText(request.query.colour);
    const material = cleanText(request.query.material);

    if (!artNo || !colour || !material) {
      apiData(response, []);
      return;
    }

    const storeId = currentStoreId(request);
    const match = await findMatchingProductByText(artNo, colour, material, storeId);
    if (!match) {
      apiData(response, []);
      return;
    }

    apiData(response, [productForClient(request, await fetchProduct(match.productId, storeId, match.variantId))].filter(Boolean));
  } catch (error) {
    next(error);
  }
});

route("get", "/api/products/lookup", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const artNo = cleanText(request.query.artNo);

    if (!artNo) {
      apiData(response, null);
      return;
    }

    const lookup = await fetchProductLookupByArtNo(artNo, currentStoreId(request));
    if (lookup?.product && !canViewLandingPrice(request)) {
      lookup.product.landingPrice = null;
    }
    apiData(response, lookup);
  } catch (error) {
    next(error);
  }
});

route("post", "/api/products/prices", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const validation = validatePriceUpdatePayload(request.body);
  if (validation.error) {
    apiMessage(response, validation.error, 400);
    return;
  }

  const data = validation.priceUpdate;
  const storeId = currentStoreId(request);
  const assignments = [];
  const values = [];

  if (data.landingPrice !== undefined) {
    assignments.push("pv.landing_price = ?");
    values.push(data.landingPrice);
  }

  if (data.sellingPrice !== undefined) {
    assignments.push("pv.price = ?");
    values.push(data.sellingPrice);
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [updated] = await connection.execute(
      `UPDATE product_variant pv
       INNER JOIN products p ON p.id = pv.product_id
       SET ${assignments.join(", ")}, pv.updated_at = NOW(), p.updated_at = NOW()
       WHERE p.art_no = ?
         AND pv.store_id = ?`,
      [...values, data.artNo, storeId]
    );

    if (!updated.affectedRows) {
      await connection.rollback();
      apiMessage(response, "Bu art no bo'yicha mahsulot topilmadi.", 404);
      return;
    }

    if (data.sellingPrice !== undefined) {
      const [articles] = await connection.execute('SELECT DISTINCT p.id FROM products p JOIN product_variant pv ON pv.product_id=p.id WHERE p.art_no=? AND pv.store_id=?', [data.artNo, storeId]);
      for (const article of articles) await enqueueProductEdit(connection, storeId, article.id);
    }
    await connection.commit();
    apiData(response, {
      artNo: data.artNo,
      updatedVariants: updated.affectedRows,
      lookup: await fetchProductLookupByArtNo(data.artNo, storeId)
    });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

route("post", "/api/box-stock/:id/open", requireAuth, requireStoreOwner, async (request, response, next) => {
  const boxStockId = Number(request.params.id);

  if (!Number.isSafeInteger(boxStockId) || boxStockId <= 0) {
    apiMessage(response, "Quti zaxirasi noto'g'ri tanlangan.", 400);
    return;
  }

  try {
    const storeId = currentStoreId(request);
    const opened = await openBoxStock(boxStockId, storeId);
    const product = await fetchProduct(opened.productId, storeId, opened.productVariantId);

    apiData(response, {
      opened,
      product: product ? productForClient(request, product) : null
    });
  } catch (error) {
    next(error);
  }
});

route("put", "/api/products/:id/pair-inventory", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const productId = Number(request.params.id);
  const variantId = Number(request.body?.variantId || 0);
  const inventory = normalizeInventoryRows(request.body?.inventory);
  const storeId = currentStoreId(request);
  const connection = await pool.getConnection();

  if (!Number.isSafeInteger(productId) || productId <= 0) {
    apiMessage(response, "Mahsulot noto'g'ri tanlangan.", 400);
    return;
  }

  try {
    await connection.beginTransaction();

    const existing = await findEditableProductVariant(connection, productId, variantId, storeId);
    if (!existing) {
      await connection.rollback();
      apiMessage(response, "Mahsulot topilmadi.", 404);
      return;
    }

    await writeInventoryRows(connection, existing.variantId, inventory, storeId);
    await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [existing.variantId]);
    await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [existing.productId]);
    await enqueueProductEdit(connection, storeId, existing.productId);
    await connection.commit();

    apiData(response, productForClient(request, await fetchProduct(existing.productId, storeId, existing.variantId)));
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

route("put", "/api/products/:id/box-stock", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const productId = Number(request.params.id);
  const variantId = Number(request.body?.variantId || 0);
  const boxes = Array.isArray(request.body?.boxes) ? request.body.boxes : [];
  const storeId = currentStoreId(request);
  const connection = await pool.getConnection();

  if (!Number.isSafeInteger(productId) || productId <= 0) {
    apiMessage(response, "Mahsulot noto'g'ri tanlangan.", 400);
    return;
  }

  try {
    await connection.beginTransaction();

    const existing = await findEditableProductVariant(connection, productId, variantId, storeId);
    if (!existing) {
      await connection.rollback();
      apiMessage(response, "Mahsulot topilmadi.", 404);
      return;
    }

    const [currentBoxes] = await connection.execute(
      "SELECT id FROM box_stock WHERE product_variant_id = ? AND store_id = ? AND quantity > 0 FOR UPDATE",
      [existing.variantId, storeId]
    );
    const submittedExistingIds = new Set();

    for (const box of boxes) {
      const boxId = Number(box.id || 0);
      const quantity = parseNonNegativeInteger(box.quantity);
      if (quantity === null) {
        await connection.rollback();
        apiMessage(response, "Quti soni 0 yoki undan katta butun son bo'lishi kerak.", 400);
        return;
      }

      const sizeRange = normalizeSizeRange(box.sizeRange);

      if (boxId > 0) {
        submittedExistingIds.add(boxId);
        const [[currentBox]] = await connection.execute(
          "SELECT id FROM box_stock WHERE id = ? AND product_variant_id = ? AND store_id = ? FOR UPDATE",
          [boxId, existing.variantId, storeId]
        );

        if (!currentBox) {
          await connection.rollback();
          apiMessage(response, "Quti zaxirasi topilmadi.", 404);
          return;
        }

        if (quantity === 0) {
          await connection.execute("UPDATE box_stock SET quantity = 0, updated_at = NOW() WHERE id = ?", [boxId]);
        } else {
          await connection.execute("UPDATE box_stock SET size_range = ?, quantity = ?, updated_at = NOW() WHERE id = ?", [
            sizeRange,
            quantity,
            boxId
          ]);
        }
        continue;
      }

      if (quantity > 0) {
        await writeBoxStockRow(connection, existing.variantId, inventoryFromSizeRange(sizeRange), quantity, storeId);
      }
    }

    for (const currentBox of currentBoxes) {
      if (!submittedExistingIds.has(Number(currentBox.id))) {
        await connection.execute("UPDATE box_stock SET quantity = 0, updated_at = NOW() WHERE id = ?", [currentBox.id]);
      }
    }

    await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [existing.variantId]);
    await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [existing.productId]);
    await enqueueProductEdit(connection, storeId, existing.productId);
    await connection.commit();

    apiData(response, productForClient(request, await fetchProduct(existing.productId, storeId, existing.variantId)));
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

route("post", "/api/stock-additions/:id/cancel", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const additionId = Number(request.params.id);
  const storeId = currentStoreId(request);
  const connection = await pool.getConnection();

  if (!Number.isSafeInteger(additionId) || additionId <= 0) {
    apiMessage(response, "Qo'shilgan zaxira yozuvi noto'g'ri.", 400);
    return;
  }

  try {
    await connection.beginTransaction();

    const [[addition]] = await connection.execute(
      `SELECT
         sa.id,
         sa.product_variant_id AS variantId,
         sa.stock_type AS stockType,
         sa.size,
         sa.size_range AS sizeRange,
         sa.quantity,
         sa.box_stock_id AS boxStockId,
         sa.isCancelled,
         p.id AS productId
       FROM stock_additions sa
       INNER JOIN product_variant pv ON pv.id = sa.product_variant_id
       INNER JOIN products p ON p.id = pv.product_id
       WHERE sa.id = ?
         AND sa.store_id = ?
       LIMIT 1
       FOR UPDATE`,
      [additionId, storeId]
    );

    if (!addition) {
      await connection.rollback();
      apiMessage(response, "Qo'shilgan zaxira yozuvi topilmadi.", 404);
      return;
    }

    if (addition.isCancelled) {
      await connection.rollback();
      apiMessage(response, "Bu qo'shish allaqachon bekor qilingan.", 409);
      return;
    }

    if (addition.stockType === "box") {
      const [[boxStock]] = await connection.execute(
        "SELECT id, quantity FROM box_stock WHERE id = ? AND product_variant_id = ? AND store_id = ? FOR UPDATE",
        [addition.boxStockId, addition.variantId, storeId]
      );

      if (!boxStock || Number(boxStock.quantity || 0) < Number(addition.quantity || 0)) {
        await connection.rollback();
        apiMessage(response, "Bekor qilish uchun quti zaxirasi yetarli emas.", 409);
        return;
      }

      await connection.execute("UPDATE box_stock SET quantity = quantity - ?, updated_at = NOW() WHERE id = ?", [
        addition.quantity,
        boxStock.id
      ]);
    } else {
      const [[inventoryRow]] = await connection.execute(
        "SELECT id, quantity FROM inventory WHERE product_variant_id = ? AND store_id = ? AND size = ? FOR UPDATE",
        [addition.variantId, storeId, addition.size]
      );

      if (!inventoryRow || Number(inventoryRow.quantity || 0) < Number(addition.quantity || 0)) {
        await connection.rollback();
        apiMessage(response, "Bekor qilish uchun juft zaxira yetarli emas.", 409);
        return;
      }

      const remainingQuantity = Number(inventoryRow.quantity) - Number(addition.quantity);
      if (remainingQuantity > 0) {
        await connection.execute("UPDATE inventory SET quantity = ?, updated_at = NOW() WHERE id = ?", [
          remainingQuantity,
          inventoryRow.id
        ]);
      } else {
        await connection.execute("DELETE FROM inventory WHERE id = ?", [inventoryRow.id]);
      }
    }

    await connection.execute("UPDATE stock_additions SET isCancelled = TRUE WHERE id = ?", [addition.id]);
    await connection.execute("UPDATE product_variant SET updated_at = NOW() WHERE id = ?", [addition.variantId]);
    await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [addition.productId]);
    await enqueueProductEdit(connection, storeId, addition.productId);
    await connection.commit();

    apiData(response, {
      addition: {
        id: addition.id,
        isCancelled: true,
        restoredQuantity: Number(addition.quantity || 0)
      },
      product: productForClient(request, await fetchProduct(addition.productId, storeId, addition.variantId))
    });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

route("get", "/api/products/suggestions", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const q = cleanText(request.query.q);
    const limitText = request.query.limit;
    if (!q || Array.from(q).length > 100) {
      apiMessage(response, "Qidiruv matni 1-100 ta belgi bo'lishi kerak.", 400);
      return;
    }
    if (limitText !== undefined && !/^(?:[1-9]|1\d|20)$/.test(String(limitText))) {
      apiMessage(response, "Limit 1 dan 20 gacha bo'lgan butun son bo'lishi kerak.", 400);
      return;
    }

    const limit = limitText === undefined ? 6 : Number(limitText);
    const escaped = escapeLikeText(q);
    const substring = `%${escaped}%`;
    const prefix = `${escaped}%`;
    const storeId = currentStoreId(request);
    const [rows] = await pool.execute(
      `SELECT
         p.id,
         pv.id AS variantId,
         p.art_no AS artNo,
         p.name,
         st.type,
         (
           SELECT GROUP_CONCAT(ps.season ORDER BY ps.season SEPARATOR ',')
           FROM product_seasons ps
           WHERE ps.product_id = p.id
         ) AS seasonValues,
         c.colour_name AS colour,
         m.material_type AS material,
         pv.price,
         pv.landing_price AS landingPrice,
         (
           SELECT pi.image_path
           FROM product_images pi
           WHERE pi.product_variant_id = pv.id
           ORDER BY pi.sort_order, pi.id
           LIMIT 1
         ) AS primaryImagePath
       FROM product_variant pv
       INNER JOIN products p ON p.id = pv.product_id
       LEFT JOIN shoe_type st ON st.id = p.type_id
       INNER JOIN colours c ON c.id = pv.colour_id
       INNER JOIN materials m ON m.id = pv.material_id
       WHERE pv.store_id = ?
         AND (
           p.art_no LIKE ? ESCAPE '!'
           OR p.name LIKE ? ESCAPE '!'
           OR c.colour_name LIKE ? ESCAPE '!'
           OR m.material_type LIKE ? ESCAPE '!'
         )
       ORDER BY
         CASE
           WHEN p.art_no = ? THEN 0
           WHEN p.art_no LIKE ? ESCAPE '!' THEN 1
           ELSE 2
         END,
         pv.id
       LIMIT ?`,
      [storeId, substring, substring, substring, substring, q, prefix, limit]
    );

    const canSeeCost = canViewLandingPrice(request);
    apiData(response, {
      items: rows.map((row) => {
        const price = Number(row.price);
        const landingPrice = Number(row.landingPrice);
        if (!Number.isSafeInteger(price) || !Number.isSafeInteger(landingPrice)) {
          throw new Error("Product contains a non-whole or unsafe monetary value.");
        }
        return {
          id: Number(row.id),
          variantId: Number(row.variantId),
          artNo: row.artNo,
          name: row.name,
          type: row.type,
          seasons: seasonsForClient(row.seasonValues),
          colour: row.colour,
          material: row.material,
          price,
          landingPrice: canSeeCost ? landingPrice : null,
          primaryImagePath: row.primaryImagePath || null
        };
      })
    });
  } catch (error) {
    next(error);
  }
});

route("get", "/api/products/:id", requireAuth, requireStoreOwner, async (request, response, next) => {
  try {
    const product = await fetchProduct(request.params.id, currentStoreId(request));
    if (!product) {
      apiMessage(response, "Mahsulot topilmadi.", 404);
      return;
    }
    apiData(response, productForClient(request, product));
  } catch (error) {
    next(error);
  }
});

route("post", "/api/products", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const payload = request.body ?? {};
  const publish = payload.publish !== false;
  const batch = Object.hasOwn(payload, "variants");
  const variants = batch ? payload.variants : [payload];
  if (!Array.isArray(variants) || !variants.length || variants.length > 50) {
    return apiMessage(response, "Enter between 1 and 50 variants.", 400);
  }

  const validated = variants.map((variant) => validateProductPayload({
    ...payload,
    colour: typeof variant?.colour === "string" ? variant.colour : "",
    material: typeof variant?.material === "string" ? variant.material : ""
  }));
  const invalid = validated.find((entry) => entry.error);
  if (invalid) return apiMessage(response, invalid.error, 400);

  const storeId = currentStoreId(request);
  const actingUserId = request.user?.id || null;
  const connection = await pool.getConnection();
  const fileChanges = { createdPaths: [], obsoletePaths: [] };
  const results = [];
  const seen = new Set();
  const newStoreArticles = new Set();

  try {
    await connection.beginTransaction();
    const brandId = await getOrCreateLookup(connection, "brands", "id", "brand_name", defaultBrandName);
    const typeId = await getOrCreateLookup(connection, "shoe_type", "id", "type", validated[0].product.type);

    for (const [variantIndex, { product: data }] of validated.entries()) {
      const colourId = await getOrCreateLookup(connection, "colours", "id", "colour_name", data.colour);
      const materialId = await getOrCreateLookup(connection, "materials", "id", "material_type", data.material);
      const pair = `${colourId}:${materialId}`;
      if (seen.has(pair)) {
        throw Object.assign(new Error("duplicateVariant"), { expose: true, statusCode: 400 });
      }
      seen.add(pair);

      const existing = await findMatchingProductVariant(connection, data, colourId, materialId, storeId);
      let productId;
      let variantId;
      let imageOrder = 0;
      let stockChange;

      if (existing) {
        ({ productId, variantId } = existing);
        await connection.execute(
          "UPDATE product_variant SET price = ?, landing_price = ?, updated_at = NOW() WHERE id = ?",
          [data.price, data.landingPrice, variantId]
        );
        stockChange = await addStockRowsForProduct(connection, variantId, data.inventory, storeId, data.boxQuantity);
        const [[order]] = await connection.execute(
          "SELECT COALESCE(MAX(sort_order), -1) + 1 AS nextOrder FROM product_images WHERE product_variant_id = ?",
          [variantId]
        );
        imageOrder = Number(order.nextOrder);
        await connection.execute("UPDATE products SET updated_at = NOW() WHERE id = ?", [productId]);
      } else {
        const existingProduct = await findProductByArtNo(connection, data.artNo);
        if (existingProduct) {
          productId = existingProduct.productId;
          await connection.execute(
            "UPDATE products SET name = ?, type_id = ?, updated_at = NOW() WHERE id = ?",
            [data.name || data.artNo, typeId, productId]
          );
        } else {
          const [insert] = await connection.execute(
            "INSERT INTO products (art_no, name, brand_id, type_id, created_at, updated_at) VALUES (?, ?, ?, ?, NOW(), NOW())",
            [data.artNo, data.name || data.artNo, brandId, typeId]
          );
          productId = insert.insertId;
        }
        const [[previousVariant]] = await connection.execute(
          'SELECT id FROM product_variant WHERE product_id=? AND store_id=? LIMIT 1',
          [productId, storeId]
        );
        if (!previousVariant) newStoreArticles.add(productId);
        const [insert] = await connection.execute(
          "INSERT INTO product_variant (product_id, store_id, colour_id, material_id, price, landing_price, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())",
          [productId, storeId, colourId, materialId, data.price, data.landingPrice]
        );
        variantId = insert.insertId;
        await writeProductSeasons(connection, productId, data.seasons);
        stockChange = await writeStockRowsForProduct(connection, variantId, data.inventory, storeId, data.boxQuantity);
      }

      await recordStockAddition(connection, variantId, storeId, actingUserId, stockChange);
      // Photos belong to the article, not to an individual colour/material
      // variant. Store the submitted set only on the first variant; reads for
      // every variant resolve that same canonical image set.
      if (variantIndex === 0) {
        await saveProductImages(connection, variantId, data.images, imageOrder, fileChanges, { copyTemp: true });
      }
      results.push({ productId, variantId, inventoryIncremented: Boolean(existing) });
    }

    if (publish) {
      for (const productId of newStoreArticles) {
        await enqueueNewProduct(connection, storeId, productId);
        await enqueueInstagramProduct(connection, instagram, storeId, productId);
      }
    }
    for (const productId of new Set(results.map(result => result.productId))) {
      if (!newStoreArticles.has(productId)) await enqueueProductEdit(connection, storeId, productId);
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    await cleanupUploadedImageFiles(fileChanges.createdPaths);
    return next(error);
  } finally {
    connection.release();
  }

  const tempIds = new Set(validated[0].product.images.map((image) => image.tempId).filter(Boolean));
  for (const tempId of tempIds) {
    await deleteTempImageFile(tempId).catch((error) => logger.error(error));
  }
  const products = await Promise.all(results.map(async ({ productId, variantId, inventoryIncremented }) => {
    const product = await fetchProduct(productId, storeId, variantId);
    return inventoryIncremented ? { ...product, inventoryIncremented } : product;
  }));
  const status = results.every((result) => result.inventoryIncremented) ? 200 : 201;
  apiData(response, batch ? { variants: products } : products[0], status);
});

route("put", "/api/products/:id", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const validation = validateProductPayload(request.body);
  if (validation.error) {
    apiMessage(response, validation.error, 400);
    return;
  }

  const data = validation.product;
  const productId = Number(request.params.id);
  const storeId = currentStoreId(request);
  const connection = await pool.getConnection();
  const fileChanges = { createdPaths: [], obsoletePaths: [] };
  let committed = false;

  try {
    await connection.beginTransaction();

    const requestedVariantId = Number(request.body?.variantId || 0);
    const existing = await findEditableProductVariant(connection, productId, requestedVariantId, storeId);

    if (!existing) {
      await connection.rollback();
      apiMessage(response, "Mahsulot topilmadi.", 404);
      return;
    }

    const brandId = await getOrCreateLookup(connection, "brands", "id", "brand_name", defaultBrandName);
    const typeId = await getOrCreateLookup(connection, "shoe_type", "id", "type", data.type);
    const colourId = await getOrCreateLookup(connection, "colours", "id", "colour_name", data.colour);
    const materialId = await getOrCreateLookup(connection, "materials", "id", "material_type", data.material);

    await connection.execute(
      `UPDATE products
       SET art_no = ?, name = ?, brand_id = ?, type_id = ?, updated_at = NOW()
       WHERE id = ?`,
      [data.artNo, data.name || data.artNo, brandId, typeId, productId]
    );

    const variantId = existing.variantId;
    await connection.execute(
      "UPDATE product_variant SET store_id = ?, colour_id = ?, material_id = ?, updated_at = NOW() WHERE id = ?",
      [storeId, colourId, materialId, variantId]
    );

    await writeProductSeasons(connection, productId, data.seasons);
    if (data.imagesProvided) {
      const [[canonicalImageVariant]] = await connection.execute(
        "SELECT id FROM product_variant WHERE product_id = ? AND store_id = ? ORDER BY id LIMIT 1",
        [productId, storeId]
      );
      await replaceProductImages(connection, canonicalImageVariant?.id || variantId, data.images, fileChanges);
    }
    await enqueueProductEdit(connection, storeId, productId);
    await connection.commit();
    committed = true;
    await cleanupUploadedImageFiles(fileChanges.obsoletePaths);

    apiData(response, await fetchProduct(productId, storeId, variantId));
  } catch (error) {
    if (!committed) {
      await connection.rollback();
      await cleanupUploadedImageFiles(fileChanges.createdPaths);
    }
    next(error);
  } finally {
    connection.release();
  }
});

route("delete", "/api/products/:id", requireAuth, requireStoreOwner, requireStoreManager, async (request, response, next) => {
  const productId = Number(request.params.id);
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [variants] = await connection.execute("SELECT id FROM product_variant WHERE product_id = ?", [productId]);
    const variantIds = variants.map((row) => row.id);
    let deletedRows = 0;

    for (const variantId of variantIds) {
      const [deleted] = await connection.execute(
        "DELETE FROM inventory WHERE product_variant_id = ? AND store_id = ?",
        [variantId, currentStoreId(request)]
      );
      deletedRows += deleted.affectedRows;
    }

    if (deletedRows) await enqueueProductEdit(connection, currentStoreId(request), productId);
    await connection.commit();

    if (!deletedRows) {
      apiMessage(response, "Bu do'konda mahsulot topilmadi.", 404);
      return;
    }

    apiData(response, { id: productId });
  } catch (error) {
    await connection.rollback();
    next(error);
  } finally {
    connection.release();
  }
});

app.use((request, response) => {
  response.status(404).json({ success: false, error: "Not found.", message: "Not found." });
});

app.use(require("./src/http/errors").createErrorHandler({ logger }));

app.locals.cleanupUploads = cleanupStaleTempUploads;
return app;
}

module.exports = { createApp };

if (require.main === module) {
  require("dotenv").config();
  const { readConfig } = require("./src/config");
  const { pool } = require("./src/db");
  const { startServer } = require("./src/runtime");
  const uploads = { rootDir: path.join(__dirname, "public", "uploads"), tempDir: path.join(__dirname, "public", "uploads", "temp") };
  startServer({ createApp, pool, config: readConfig(process.env), uploads,
    checkSchema: require("./src/db/schema-inspection").assertSchemaReady,
    prepareUploads: async () => { await fs.promises.mkdir(uploads.tempDir, { recursive: true }); }
  }).then(({server, close}) => {
    console.log("Inventory app listening on port " + server.address().port);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => close().then(() => process.exit(0)).catch(() => process.exit(1)));
  }).catch(() => {
    console.error("Backend startup failed; check database and configuration.");
    process.exitCode = 1;
  });
}
