// Older publications stored only a plan and flat message IDs. Infer a mapping
// only when every part has the expected number of messages.
function inferReceipts(parts, messageIds) {
  const ids = messageIds.map(String);
  const expected = parts.flatMap(part => part.photos.length
    ? part.photos.map((path, index) => ({ kind: 'photo', path, text: index === 0 ? part.text : '', legacy: true }))
    : part.text ? [{ kind: 'text', path: null, text: part.text }] : []);
  if (expected.length === ids.length) return expected.map((message, index) => ({ id: ids[index], ...message }));
  return ids.map((id, index) => ({
    id, kind: 'unknown', path: null, text: index === 0 ? parts.find(part => part.text)?.text || '' : '', legacy: true,
  }));
}

function splitAt(text, maximum) {
  let length = Math.min(text.length, maximum);
  if (length < text.length && /[\uD800-\uDBFF]/.test(text[length - 1])) length--;
  return [text.slice(0, length), text.slice(length)];
}

function planMessageEdits(receipts, parts) {
  const warnings = [];
  if (!receipts.length) return { targets: [], warnings: ['The original Telegram message IDs are missing.'] };
  const targets = receipts.filter((message, index) => message.kind !== 'unknown' || index === 0)
    .map(message => ({ ...message, text: '' }));
  if (receipts.some(message => message.kind === 'unknown'))
    warnings.push('The original album mapping is incomplete; unknown messages were left unchanged.');

  const desiredPhotos = [...new Set(parts.flatMap(part => part.photos))];
  const photoSlots = targets.filter(message => message.kind === 'photo');
  // Telegram can also turn an existing standalone text message into a photo.
  // No additional message is created when the first photo is added.
  if (!photoSlots.length && desiredPhotos.length) {
    targets[0].kind = 'photo';
    photoSlots.push(targets[0]);
  }
  photoSlots.forEach((message, index) => {
    if (desiredPhotos[index]) message.path = desiredPhotos[index];
  });
  if (desiredPhotos.length !== photoSlots.length)
    warnings.push('Photo count changed; Telegram album slots that cannot be changed in place were left unchanged.');

  let remaining = parts.map(part => part.text).join('');
  // Keep the article heading on its original first message. Existing text
  // continuations take overflow before using extra photo captions.
  const ordered = [targets[0], ...targets.slice(1).filter(message => message.kind === 'text'),
    ...targets.slice(1).filter(message => message.kind !== 'text')];
  for (const target of ordered) {
    const limit = target.kind === 'text' ? 4096 : 1024;
    [target.text, remaining] = splitAt(remaining, limit);
    if (!target.text && target.kind === 'text') target.text = 'See the updated product details in the original message.';
  }
  if (remaining) warnings.push('The updated text exceeds the capacity of the existing Telegram messages.');
  return { targets, warnings };
}

module.exports = { inferReceipts, planMessageEdits };
