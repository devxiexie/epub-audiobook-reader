const { app, ipcMain } = require("electron");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

let baseDir, booksDir, indexPath;
let index = { books: [] };

function init() {
  baseDir = app.getPath("userData");
  booksDir = path.join(baseDir, "books");
  indexPath = path.join(baseDir, "library.json");
  fs.mkdirSync(booksDir, { recursive: true });
  try {
    index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    if (!Array.isArray(index.books)) index = { books: [] };
  } catch (_) {
    index = { books: [] };
  }
}

async function persist() {
  await fsp.writeFile(indexPath, JSON.stringify(index, null, 2));
}

function register() {
  ipcMain.handle("library:list", () =>
    [...index.books].sort((a, b) => b.addedAt - a.addedAt),
  );

  ipcMain.handle(
    "library:add",
    async (_evt, { title, author, cover, bytes }) => {
      const id = crypto.randomUUID();
      const file = path.join(booksDir, `${id}.epub`);
      await fsp.writeFile(file, Buffer.from(bytes));
      const record = {
        id,
        title: title || "Untitled",
        author: author || "",
        cover: cover || null,
        file,
        addedAt: Date.now(),
        progress: null,
      };
      index.books.push(record);
      await persist();
      return record;
    },
  );

  ipcMain.handle("library:remove", async (_evt, id) => {
    const book = index.books.find((b) => b.id === id);
    if (book) {
      await fsp.rm(book.file, { force: true }).catch(() => {});
      index.books = index.books.filter((b) => b.id !== id);
      await persist();
    }
    return true;
  });

  ipcMain.handle("library:updateProgress", async (_evt, id, progress) => {
    const book = index.books.find((b) => b.id === id);
    if (book) {
      book.progress = progress;
      await persist();
    }
    return true;
  });
}

module.exports = { init, register };
