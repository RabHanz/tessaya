/** The voice page's one bridge: the echo-cancelled mic frames for talk-over (voicePlayer.ts), nothing else of Electron. */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("earIpc", {
  frame: (pcm: Int16Array) => ipcRenderer.send("tessaya-ear:frame", pcm),
});
