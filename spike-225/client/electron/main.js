// Spike #225, throwaway: the smallest embedded-Chromium wrapper (Electron). One kiosk window, a persistent profile,
// and no way past a certificate error (Electron refuses by default unless the app handles 'certificate-error').
const { app, BrowserWindow } = require("electron");

app.setPath("userData", process.env.WRAPPER_DATA);
console.error("Electron", process.versions.electron, "Chromium", process.versions.chrome);
app.whenReady().then(() => {
  const window = new BrowserWindow({ kiosk: true, fullscreen: true, autoHideMenuBar: true });
  window.loadURL(process.env.WALL_URL);
});
app.on("window-all-closed", () => app.quit());
process.on("SIGTERM", () => app.quit());
