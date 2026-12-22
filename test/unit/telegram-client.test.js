const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createTelegramClient, TelegramError } = require('../../src/social/telegram');
const { buildAnnouncement } = require('../../src/social/announcement');

const token = '123456:fake-test-token';
const username = 'fake_test_bot';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNkcAAAAASUVORK5CYII=', 'base64');

function clientWith(fetcher) {
  return createTelegramClient({ token, username, fetcher });
}

function response(result) {
  return Response.json({ ok: true, result });
}

async function uploads(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'telegram-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'uploads');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'one.png'), png);
  await fs.writeFile(path.join(root, 'two.png'), png);
  return { directory, root };
}

test('read methods send Bot API JSON arguments and return the results', async () => {
  const bot = { id: 123456, is_bot: true, first_name: 'Test', username };
  const chat = { id: -100123, type: 'channel', title: 'Test' };
  const member = { status: 'administrator', user: bot, can_post_messages: true };
  const updates = [{ update_id: 5, message: { message_id: 12, date: 1, chat: { id: 42, type: 'private' }, text: '/start' } }];
  const expected = [
    ['getMe', {}, bot],
    ['getChat', { chat_id: '@test_channel' }, chat],
    ['getChatMember', { chat_id: '-100123', user_id: 123456 }, member],
    ['getUpdates', { offset: 5, timeout: 20, allowed_updates: ['message'] }, updates],
    ['getUpdates', { offset: 6, timeout: 4, allowed_updates: ['message'] }, []]
  ];
  const client = clientWith(async (url, options) => {
    const [method, args, result] = expected.shift();
    assert.equal(url, 'https://api.telegram.org/bot' + token + '/' + method);
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), args);
    return response(result);
  });
  assert.deepEqual(await client.getMe(), bot);
  assert.deepEqual(await client.getChat('@test_channel'), chat);
  assert.deepEqual(await client.getChatMember('-100123', 123456), member);
  assert.deepEqual(await client.getUpdates(5), updates);
  assert.deepEqual(await client.getUpdates(6, 4), []);
  assert.equal(expected.length, 0);
});

test('publishes a single local photo as multipart with the caption', async (t) => {
  const { root } = await uploads(t);
  const client = clientWith(async (url, { body }) => {
    assert.ok(url.endsWith('/sendPhoto'));
    assert.ok(body instanceof FormData);
    assert.equal(body.get('chat_id'), '-100123');
    assert.equal(body.get('caption'), 'New Arrival <&>');
    assert.equal(body.get('photo').type, 'image/png');
    assert.deepEqual(Buffer.from(await body.get('photo').arrayBuffer()), png);
    return response({ message_id: 101 });
  });
  assert.deepEqual(await client.publishPart('-100123', { text: 'New Arrival <&>', photos: ['/uploads/one.png'] }, root), ['101']);
});

