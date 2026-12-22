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

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function formatPrice(value) {
  if (!hasValue(value)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return amount.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2
  }) + ' UZS';
}

function distinctValues(products, field) {
  return [...new Set(products.map((product) => product[field]).filter(hasValue).map(String))];
}

function articleText(variants) {
  const lines = ['✨ NEW ARRIVAL'];
  const names = distinctValues(variants, 'name');
  const types = distinctValues(variants, 'type');
  const articles = distinctValues(variants, 'artNo');
  if (names.length) lines.push(names.join(' / '));
  if (types.length) lines.push('👟 Type: ' + types.join(' / '));
  if (articles.length) lines.push('🏷️ Article: ' + articles.join(' / '));

  const descriptions = distinctValues(variants, 'description');
  for (const variant of variants) {
    lines.push('');
    const fields = [
      ['🎨 Color', variant.colour],
      ['🧵 Material', variant.material],
      ['💰 Price', formatPrice(variant.price)]
    ];
    for (const [label, value] of fields) {
      if (hasValue(value)) lines.push(label + ': ' + value);
    }
    const sizes = availableSizes(variant);
    lines.push('📏 Sizes: ' + (sizes.length ? sizes.join(', ') : 'None available'));
    if (descriptions.length > 1 && hasValue(variant.description)) lines.push(String(variant.description));
  }

  if (descriptions.length === 1) lines.push('', descriptions[0]);
  lines.push('', '📩 Contact us to place your order!');
  return lines.join('\n');
}

function groupArticles(products) {
  const groups = new Map();
  for (const product of products) {
    const key = hasValue(product.artNo) ? 'article:' + String(product.artNo).trim()
      : hasValue(product.id) ? 'product:' + product.id : Symbol();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(product);
  }
  return groups.values();
}

function takeText(text, limit) {
  let end = Math.min(limit, text.length);
  // Keep surrogate pairs together when splitting long descriptions.
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return [text.slice(0, end), text.slice(end)];
}

function buildAnnouncement(products) {
  const parts = [];
  const seenPhotos = new Set();
  for (const variants of groupArticles(products)) {
    let text = articleText(variants);
    const photos = [];
    for (const variant of variants) {
      for (const image of variant.images || []) {
        const photo = image.path;
        if (typeof photo !== 'string' || !photo.startsWith('/uploads/') || seenPhotos.has(photo)) continue;
        seenPhotos.add(photo);
        photos.push(photo);
      }
    }

    if (photos.length) {
      let caption;
      [caption, text] = takeText(text, 1024);
      for (let offset = 0; offset < photos.length; offset += 10) {
        parts.push({ text: offset === 0 ? caption : '', photos: photos.slice(offset, offset + 10) });
      }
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
