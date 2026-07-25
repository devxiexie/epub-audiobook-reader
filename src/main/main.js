const { app, BrowserWindow, ipcMain, dialog } = require("electron");
const fs = require("fs/promises");
const path = require("path");
const library = require("./library");
const tts = require("./tts");
const exporter = require("./export");

const isDev = process.argv.includes("--dev");

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 720,
    minHeight: 520,
    backgroundColor: "#1e1e22",
    title: "EPUB Audiobook Reader",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  if (isDev) win.webContents.openDevTools({ mode: "detach" });
}

ipcMain.handle("dialog:openEpubs", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: "Open EPUB",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "EPUB books", extensions: ["epub"] }],
  });
  return canceled ? [] : filePaths;
});

ipcMain.handle("epub:read", async (_evt, filePath) => {
  const buf = await fs.readFile(filePath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

app.whenReady().then(() => {
  library.init();
  library.register();
  tts.register();
  exporter.register();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
