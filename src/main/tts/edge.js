const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

const DEFAULT_VOICE = "en-US-AvaNeural";

const FALLBACK_VOICES = [
  { id: "en-US-AvaNeural", name: "Ava (US, female)", locale: "en-US" },
  { id: "en-US-AndrewNeural", name: "Andrew (US, male)", locale: "en-US" },
  { id: "en-US-EmmaNeural", name: "Emma (US, female)", locale: "en-US" },
  { id: "en-US-BrianNeural", name: "Brian (US, male)", locale: "en-US" },
];

let voiceCache = null;

async function listVoices() {
  if (voiceCache) return voiceCache;
  try {
    const tts = new MsEdgeTTS();
    const voices = await tts.getVoices();
    const en = voices
      .filter((v) => v.Locale && v.Locale.startsWith("en-US"))
      .map((v) => ({
        id: v.ShortName,
        name: v.FriendlyName || v.ShortName,
        locale: v.Locale,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    voiceCache = en.length ? en : FALLBACK_VOICES;
  } catch (_) {
    voiceCache = FALLBACK_VOICES;
  }
  return voiceCache;
}

function synthesize(text, voice) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    const done = (fn, arg) => {
      if (!settled) {
        settled = true;
        fn(arg);
      }
    };
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(
        voice || DEFAULT_VOICE,
        OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3,
        { wordBoundaryEnabled: true },
      );

      const { audioStream, metadataStream } = tts.toStream(text);
      const chunks = [];
      const words = [];

      if (metadataStream) {
        metadataStream.on("data", (chunk) => {
          try {
            const obj = JSON.parse(chunk.toString());
            for (const m of obj.Metadata || []) {
              if (m.Type === "WordBoundary") {
                words.push({
                  text: m.Data.text.Text,
                  offset: m.Data.Offset / 10000,
                  duration: m.Data.Duration / 10000,
                });
              }
            }
          } catch (_) {}
        });
      }

      audioStream.on("data", (d) => chunks.push(d));
      audioStream.on("end", () => {
        tts.close();
        done(resolve, {
          mime: "audio/mpeg",
          audio: Buffer.concat(chunks),
          words,
        });
      });
      audioStream.on("error", (err) => {
        tts.close();
        done(reject, err);
      });
    } catch (err) {
      done(reject, err);
    }
  });
}

const EXPORT_FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;

function synthOnce(tts, text) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, arg) => {
      if (!settled) {
        settled = true;
        fn(arg);
      }
    };
    try {
      const { audioStream } = tts.toStream(text);
      const chunks = [];
      audioStream.on("data", (d) => chunks.push(d));
      audioStream.on("end", () => done(resolve, Buffer.concat(chunks)));
      audioStream.on("error", (err) => done(reject, err));
    } catch (err) {
      done(reject, err);
    }
  });
}

async function synthesizeChapter(chunkTexts, voice, opts = {}) {
  const retries = opts.retries != null ? opts.retries : 3;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));

  let tts = null;
  const connect = async () => {
    tts = new MsEdgeTTS();
    await tts.setMetadata(voice || DEFAULT_VOICE, EXPORT_FORMAT, {
      wordBoundaryEnabled: false,
      sentenceBoundaryEnabled: false,
    });
  };

  const out = [];
  try {
    await connect();
    for (const text of chunkTexts) {
      if (!text || !text.trim()) continue;
      let attempt = 0;
      for (;;) {
        try {
          out.push(await synthOnce(tts, text));
          break;
        } catch (err) {
          attempt += 1;
          if (attempt > retries) throw err;
          try {
            tts.close();
          } catch (_) {}
          await sleep(500 * attempt);
          await connect();
        }
      }
    }
  } finally {
    try {
      if (tts) tts.close();
    } catch (_) {}
  }

  return { mime: "audio/mpeg", audio: Buffer.concat(out) };
}

module.exports = {
  id: "edge",
  online: true,
  listVoices,
  synthesize,
  synthesizeChapter,
  DEFAULT_VOICE,
};
