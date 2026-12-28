const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const MEDIA_TIMEOUT_MS = 90_000;
const POLL_GRACE_MS = 10_000;

class TelegramError extends Error {
  constructor(message, {
    retryable = false, uncertain = false, retryAfterMs = 0, wrongMessageType = false, mediaUnavailable = false
  } = {}) {
    super(message);
    this.name = 'TelegramError';
    this.retryable = retryable;
    this.uncertain = uncertain;
    this.retryAfterMs = retryAfterMs;
    this.wrongMessageType = wrongMessageType;
    this.mediaUnavailable = mediaUnavailable;
  }
}

function isInside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' &&
    !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function pngDimensions(bytes) {
  if (bytes.length < 45 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;

  let hasImageData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + size + 12;
    if (end > bytes.length) return null;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT' && size > 0) hasImageData = true;
    if (type === 'IEND' && size === 0 && hasImageData) {
      return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    }
    offset = end;
  }
  return null;
}

function jpegDimensions(bytes) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  let dimensions = null;
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    if (offset + 3 > bytes.length) return null;
    const marker = bytes[offset++];
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) return null;
    // Start-of-frame markers contain the image height and width.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && size >= 8) {
      dimensions = [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    if (marker === 0xda) {
      return bytes.indexOf(Buffer.from([0xff, 0xd9]), offset + size) >= 0 ? dimensions : null;
    }
    offset += size;
  }
  return null;
}

function webpDimensions(bytes) {
  if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length) return null;

  let canvas = null;
  let image = null;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const data = offset + 8;
    const end = data + size + (size % 2);
    if (end > bytes.length) return null;

    if (type === 'VP8X' && size === 10) {
      if (bytes[data] & 0x02) return null; // Animated WebP is not a photo.
      canvas = [bytes.readUIntLE(data + 4, 3) + 1, bytes.readUIntLE(data + 7, 3) + 1];
    }
    if (type === 'VP8 ' && size > 10 && bytes.readUIntBE(data + 3, 3) === 0x9d012a) {
      image = [bytes.readUInt16LE(data + 6) & 0x3fff, bytes.readUInt16LE(data + 8) & 0x3fff];
    }
    if (type === 'VP8L' && size > 5 && bytes[data] === 0x2f) {
      const bits = bytes.readUInt32LE(data + 1);
      image = [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    offset = end;
  }
  return image && (canvas || image);
}

const PHOTO_FORMATS = {
  '.jpg': { type: 'image/jpeg', dimensions: jpegDimensions },
  '.jpeg': { type: 'image/jpeg', dimensions: jpegDimensions },
  '.png': { type: 'image/png', dimensions: pngDimensions },
  '.webp': { type: 'image/webp', dimensions: webpDimensions }
};

