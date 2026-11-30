// Logika AI bersama: dipakai server.js (lokal) dan api/chat.js (Vercel)
const sys = (lang) =>
  `Kamu adalah Nara AI, asisten yang ramah, jelas, dan ringkas. Jawab dalam ${
    lang === 'en' ? 'English' : 'Bahasa Indonesia'
  } kecuali pengguna memakai bahasa lain. Jangan memakai emoji.`;

const imgs = (m) => (m.images || []).slice(0, 4);

// ---- Rotasi banyak API key ----
// Isi di env: GEMINI_API_KEYS=key1,key2,key3 (atau satu key di GEMINI_API_KEY). Sama untuk GROQ.
const cool = new Map(); // key -> waktu boleh dipakai lagi (best effort)
const keysOf = (n) =>
  [...new Set([process.env[`${n}_API_KEYS`], process.env[`${n}_API_KEY`]].filter(Boolean).join(',').split(',').map((s) => s.trim()).filter(Boolean))];

function fail(msg, status) {
  const e = new Error(msg);
  e.retryable = [401, 403, 429, 500, 502, 503, 504].includes(status);
  return e;
}

async function withKeys(name, fn) {
  const all = keysOf(name);
  if (!all.length) throw new Error(`${name}_API_KEYS belum diisi di environment`);
  let ready = all.filter((k) => (cool.get(k) || 0) < Date.now());
  if (!ready.length) ready = all;
  const start = Math.floor(Math.random() * ready.length);
  let err;
  for (let i = 0; i < ready.length; i++) {
    const k = ready[(start + i) % ready.length];
    try {
      return await fn(k);
    } catch (e) {
      err = e;
      if (!e.retryable) throw e;
      cool.set(k, Date.now() + 60000); // key kena limit/error: istirahat 60 detik
    }
  }
  throw err;
}

async function callGemini(msgs, lang, gen) {
  const model = gen
    ? process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image'
    : process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const body = {
    contents: msgs.map((m) => {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      imgs(m).forEach((g) => parts.push({ inlineData: { mimeType: g.mime || 'image/jpeg', data: g.data } }));
      return { role: m.role === 'assistant' ? 'model' : 'user', parts: parts.length ? parts : [{ text: ' ' }] };
    }),
  };
  if (gen) body.generationConfig = { responseModalities: ['TEXT', 'IMAGE'] };
  else body.systemInstruction = { parts: [{ text: sys(lang) }] };
  return withKeys('GEMINI', async (key) => {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(d.error?.message || `Gemini error ${r.status}`, r.status);
    const parts = d.candidates?.[0]?.content?.parts || [];
    return {
      reply: parts.filter((p) => p.text).map((p) => p.text).join(''),
      images: parts.filter((p) => p.inlineData).map((p) => ({ mime: p.inlineData.mimeType, data: p.inlineData.data })),
    };
  });
}

async function callGroq(msgs, lang) {
  const lastImg = msgs.map((m) => imgs(m).length > 0).lastIndexOf(true); // Groq: gambar hanya di pesan terakhir yang memuatnya
  const model =
    lastImg >= 0
      ? process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct'
      : process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
  const messages = msgs.map((m, i) =>
    m.role === 'assistant' || i !== lastImg
      ? { role: m.role, content: m.content || ' ' }
      : {
          role: 'user',
          content: [
            { type: 'text', text: m.content || 'Jelaskan gambar ini.' },
            ...imgs(m).map((g) => ({ type: 'image_url', image_url: { url: `data:${g.mime || 'image/jpeg'};base64,${g.data}` } })),
          ],
        }
  );
  return withKeys('GROQ', async (key) => {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: sys(lang) }, ...messages] }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw fail(d.error?.message || `Groq error ${r.status}`, r.status);
    return { reply: d.choices?.[0]?.message?.content || '', images: [] };
  });
}

async function chat({ messages = [], provider = 'gemini', lang = 'id', gen = false } = {}) {
  const msgs = messages.slice(-20).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.content || '').slice(0, 6000),
    images: m.role === 'assistant' ? [] : m.images || [],
  }));
  const tries =
    gen && provider === 'gemini'
      ? [['gemini', () => callGemini(msgs, lang, true)]] // buat gambar hanya Gemini, tanpa fallback
      : provider === 'groq'
      ? [['groq', () => callGroq(msgs, lang)], ['gemini', () => callGemini(msgs, lang, false)]]
      : [['gemini', () => callGemini(msgs, lang, false)], ['groq', () => callGroq(msgs, lang)]];
  let err;
  for (const [via, fn] of tries) {
    try {
      return { status: 200, json: { ...(await fn()), via } };
    } catch (e) {
      err = e;
    }
  }
  return { status: 500, json: { error: err?.message || 'Gagal menghubungi AI' } };
}

module.exports = { chat, keysOf };
