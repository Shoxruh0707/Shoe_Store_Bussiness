const SIZES = Array.from({ length: 12 }, (_, index) => String(index + 33));

function availableSizes(product) {
  const sizes = new Set();
  for (const row of product.inventory || []) {
    const size = String(row.size);
    if (Number(row.quantity) > 0 && SIZES.includes(size)) sizes.add(size);
  }
  for (const box of product.boxStock || []) {
    if (!(Number(box.quantity) > 0)) continue;
    for (const token of String(box.sizeRange || '').split(',')) {
      const match = token.trim().match(/^(\d+)(?:\s*-\s*(\d+))?(?:x(\d+))?$/);
      if (!match || (match[3] !== undefined && Number(match[3]) <= 0)) continue;
      const start = SIZES.indexOf(match[1]);
      const end = SIZES.indexOf(match[2] || match[1]);
      if (start < 0 || end < start) continue;
      for (const size of SIZES.slice(start, end + 1)) sizes.add(size);
    }
  }
  return SIZES.filter((size) => sizes.has(size));
}

function hasValue(value) { return value !== undefined && value !== null && String(value).trim() !== ''; }

function formatPrice(value) {
  if (!hasValue(value)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 }) + ' so‘m';
}

function distinctValues(products, field) {
  return [...new Set(products.map((product) => product[field]).filter(hasValue).map(String))];
}

function articleText(variants) {
  const lines = ['✨ Yangi mahsulot'];
  const names = distinctValues(variants, 'name');
  if (names.length) lines.push('👟 ' + names.join(' / '));
  lines.push('', '🎨 Variantlar:');
  for (const variant of variants) {
    const material = hasValue(variant.material) ? String(variant.material) : '';
    const colour = hasValue(variant.colour) ? String(variant.colour) : '';
    const label = [material, colour].filter(Boolean).join(' - ');
    if (label) lines.push(label);
  }
  const sizes = [...new Set(variants.flatMap(availableSizes))];
  const prices = [...new Set(variants.map((variant) => formatPrice(variant.price)).filter(Boolean))];
  lines.push('📏 O‘lchamlar: ' + (sizes.length ? sizes.join(', ') : 'Mavjud emas'));
  if (prices.length) lines.push('💰 Narx: ' + prices.join(' / '));
  const descriptions = distinctValues(variants, 'description');
  if (descriptions.length) lines.push('', descriptions.join('\n'));
  const telegramUsername = variants.map((variant) => variant.telegramUsername).find(hasValue);
  const contact = telegramUsername
    ? `Buyurtma uchun Telegram orqali yozing: ${String(telegramUsername).startsWith('@') ? telegramUsername : '@' + telegramUsername} 📩`
    : 'Buyurtma uchun Direct orqali yozing 📩';
  lines.push('', contact, '🚚 Yetkazib berish mavjud');
  return lines.join('\n');
}

function groupArticles(products) {
  const groups = new Map();
  for (const product of products) {
    const key = hasValue(product.artNo) ? 'article:' + String(product.artNo).trim() : hasValue(product.id) ? 'product:' + product.id : Symbol();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(product);
  }
  return groups.values();
}

function takeText(text, limit) {
  let end = Math.min(limit, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return [text.slice(0, end), text.slice(end)];
}

function buildAnnouncement(products) {
  const parts = [];
  const seenPhotos = new Set();
  for (const variants of groupArticles(products)) {
    let text = articleText(variants);
    const photos = [];
    for (const variant of variants) for (const image of variant.images || []) {
      const photo = image.path;
      if (typeof photo !== 'string' || !photo.startsWith('/uploads/') || seenPhotos.has(photo)) continue;
      seenPhotos.add(photo); photos.push(photo);
    }
    if (photos.length) {
      let caption;
      [caption, text] = takeText(text, 1024);
      for (let offset = 0; offset < photos.length; offset += 10) parts.push({ text: offset === 0 ? caption : '', photos: photos.slice(offset, offset + 10) });
    }
    while (text.length) {
      let chunk;
      [chunk, text] = takeText(text, 4096);
      parts.push({ text: chunk, photos: [] });
    }
  }
  return parts;
}

module.exports = { buildAnnouncement };
