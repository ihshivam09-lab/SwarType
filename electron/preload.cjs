const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("swarDesktop", {
  isDesktop: true,
  platform: process.platform,
  onToggleSpeak: (cb) => {
    if (typeof cb !== "function") return;
    ipcRenderer.on("swar:toggle-speak", () => cb());
  },
});
