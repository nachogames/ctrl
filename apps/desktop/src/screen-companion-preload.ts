import { contextBridge, ipcRenderer } from "electron";

import {
  SCREEN_COMPANION_OVERLAY_ACTION_CHANNEL,
  SCREEN_COMPANION_OVERLAY_COMMAND_CHANNEL,
} from "./ipc/channels.ts";

contextBridge.exposeInMainWorld("screenCompanion", {
  onCommand: (listener: (command: unknown) => void) => {
    ipcRenderer.on(SCREEN_COMPANION_OVERLAY_COMMAND_CHANNEL, (_event, command: unknown) =>
      listener(command),
    );
  },
  act: (action: unknown) => ipcRenderer.send(SCREEN_COMPANION_OVERLAY_ACTION_CHANNEL, action),
});
