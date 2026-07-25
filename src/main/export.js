const { ipcMain, dialog } = require("electron");
const fs = require("fs/promises");
const path = require("path");
const dns = require("dns").promises;
const NodeID3 = require("node-id3");
const edge = require("./tts/edge");

function sanitizeName(name, fallback = "Untitled") {
  const cleaned = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/, "")
    .trim();
  return cleaned || fallback;
}

function pad(n, total) {
  const width = Math.max(3, String(total).length);
  return String(n).padStart(width, "0");
}

function decodeDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const mime = m[1] || "application/octet-stream";
  const buffer = m[2]
    ? Buffer.from(m[3], "base64")
    : Buffer.from(decodeURIComponent(m[3]));
  return { mime, buffer };
}

async function isOnline() {
  try {
    await dns.lookup("speech.platform.bing.com");
    return true;
  } catch (_) {
    return false;
  }
}

function register() {
  ipcMain.handle("export:chooseDir", async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: "Choose export folder",
      properties: ["openDirectory", "createDirectory"],
    });
    return canceled ? null : filePaths[0];
  });

  ipcMain.handle("export:online", () => isOnline());

  ipcMain.handle(
    "export:prepareDir",
    async (_evt, { baseDir, author, title, coverDataUrl }) => {
      const bookDir = path.join(
        baseDir,
        sanitizeName(author, "Unknown Author"),
        sanitizeName(title),
      );
      await fs.mkdir(bookDir, { recursive: true });
      const cover = decodeDataUrl(coverDataUrl);
      if (cover) {
        const ext = cover.mime.includes("png") ? "png" : "jpg";
        await fs
          .writeFile(path.join(bookDir, `cover.${ext}`), cover.buffer)
          .catch(() => {});
      }
      return bookDir;
    },
  );

  ipcMain.handle(
    "export:chapterExists",
    async (_evt, { bookDir, filename }) => {
      try {
        const st = await fs.stat(path.join(bookDir, filename));
        return st.size > 0;
      } catch (_) {
        return false;
      }
    },
  );

  ipcMain.handle("export:synthChapter", async (_evt, { chunks, voice }) => {
    const { audio } = await edge.synthesizeChapter(chunks, voice);
    return audio.buffer.slice(
      audio.byteOffset,
      audio.byteOffset + audio.byteLength,
    );
  });

  ipcMain.handle(
    "export:writeChapter",
    async (_evt, { bookDir, filename, audio, tags }) => {
      const filePath = path.join(bookDir, filename);
      await fs.writeFile(filePath, Buffer.from(audio));

      const id3 = {
        title: tags.title || "",
        album: tags.album || "",
        artist: tags.artist || "",
        performerInfo: tags.artist || "",
        trackNumber: `${tags.track}/${tags.total}`,
      };
      const cover = decodeDataUrl(tags.coverDataUrl);
      if (cover) {
        id3.image = {
          mime: cover.mime,
          type: { id: 3, name: "front cover" },
          description: "Cover",
          imageBuffer: cover.buffer,
        };
      }
      NodeID3.write(id3, filePath);
      return filePath;
    },
  );
}

module.exports = { register, sanitizeName, pad, decodeDataUrl };
