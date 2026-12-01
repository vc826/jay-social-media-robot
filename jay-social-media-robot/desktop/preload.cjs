const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("jayDesktop", Object.freeze({
  openFacebookWindow: () => ipcRenderer.invoke("jay:open-facebook")
}));
