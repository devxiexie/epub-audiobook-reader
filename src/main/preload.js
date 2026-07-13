const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  openEpubs: () => ipcRenderer.invoke("dialog:openEpubs"),
  readEpub: (filePath) => ipcRenderer.invoke("epub:read", filePath),
  library: {
    list: () => ipcRenderer.invoke("library:list"),
    add: (record) => ipcRenderer.invoke("library:add", record),
    remove: (id) => ipcRenderer.invoke("library:remove", id),
    updateProgress: (id, progress) =>
      ipcRenderer.invoke("library:updateProgress", id, progress),
  },
  tts: {
    online: () => ipcRenderer.invoke("tts:online"),
    voices: (engineId) => ipcRenderer.invoke("tts:voices", engineId),
    synthesize: (req) => ipcRenderer.invoke("tts:synthesize", req),
  },
});