async function readPhoto(uploadRoot, storedPath) {
  if (typeof storedPath !== 'string' || !storedPath.startsWith('/uploads/')) return null;
  const segments = storedPath.slice('/uploads/'.length).split('/');
  // Stored paths use literal slash-separated names, never URLs or Windows path syntax.
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' ||
      /[\\:%?#\x00-\x1f]/.test(segment) || /[. ]$/.test(segment))) return null;

  const format = PHOTO_FORMATS[path.extname(storedPath).toLowerCase()];
  if (!format) return null;

  let handle;
  try {
    const root = await fs.realpath(uploadRoot);
    const candidate = path.resolve(root, ...segments);
    if (!isInside(root, candidate)) return null;
    const file = await fs.realpath(candidate);
    if (!isInside(root, file)) return null;
    const before = await fs.stat(file);
    if (!before.isFile() || before.size === 0 || before.size > MAX_PHOTO_BYTES) return null;

    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PHOTO_BYTES) return null;

    // Bound reads even if another process modifies the file during preparation.
    const bytes = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== stat.size) return null;
    const data = bytes.subarray(0, total);
    const dimensions = format.dimensions(data);
    if (!dimensions) return null;
    const [width, height] = dimensions;
    if (!width || !height || width + height > 10000 || Math.max(width, height) > 20 * Math.min(width, height)) return null;
    return { file, blob: new Blob([data], { type: format.type }), name: path.basename(storedPath) };
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageId(message) {
  const id = message?.message_id;
  if (Number.isSafeInteger(id) && id > 0) return String(id);
  if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return id;
  return null;
}

function createTelegramClient({ token, username, fetcher = fetch } = {}) {
  if (typeof token !== 'string' || !/^[\w:-]+$/.test(token)) {
    throw new TelegramError('Telegram bot token is missing or invalid.');
  }

  function ambiguousError(sending) {
    return new TelegramError(
      sending ? 'Telegram delivery could not be confirmed.' : 'Telegram response could not be received or validated.',
      { retryable: !sending, uncertain: sending }
    );
  }

  async function request(method, body, validate, sending = false, timeoutMs = REQUEST_TIMEOUT_MS, editing = false) {
    let response;
    let payload;
    let signal;
    let onAbort;
    try {
      const multipart = body instanceof FormData;
      signal = AbortSignal.timeout(timeoutMs);
      signal.throwIfAborted();
      // Bound both the fetch and response body read, including injected transports
      // that fail to honor the abort signal themselves.
      const deadline = new Promise((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      const pending = (async () => {
        const reply = await fetcher('https://api.telegram.org/bot' + token + '/' + method, {
          method: 'POST',
          redirect: 'error',
          signal,
          ...(multipart ? {} : { headers: { 'Content-Type': 'application/json' } }),
          body: multipart ? body : JSON.stringify(body)
        });
        return { response: reply, payload: await reply.json() };
      })();
      ({ response, payload } = await Promise.race([pending, deadline]));
      signal.throwIfAborted();
    } catch {
      // A failed send may already have been accepted. Never expose transport
      // exceptions or server descriptions, which can include the bot token.
      throw ambiguousError(sending);
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }

    const code = payload?.error_code;
    if (payload?.ok === false && Number.isInteger(code) && code >= 400 && code < 600) {
      const description = typeof payload.description === 'string'
        ? payload.description.replace(/^Bad Request:\s*/i, '').trim() : '';
      if (editing && code === 400 && /^message is not modified(?:$|:)/i.test(description)) return true;
      const wrongMessageType = editing && code === 400 && /^(?:there is no (?:text|caption) in the message to edit|message is not a (?:media message|text message|photo(?: message)?))\.?$/i.test(description);
      const seconds = payload.parameters?.retry_after;
      const retryAfterMs = code === 429 && Number.isSafeInteger(seconds) && seconds > 0 &&
        Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : 0;
      throw new TelegramError('Telegram ' + method + ' rejected the request (HTTP ' + code + ').', {
        retryable: code === 429 || code >= 500,
        retryAfterMs,
        wrongMessageType
      });
    }

    if (response.ok !== true || payload?.ok !== true || !validate(payload.result)) {
      throw ambiguousError(sending);
    }
    return payload.result;
  }

  async function publishPartReceipt(chatId, part, uploadRoot, replyMarkup = null) {
    const text = part.text || '';
    const paths = [...new Set(part.photos || [])];
    if (paths.length > 10) throw new TelegramError('Telegram announcement part exceeds ten photos.');

    const photos = [];
    const usedFiles = new Set();
    for (const storedPath of paths) {
      const photo = await readPhoto(uploadRoot, storedPath);
      if (photo && !usedFiles.has(photo.file)) {
        usedFiles.add(photo.file);
        photos.push({ ...photo, path: storedPath });
      }
    }

    if (photos.length === 0) {
      if (!text.trim()) return { ids: [], messages: [] };
      if (text.length > 4096) throw new TelegramError('Telegram message exceeds the text limit.');
      const result = await request('sendMessage', { chat_id: chatId, text, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }, (value) => messageId(value) !== null, true);
      const id = messageId(result);
      return { ids: [id], messages: [{ id, kind: 'text', path: null, text }] };
    }

    if (text.length > 1024) throw new TelegramError('Telegram photo caption exceeds the text limit.');
    const form = new FormData();
    form.set('chat_id', String(chatId));
    if (photos.length === 1) {
      form.set('photo', photos[0].blob, photos[0].name);
      if (text) form.set('caption', text);
      if (replyMarkup) form.set('reply_markup', JSON.stringify(replyMarkup));
      const result = await request('sendPhoto', form, (value) => messageId(value) !== null, true, MEDIA_TIMEOUT_MS);
      const id = messageId(result);
      return { ids: [id], messages: [{ id, kind: 'photo', path: photos[0].path, text }] };
    }

    const media = photos.map((photo, index) => {
      const attachment = 'photo' + index;
      form.set(attachment, photo.blob, photo.name);
      return { type: 'photo', media: 'attach://' + attachment, ...(index === 0 && text ? { caption: text } : {}) };
    });
    form.set('media', JSON.stringify(media));
    const result = await request('sendMediaGroup', form, (value) =>
      Array.isArray(value) && value.length === photos.length &&
      value.every((message) => messageId(message) !== null) && new Set(value.map(messageId)).size === photos.length, true, MEDIA_TIMEOUT_MS);
    const ids = result.map(messageId);
    if (replyMarkup) await editReplyMarkup(chatId, ids[0], replyMarkup);
    return {
      ids,
      messages: ids.map((id, index) => ({ id, kind: 'photo', path: photos[index].path, text: index === 0 ? text : '' }))
    };
  }

  async function publishPart(chatId, part, uploadRoot) {
    return (await publishPartReceipt(chatId, part, uploadRoot)).ids;
  }

  function editTarget(id) {
    const value = Number(messageId({ message_id: id }));
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new TelegramError('Telegram message ID is missing or invalid.');
    }
    return value;
  }

  function validateCaption(caption) {
    if (typeof caption !== 'string' || caption.length > 1024) {
      throw new TelegramError('Telegram photo caption is invalid or exceeds the text limit.');
    }
  }

  async function editMessage(method, body, id, timeoutMs = REQUEST_TIMEOUT_MS) {
    await request(method, body, (value) => value === true || messageId(value) === String(id), false, timeoutMs, true);
    return String(id);
  }

  async function editText(chatId, id, text) {
    id = editTarget(id);
    if (typeof text !== 'string' || !text.trim() || text.length > 4096) {
      throw new TelegramError('Telegram message text is invalid or exceeds the text limit.');
    }
    return editMessage('editMessageText', { chat_id: chatId, message_id: id, text }, id);
  }

  async function editReplyMarkup(chatId, id, replyMarkup) {
    id = editTarget(id);
    if (!replyMarkup || !Array.isArray(replyMarkup.inline_keyboard)) {
      throw new TelegramError('Telegram inline keyboard is invalid.');
    }
    return editMessage('editMessageReplyMarkup', {
      chat_id: chatId, message_id: id, reply_markup: replyMarkup
    }, id);
  }

  async function sendMessage(chatId, text, replyMarkup = null) {
    if (typeof text !== 'string' || !text.trim() || text.length > 4096) {
      throw new TelegramError('Telegram message text is invalid or exceeds the text limit.');
    }
    const result = await request('sendMessage', {
      chat_id: chatId, text, ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    }, (value) => messageId(value) !== null, true);
    return messageId(result);
  }

  async function sendPhotos(chatId, storedPaths, caption, uploadRoot) {
    const paths = [...new Set((Array.isArray(storedPaths) ? storedPaths : []).filter((path) =>
      typeof path === 'string' && path.startsWith('/uploads/')))];
    for (let index = 0; index < paths.length; index += 10) {
      const part = { photos: paths.slice(index, index + 10), text: index === 0 ? caption : '' };
      await publishPartReceipt(chatId, part, uploadRoot);
    }
  }

  async function answerCallbackQuery(callbackQueryId, text) {
    if (typeof callbackQueryId !== 'string' || !callbackQueryId || callbackQueryId.length > 128) {
      throw new TelegramError('Telegram callback query is invalid.');
    }
    await request('answerCallbackQuery', {
      callback_query_id: callbackQueryId, ...(text ? { text: String(text).slice(0, 180) } : {})
    }, (value) => value === true);
    return true;
  }

  async function editCaption(chatId, id, caption) {
    id = editTarget(id);
    validateCaption(caption);
    return editMessage('editMessageCaption', { chat_id: chatId, message_id: id, caption }, id);
  }

  async function editPhoto(chatId, id, storedPath, caption, uploadRoot) {
    id = editTarget(id);
    validateCaption(caption);
    const photo = await readPhoto(uploadRoot, storedPath);
    if (!photo) throw new TelegramError('Telegram photo is unavailable or invalid.', { mediaUnavailable: true });

    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('message_id', String(id));
    form.set('photo', photo.blob, photo.name);
    form.set('media', JSON.stringify({ type: 'photo', media: 'attach://photo', caption }));
    return editMessage('editMessageMedia', form, id, MEDIA_TIMEOUT_MS);
  }

  return {
    username,
    getMe: () => request('getMe', {}, isObject),
    getChat: (chat) => request('getChat', { chat_id: chat }, isObject),
    getChatMember: (chatId, userId) => request('getChatMember', { chat_id: chatId, user_id: userId }, isObject),
    getUpdates: async (offset, timeout = 20) => {
      const deadline = timeout * 1000 + POLL_GRACE_MS;
      if (!Number.isSafeInteger(timeout) || timeout < 0 || deadline > 2_147_483_647) {
        throw new TelegramError('Telegram polling timeout is invalid.');
      }
      return request('getUpdates', { offset, timeout, allowed_updates: ['message', 'callback_query'] }, Array.isArray, false, deadline);
    },
    sendMessage,
    sendPhotos,
    answerCallbackQuery,
    publishPart,
    publishPartReceipt,
    editText,
    editCaption,
    editPhoto,
    editReplyMarkup
  };
}

module.exports = { createTelegramClient, TelegramError };
