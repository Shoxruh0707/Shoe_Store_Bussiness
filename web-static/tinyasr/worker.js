const MODEL_URL = new URL("./uz.tzf.gz?v=f23187c8", self.location.href).href;
const VAD_URL = new URL("./silero_vad.onnx.gz", self.location.href).href;
const WASM_URL = new URL("./tinyasr.wasm", self.location.href).href;
const CACHE_NAME = "ombor-tinyasr-model-v1";

let engine;
let vad;
let model;
let session;
let committed = [];
let partial = [];

function alloc(bytes) {
  const pointer = engine.tinyasr_alloc(bytes.length);
  new Uint8Array(engine.memory.buffer, pointer, bytes.length).set(bytes);
  return [pointer, bytes.length];
}

function release([pointer, length]) {
  engine.tinyasr_dealloc(pointer, length);
}

function readString(pointer) {
  if (!pointer) return "";
  const bytes = new Uint8Array(engine.memory.buffer);
  let end = pointer;
  while (bytes[end]) end++;
  return new TextDecoder().decode(bytes.subarray(pointer, end));
}

function withCString(value, callback) {
  const buffer = alloc(new TextEncoder().encode(`${value}\0`));
  try {
    return callback(buffer[0]);
  } finally {
    release(buffer);
  }
}

async function gunzip(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return buffer;
  if (typeof DecompressionStream !== "function") {
    throw new Error("Bu Safari versiyasida modelni ochish qo‘llab-quvvatlanmaydi. iOS’ni yangilang.");
  }
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

async function fetchBytes(url) {
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error(`TinyASR fayli yuklanmadi (${response.status}).`);
  return response.arrayBuffer();
}

async function loadModel(compressed) {
  if (model) return;
  const asrBytes = new Uint8Array(await gunzip(compressed));
  const asr = alloc(asrBytes);
  const vadPointer = alloc(vad);
  const error = engine.tinyasr_alloc(512);
  try {
    model = engine.tinyasr_load(asr[0], asr[1], vadPointer[0], vadPointer[1], error, 512);
    if (!model) throw new Error(readString(error) || "TinyASR modelini yuklab bo‘lmadi.");
  } finally {
    release(asr);
    release(vadPointer);
    engine.tinyasr_dealloc(error, 512);
  }
}

async function cachedModel() {
  if (typeof caches === "undefined") return null;
  const cache = await caches.open(CACHE_NAME);
  const response = await cache.match(MODEL_URL);
  return response ? response.arrayBuffer() : null;
}

async function removeCachedModel() {
  if (typeof caches === "undefined") return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.delete(MODEL_URL);
  } catch {
    // A later download can still proceed if cache cleanup is unavailable.
  }
}

async function downloadModel() {
  const response = await fetch(MODEL_URL, { cache: "no-store" });
  if (!response.ok || !response.body) throw new Error(`Model serverdan yuklanmadi (${response.status}).`);

  const length = Number(response.headers.get("content-length")) || 0;
  const chunks = [];
  const reader = response.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    self.postMessage({ type: "download-progress", received, total: length });
  }

  const compressed = await new Blob(chunks).arrayBuffer();
  let persistent = false;
  try {
    if (typeof caches !== "undefined") {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(MODEL_URL, new Response(compressed, {
        headers: { "Content-Type": "application/gzip" },
      }));
      persistent = true;
    }
  } catch {
    // Continue with this download even if Safari declines local storage.
  }
  return { compressed, persistent };
}

function wordsText(words) {
  let text = "";
  for (const word of words) {
    if (text && !/\s$/.test(text) && !word.join) text += " ";
    text += word.text;
  }
  return text;
}

function consume(pointer) {
  if (!pointer) return;
  const events = JSON.parse(readString(pointer));
  for (const event of events) {
    if (event.type === "commit") {
      committed.push(...(event.words || []));
      partial = [];
    } else if (event.type === "replace") {
      committed = event.words || [];
      partial = [];
    } else if (event.type === "partial") {
      partial = [...(event.open || []), ...(event.tail || [])];
    }
  }
  self.postMessage({ type: "transcript", text: wordsText([...committed, ...partial]).trim() });
}

function finishSession() {
  if (!session) return;
  consume(engine.tinyasr_session_finish(session));
  engine.tinyasr_session_free(session);
  session = null;
}

async function init() {
  const wasmBytes = await fetchBytes(WASM_URL);
  const instantiated = await WebAssembly.instantiate(wasmBytes, {
    env: { now: () => performance.now() / 1000 },
  });
  engine = instantiated.instance.exports;
  const compressedVad = await fetchBytes(VAD_URL);
  vad = new Uint8Array(await gunzip(compressedVad));
  self.postMessage({ type: "engine-ready" });

  try {
    const cached = await cachedModel();
    if (!cached) {
      self.postMessage({ type: "model-missing" });
      return;
    }
    await loadModel(cached);
    self.postMessage({ type: "model-ready", persistent: true });
  } catch (error) {
    await removeCachedModel();
    self.postMessage({ type: "model-missing", warning: String(error?.message || error) });
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "init") {
      await init();
    } else if (data.type === "install") {
      const cached = await cachedModel();
      let persistent = !!cached;
      if (cached) {
        try {
          await loadModel(cached);
        } catch {
          await removeCachedModel();
          model = null;
          persistent = false;
        }
      }
      if (!model) {
        const result = await downloadModel();
        await loadModel(result.compressed);
        persistent = result.persistent;
      }
      self.postMessage({ type: "model-ready", persistent });
    } else if (data.type === "start") {
      finishSession();
      committed = [];
      partial = [];
      const languages = "uz-Latn";
      session = withCString(languages, (languagePointer) =>
        engine.tinyasr_session_new(model, languagePointer, languagePointer, 0, 1, 0));
      if (!session) throw new Error("TinyASR yozuvni boshlay olmadi.");
      self.postMessage({ type: "started" });
    } else if (data.type === "audio") {
      if (!session) return;
      const samples = new Float32Array(data.samples);
      const pointer = engine.tinyasr_alloc(samples.byteLength);
      new Float32Array(engine.memory.buffer, pointer, samples.length).set(samples);
      try {
        consume(engine.tinyasr_session_push(session, pointer, samples.length));
      } finally {
        engine.tinyasr_dealloc(pointer, samples.byteLength);
      }
    } else if (data.type === "stop") {
      finishSession();
      self.postMessage({ type: "stopped", text: wordsText(committed).trim() });
    } else if (data.type === "cancel") {
      if (session) engine.tinyasr_session_free(session);
      session = null;
      committed = [];
      partial = [];
      self.postMessage({ type: "cancelled" });
    }
  } catch (error) {
    if (session) engine?.tinyasr_session_free(session);
    session = null;
    self.postMessage({ type: "error", message: String(error?.message || error) });
  }
};
