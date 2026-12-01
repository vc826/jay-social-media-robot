const { app, BrowserWindow, shell, ipcMain } = require("electron");
const path = require("node:path");
const target = process.env.JAY_APP_URL || "http://localhost:10000";
let facebookWindow = null;

function createFacebookWindow() {
  if (facebookWindow && !facebookWindow.isDestroyed()) {
    facebookWindow.focus();
    return;
  }
  facebookWindow = new BrowserWindow({
    width: 1180, height: 850, minWidth: 800, minHeight: 600,
    title: "Facebook — JAY browser",
    webPreferences: {
      partition: "persist:jay-facebook",
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  facebookWindow.loadURL("https://www.facebook.com/");
  facebookWindow.on("closed", () => { facebookWindow = null; });
}
ipcMain.handle("jay:open-facebook", () => {
  createFacebookWindow();
  return { opened: true };
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 950, minWidth: 900, minHeight: 650,
    title: "JAY Social Media Robot",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  win.loadURL(target);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
}
app.whenReady().then(createWindow);
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
