const { ipcMain } = require("electron");
const dns = require("dns").promises;
const edge = require("./edge");
const kokoro = require("./kokoro");

const engines = { edge, kokoro };

async function isOnline() {
  try {
    await dns.lookup("speech.platform.bing.com");
    return true;
  } catch (_) {
    return false;
  }
}

function register() {
  ipcMain.handle("tts:online", () => isOnline());

  ipcMain.handle("tts:voices", async (_evt, engineId) => {
    const engine = engines[engineId] || kokoro;
    return engine.listVoices();
  });

  ipcMain.handle(
    "tts:synthesize",
    async (_evt, { engine: requested, voice, text }) => {
      let engineId = engines[requested] ? requested : "kokoro";
      let useVoice = voice;
      let fellBack = false;

      if (engineId === "edge" && !(await isOnline())) {
        engineId = "kokoro";
        useVoice = undefined;
        fellBack = true;
      }

      const run = async (id, v) => {
        const out = await engines[id].synthesize(text, v);
        const buf = out.audio;
        const ab = buf.buffer.slice(
          buf.byteOffset,
          buf.byteOffset + buf.byteLength,
        );
        return {
          engine: id,
          fellBack,
          mime: out.mime,
          audio: ab,
          words: out.words,
        };
      };

      try {
        return await run(engineId, useVoice);
      } catch (err) {
        if (engineId === "edge") {
          return run("kokoro", undefined).then((r) => ({
            ...r,
            fellBack: true,
          }));
        }
        throw err;
      }
    },
  );
}

module.exports = { register };
