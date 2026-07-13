const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
const DEFAULT_VOICE = "af_heart";

const VOICES = [
  { id: "af_heart", name: "Heart (US, female)", locale: "en-US" },
  { id: "af_bella", name: "Bella (US, female)", locale: "en-US" },
  { id: "af_nicole", name: "Nicole (US, female)", locale: "en-US" },
  { id: "af_sarah", name: "Sarah (US, female)", locale: "en-US" },
  { id: "am_michael", name: "Michael (US, male)", locale: "en-US" },
  { id: "am_fenrir", name: "Fenrir (US, male)", locale: "en-US" },
  { id: "am_puck", name: "Puck (US, male)", locale: "en-US" },
];

let modelPromise = null;

function getModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      const { KokoroTTS } = await import("kokoro-js");
      return KokoroTTS.from_pretrained(MODEL_ID, {
        dtype: "q8",
        device: "cpu",
      });
    })().catch((err) => {
      modelPromise = null;
      throw err;
    });
  }
  return modelPromise;
}

async function listVoices() {
  return VOICES;
}

function approxWordTimings(text, durationMs) {
  const tokens = text.split(/(\s+)/);
  const words = [];
  let chars = 0;
  for (const t of tokens) if (t.trim()) chars += t.trim().length;
  if (!chars) return words;

  let elapsed = 0;
  for (const t of tokens) {
    if (!t.trim()) continue;
    const share = (t.trim().length / chars) * durationMs;
    words.push({ text: t.trim(), offset: elapsed, duration: share });
    elapsed += share;
  }
  return words;
}

let queue = Promise.resolve();

async function synthesize(text, voice) {
  const run = async () => {
    const tts = await getModel();
    const audio = await tts.generate(text, { voice: voice || DEFAULT_VOICE });
    const wav = Buffer.from(audio.toWav());
    const durationMs = (audio.audio.length / audio.sampling_rate) * 1000;
    return {
      mime: "audio/wav",
      audio: wav,
      words: approxWordTimings(text, durationMs),
    };
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

module.exports = {
  id: "kokoro",
  online: false,
  listVoices,
  synthesize,
  DEFAULT_VOICE,
};