test('publishes an album using multipart attachments and one caption', async (t) => {
  const { root } = await uploads(t);
  const client = clientWith(async (url, { body }) => {
    assert.ok(url.endsWith('/sendMediaGroup'));
    const media = JSON.parse(body.get('media'));
    assert.equal(media.length, 2);
    assert.equal(media[0].caption, 'New Arrival');
    assert.equal(media[1].caption, undefined);
    for (const item of media) {
      assert.equal(item.type, 'photo');
      assert.match(item.media, /^attach:\/\//);
      assert.deepEqual(Buffer.from(await body.get(item.media.slice(9)).arrayBuffer()), png);
    }
    return response([{ message_id: 11 }, { message_id: 12 }]);
  });
  assert.deepEqual(await client.publishPart(42, { text: 'New Arrival', photos: ['/uploads/one.png', '/uploads/two.png', '/uploads/one.png'] }, root), ['11', '12']);
});

test('skips unsafe, missing, oversized, non-image and out-of-bounds photos', async (t) => {
  const { directory, root } = await uploads(t);
  await fs.writeFile(path.join(directory, 'outside.png'), png);
  await fs.symlink(directory, path.join(root, 'outside'), 'junction');
  await fs.writeFile(path.join(root, 'fake.png'), 'not an image');
  await fs.writeFile(path.join(root, 'large.png'), Buffer.alloc(10 * 1024 * 1024 + 1));
  const wide = Buffer.from(png);
  wide.writeUInt32BE(10001, 16);
  await fs.writeFile(path.join(root, 'wide.png'), wide);
  await fs.mkdir(path.join(root, 'folder.png'));
  const client = clientWith(async (url, { body }) => {
    assert.ok(url.endsWith('/sendMessage'));
    assert.deepEqual(JSON.parse(body), { chat_id: 42, text: 'New Arrival' });
    return response({ message_id: 9 });
  });
  const photos = ['https://example.invalid/image.png', '/uploads/../outside.png', '/uploads/%2e%2e/outside.png',
    '/uploads/outside/outside.png', '/uploads/missing.png', '/uploads/fake.png', '/uploads/large.png',
    '/uploads/wide.png', '/uploads/folder.png'];
  assert.deepEqual(await client.publishPart(42, { text: 'New Arrival', photos }, root), ['9']);
  assert.deepEqual(await client.publishPart(42, { text: '', photos }, root), []);
});

test('falls back to a single photo if other album photos are unavailable', async (t) => {
  const { root } = await uploads(t);
  const client = clientWith(async (url, { body }) => {
    assert.ok(url.endsWith('/sendPhoto'));
    assert.equal(body.get('caption'), 'Arrival');
    return response({ message_id: 1 });
  });
  assert.deepEqual(await client.publishPart(42, { text: 'Arrival', photos: ['/uploads/missing.png', '/uploads/one.png'] }, root), ['1']);
});

test('publishing receipts map actual album attachments to IDs and captions in send order', async (t) => {
  const { root } = await uploads(t);
  await fs.mkdir(path.join(root, 'nested'));
  await fs.writeFile(path.join(root, 'nested', 'three.png'), png);
  await fs.symlink(path.join(root, 'nested'), path.join(root, 'alias'), 'junction');
  const client = clientWith(async (url, { body }) => {
    assert.ok(url.endsWith('/sendMediaGroup'));
    const media = JSON.parse(body.get('media'));
    assert.deepEqual(media, [
      { type: 'photo', media: 'attach://photo0', caption: 'Arrival' },
      { type: 'photo', media: 'attach://photo1' }
    ]);
    assert.equal(body.get('photo0').name, 'three.png');
    assert.equal(body.get('photo1').name, 'two.png');
    return response([{ message_id: 21 }, { message_id: '22' }]);
  });
  const part = { text: 'Arrival', photos: [
    '/uploads/missing.png', '/uploads/alias/three.png', '/uploads/nested/three.png',
    '/uploads/two.png', '/uploads/two.png'
  ] };
  assert.deepEqual(await client.publishPartReceipt(42, part, root), {
    ids: ['21', '22'], messages: [
      { id: '21', kind: 'photo', path: '/uploads/alias/three.png', text: 'Arrival' },
      { id: '22', kind: 'photo', path: '/uploads/two.png', text: '' }
    ]
  });
});

test('publishing receipts record single-photo and text fallbacks, including empty parts', async (t) => {
  const { root } = await uploads(t);
  const calls = [];
  const client = clientWith(async (url, { body }) => {
    const method = url.split('/').pop();
    calls.push(method);
    if (method === 'sendPhoto') {
      assert.equal(body.get('photo').name, 'one.png');
      assert.equal(body.get('caption'), 'Arrival');
      return response({ message_id: 31 });
    }
    assert.equal(method, 'sendMessage');
    assert.deepEqual(JSON.parse(body), { chat_id: 42, text: 'Arrival' });
    return response({ message_id: 32 });
  });
  const missing = '/uploads/missing.png';
  assert.deepEqual(await client.publishPartReceipt(42, { text: 'Arrival', photos: [missing, '/uploads/one.png'] }, root), {
    ids: ['31'], messages: [{ id: '31', kind: 'photo', path: '/uploads/one.png', text: 'Arrival' }]
  });
  assert.deepEqual(await client.publishPartReceipt(42, { text: 'Arrival', photos: [missing] }, root), {
    ids: ['32'], messages: [{ id: '32', kind: 'text', path: null, text: 'Arrival' }]
  });
  assert.deepEqual(await client.publishPartReceipt(42, { text: ' ', photos: [missing] }, root), { ids: [], messages: [] });
  assert.deepEqual(calls, ['sendPhoto', 'sendMessage']);
});

test('edits existing text, captions and photo slots with their original message IDs', async (t) => {
  const { root } = await uploads(t);
  const calls = [];
  const client = clientWith(async (url, { body }) => {
    const method = url.split('/').pop();
    calls.push(method);
    if (method === 'editMessageText') {
      assert.deepEqual(JSON.parse(body), { chat_id: '-100123', message_id: 51, text: 'Updated <&>' });
      return response({ message_id: 51 });
    }
    if (method === 'editMessageCaption') {
      assert.deepEqual(JSON.parse(body), { chat_id: '-100123', message_id: 52, caption: '' });
      return response({ message_id: '52' });
    }
    assert.equal(method, 'editMessageMedia');
    assert.ok(body instanceof FormData);
    assert.equal(body.get('chat_id'), '-100123');
    assert.equal(body.get('message_id'), '53');
    assert.deepEqual(JSON.parse(body.get('media')), { type: 'photo', media: 'attach://photo', caption: 'Updated' });
    assert.equal(body.get('photo').name, 'two.png');
    assert.equal(body.get('photo').type, 'image/png');
    assert.deepEqual(Buffer.from(await body.get('photo').arrayBuffer()), png);
    return response({ message_id: 53 });
  });
  assert.equal(await client.editText('-100123', '51', 'Updated <&>'), '51');
  assert.equal(await client.editCaption('-100123', 52, ''), '52');
  assert.equal(await client.editPhoto('-100123', '53', '/uploads/two.png', 'Updated', root), '53');
  assert.deepEqual(calls, ['editMessageText', 'editMessageCaption', 'editMessageMedia']);
});

test('edits enforce text, caption, message ID and local photo validation before sending', async (t) => {
  const { directory, root } = await uploads(t);
  await fs.writeFile(path.join(directory, 'outside.png'), png);
  await fs.symlink(directory, path.join(root, 'outside'), 'junction');
  await fs.writeFile(path.join(root, 'fake.png'), 'not an image');
  await fs.writeFile(path.join(root, 'large.png'), Buffer.alloc(10 * 1024 * 1024 + 1));
  let calls = 0;
  const client = clientWith(async () => { calls++; return response({ message_id: 1 }); });
  for (const text of ['', ' ', 'x'.repeat(4097), null]) {
    await assert.rejects(client.editText(42, '1', text), TelegramError);
  }
  for (const caption of ['x'.repeat(1025), null]) {
    await assert.rejects(client.editCaption(42, '1', caption), TelegramError);
    await assert.rejects(client.editPhoto(42, '1', '/uploads/one.png', caption, root), TelegramError);
  }
  for (const id of ['0', '1.5', 'invalid', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(client.editText(42, id, 'Arrival'), TelegramError);
  }
  for (const storedPath of ['/uploads/missing.png', '/uploads/../outside.png', '/uploads/outside/outside.png',
    '/uploads/fake.png', '/uploads/large.png', 'https://example.invalid/one.png']) {
    await assert.rejects(client.editPhoto(42, '1', storedPath, '', root), (error) => {
      assert.ok(error instanceof TelegramError);
      assert.equal(error.mediaUnavailable, true);
      assert.equal(error.retryable, false);
      assert.equal(error.uncertain, false);
      assert.ok(!error.message.includes(storedPath));
      return true;
    });
  }
  assert.equal(calls, 0);
  await client.editText(42, '1', 'x'.repeat(4096));
  await client.editCaption(42, '1', 'x'.repeat(1024));
  await client.editPhoto(42, '1', '/uploads/one.png', 'x'.repeat(1024), root);
  assert.equal(calls, 3);
});

test('explicit message-not-modified responses succeed only for edits', async (t) => {
  const { root } = await uploads(t);
  const reject = (code) => Response.json({ ok: false, error_code: code,
    description: 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same' }, { status: code });
  const client = clientWith(async () => reject(400));
  assert.equal(await client.editText(42, '1', 'Arrival'), '1');
  assert.equal(await client.editCaption(42, '2', ''), '2');
  assert.equal(await client.editPhoto(42, '3', '/uploads/one.png', '', root), '3');
  await assert.rejects(client.publishPart(42, { text: 'Arrival' }, root), TelegramError);
  await assert.rejects(client.getMe(), TelegramError);
  await assert.rejects(clientWith(async () => reject(403)).editText(42, '1', 'Arrival'), TelegramError);
});

test('edit rejections expose only known wrong-message-type errors and preserve backoff', async () => {
  const cases = [
    [400, 'Bad Request: there is no text in the message to edit', true, false, 0],
    [400, 'Bad Request: there is no caption in the message to edit', true, false, 0],
    [400, 'Bad Request: message is not a media message', true, false, 0],
    [400, "Bad Request: message can't be edited", false, false, 0],
    [400, 'Bad Request: message to edit not found', false, false, 0],
    [400, 'Secret ' + token, false, false, 0],
    [429, 'Secret ' + token, false, true, 7000],
    [503, 'Secret ' + token, false, true, 0]
  ];
  for (const [code, description, wrongMessageType, retryable, retryAfterMs] of cases) {
    const client = clientWith(async () => Response.json({ ok: false, error_code: code, description,
      ...(code === 429 ? { parameters: { retry_after: 7 } } : {}) }, { status: code }));
    await assert.rejects(client.editCaption(42, '1', 'Arrival'), (error) => {
      assert.ok(error instanceof TelegramError);
      assert.equal(error.wrongMessageType, wrongMessageType);
      assert.equal(error.retryable, retryable);
      assert.equal(error.retryAfterMs, retryAfterMs);
      assert.equal(error.uncertain, false);
      assert.ok(!String(error.stack).includes(token));
      return true;
    });
  }
});

test('edit transport failures and invalid results are safe to retry on the same ID', async () => {
  for (const transport of [
    async () => { throw new Error(token); },
    async () => new Response(token, { status: 502 }),
    async () => response({ message_id: 2 }),
    async () => response(null)
  ]) {
    const client = clientWith(transport);
    await assert.rejects(client.editText(42, '1', 'Arrival'), (error) => {
      assert.ok(error instanceof TelegramError);
      assert.equal(error.retryable, true);
      assert.equal(error.uncertain, false);
      assert.ok(!String(error.stack).includes(token));
      return true;
    });
  }
});

test('explicit Telegram rejections report retry policy without leaking credentials', async () => {
  for (const [code, retryable, retryAfterMs] of [[429, true, 7000], [503, true, 0], [400, false, 0], [403, false, 0]]) {
    const client = clientWith(async () => Response.json({
      ok: false, error_code: code, description: 'Secret ' + token,
      ...(code === 429 ? { parameters: { retry_after: 7 } } : {})
    }, { status: code }));
    await assert.rejects(client.publishPart(42, { text: 'Arrival', photos: [] }), (error) => {
      assert.ok(error instanceof TelegramError);
      assert.equal(error.retryable, retryable);
      assert.equal(error.uncertain, false);
      assert.equal(error.retryAfterMs, retryAfterMs);
      assert.match(error.message, new RegExp(String(code)));
      assert.ok(!String(error.stack).includes(token));
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('transport errors, invalid envelopes and malformed send results are uncertain', async () => {
  const transports = [
    async () => { throw new Error('request to bot' + token + ' failed'); },
    async () => new Response('gateway error ' + token, { status: 502 }),
    async () => Response.json({ ok: true }),
    async () => response({ message_id: 'invalid' })
  ];
  for (const transport of transports) {
    let calls = 0;
    const client = clientWith(async (...args) => { calls++; return transport(...args); });
    await assert.rejects(client.publishPart(42, { text: 'Arrival', photos: [] }), (error) => {
      assert.ok(error instanceof TelegramError);
      assert.equal(error.retryable, false);
      assert.equal(error.uncertain, true);
      assert.equal(error.retryAfterMs, 0);
      assert.ok(!String(error.stack).includes(token));
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('read transport errors are retryable and do not leak credentials', async () => {
  const client = clientWith(async () => { throw new Error(token); });
  await assert.rejects(client.getMe(), (error) => {
    assert.ok(error instanceof TelegramError);
    assert.equal(error.retryable, true);
    assert.equal(error.uncertain, false);
    assert.ok(!String(error.stack).includes(token));
    return true;
  });
});

test('formats a professional article announcement with the true UZS price and available sizes', () => {
  const [part] = buildAnnouncement([{
    id: 1, name: 'Runner', artNo: 'R-42', type: 'Sneaker', colour: 'Black', material: 'Leather',
    price: '650000.00', landingPrice: 99999, description: 'Lightweight',
    inventory: [{ size: '38', quantity: 1 }, { size: '44', quantity: 0 }],
    boxStock: [{ sizeRange: '39-41,42x2,38x3', quantity: 2 }, { sizeRange: '43', quantity: 0 }],
    images: []
  }]);
  assert.match(part.text, /^\p{Emoji_Presentation} NEW ARRIVAL/mu);
  assert.match(part.text, /Article: R-42/);
  assert.match(part.text, /Price: 650,000 UZS/);
  assert.match(part.text, /Color: Black/);
  assert.match(part.text, /Material: Leather/);
  assert.match(part.text, /Sizes: 38, 39, 40, 41, 42\b/);
  assert.match(part.text, /Contact us/);
  for (const value of ['Runner', 'Sneaker', 'Lightweight']) assert.ok(part.text.includes(value), value);
  assert.doesNotMatch(part.text, /99999|43|44/);
  assert.deepEqual(part.photos, []);
});

test('groups variants by article, preserving their own details and ordered unique photos', () => {
  const images = Array.from({ length: 12 }, (_, i) => ({ path: '/uploads/' + i + '.png' }));
  const parts = buildAnnouncement([
    { id: 1, artNo: 'R-42', name: 'Runner', colour: 'Black', material: 'Leather', price: 0,
      inventory: [{ size: '38', quantity: 1 }], images: [...images.slice(0, 10), images[0]] },
    { id: 2, artNo: 'S-10', name: 'Sandal', colour: 'Green', price: 1234.50, images: [] },
    { id: 1, artNo: 'R-42', name: 'Runner', colour: 'Red', material: 'Suede', price: 700000,
      boxStock: [{ sizeRange: '40-42', quantity: 1 }], images: [images[0], ...images.slice(10)] }
  ]);
  assert.deepEqual(parts.map((part) => part.photos.length), [10, 2, 0]);
  assert.deepEqual(parts.flatMap((part) => part.photos), images.map((image) => image.path));
  assert.equal((parts[0].text.match(/NEW ARRIVAL/g) || []).length, 1);
  assert.equal((parts[0].text.match(/Article: R-42/g) || []).length, 1);
  assert.equal((parts[0].text.match(/Contact us/g) || []).length, 1);
  assert.match(parts[0].text, /Color: Black[\s\S]*?Material: Leather[\s\S]*?Price: 0 UZS[\s\S]*?Sizes: 38/);
  assert.match(parts[0].text, /Color: Red[\s\S]*?Material: Suede[\s\S]*?Price: 700,000 UZS[\s\S]*?Sizes: 40, 41, 42/);
  assert.equal(parts[1].text, '');
  assert.match(parts[2].text, /Article: S-10/);
  assert.match(parts[2].text, /Price: 1,234.50 UZS/);
  assert.doesNotMatch(parts[2].text, /R-42/);
});

test('groups variants with a shared product ID when the article number is missing', () => {
  const parts = buildAnnouncement([
    { id: 1, name: 'Runner', colour: 'Black' },
    { id: 1, name: 'Runner', colour: 'Red' },
    { name: 'Other shoe' }
  ]);
  assert.equal(parts.length, 2);
  assert.match(parts[0].text, /Color: Black[\s\S]*Color: Red/);
  assert.doesNotMatch(parts[0].text, /Article:|Price:|Material:/);
  assert.match(parts[1].text, /Other shoe/);
});

test('limits captions and text messages while preserving grouped descriptions and the CTA', () => {
  const description = '😀'.repeat(2700);
  const parts = buildAnnouncement([
    { artNo: 'R-42', name: 'Runner', colour: 'Black', description, images: [{ path: '/uploads/a.png' }] },
    { artNo: 'R-42', name: 'Runner', colour: 'Red', description: 'Second variant', images: [{ path: '/uploads/b.png' }] }
  ]);
  assert.ok(parts[0].text.length <= 1024);
  assert.deepEqual(parts[0].photos, ['/uploads/a.png', '/uploads/b.png']);
  assert.ok(parts.slice(1).every((part) => part.photos.length === 0 && part.text.length <= 4096));
  const text = parts.map((part) => part.text).join('');
  assert.ok(text.includes(description));
  assert.match(text, /Second variant/);
  assert.match(text, /Contact us/);
  assert.equal((text.match(/NEW ARRIVAL/g) || []).length, 1);
  assert.deepEqual(buildAnnouncement([]), []);
});

test('uses bounded deadlines for normal requests, long polling and media uploads', async (t) => {
  const { root } = await uploads(t);
  const timeouts = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    timeouts.push(ms);
    return timeout(ms);
  });
  const client = clientWith(async (url, { signal }) => {
    assert.ok(signal instanceof AbortSignal);
    assert.equal(signal.aborted, false);
    if (url.endsWith('/getUpdates')) return response([]);
    if (url.endsWith('/sendMediaGroup')) return response([{ message_id: 1 }, { message_id: 2 }]);
    return response({ message_id: 3 });
  });

  await client.getMe();
  await client.getChat('@test');
  await client.getChatMember(42, 123456);
  await client.getUpdates(undefined);
  await client.getUpdates(1, 45);
  await client.publishPart(42, { text: 'Arrival', photos: [] }, root);
  await client.publishPart(42, { text: 'Arrival', photos: ['/uploads/one.png'] }, root);
  await client.publishPart(42, { text: 'Arrival', photos: ['/uploads/one.png', '/uploads/two.png'] }, root);
  assert.deepEqual(timeouts, [30000, 30000, 30000, 30000, 55000, 30000, 90000, 90000]);
});

test('deadlines stop stalled transport and response body reads with safe retry classification', { timeout: 2000 }, async (t) => {
  let activeSignal;
  t.mock.method(AbortSignal, 'timeout', () => {
    const controller = new AbortController();
    activeSignal = controller.signal;
    setImmediate(() => controller.abort(new Error(token)));
    return activeSignal;
  });

  for (const stallBody of [false, true]) {
    for (const sending of [false, true]) {
      let calls = 0;
      const client = clientWith(async (url, { signal }) => {
        calls++;
        assert.equal(signal, activeSignal);
        const stall = new Promise(() => {});
        return stallBody ? { ok: true, json: () => stall } : stall;
      });
      await assert.rejects(sending ? client.publishPart(42, { text: 'Arrival', photos: [] }) : client.getMe(), (error) => {
        assert.ok(error instanceof TelegramError);
        assert.equal(error.uncertain, sending);
        assert.equal(error.retryable, !sending);
        assert.equal(error.retryAfterMs, 0);
        assert.ok(!String(error.stack).includes(token));
        return true;
      });
      assert.equal(activeSignal.aborted, true);
      assert.equal(calls, 1);
    }
  }
});

test('publishes JPEG with its original bytes and photo MIME type', async (t) => {
  const { root } = await uploads(t);
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==', 'base64');
  await fs.writeFile(path.join(root, 'shoe.jpeg'), jpeg);
  const client = clientWith(async (url, { body }) => {
    assert.ok(url.endsWith('/sendPhoto'));
    assert.equal(body.get('photo').type, 'image/jpeg');
    assert.deepEqual(Buffer.from(await body.get('photo').arrayBuffer()), jpeg);
    return response({ message_id: 55 });
  });
  assert.deepEqual(await client.publishPart(42, { text: 'Arrival', photos: ['/uploads/shoe.jpeg'] }, root), ['55']);
});

test('an incomplete or unusable album response is uncertain and cannot be retried automatically', async (t) => {
  const { root } = await uploads(t);
  for (const result of [
    [{ message_id: 11 }],
    [{ message_id: 11 }, { message_id: 0 }],
    [{ message_id: 11 }, { message_id: 11 }]
  ]) {
    const client = clientWith(async () => response(result));
    await assert.rejects(
      client.publishPart(42, { text: 'Arrival', photos: ['/uploads/one.png', '/uploads/two.png'] }, root),
      (error) => error instanceof TelegramError && error.uncertain && !error.retryable
    );
  }
});
