'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (callback) => { ipcRenderer.on(channel, (_event, payload) => callback(payload)); };

// Main checks which window is calling, so a viewer cannot use the home actions.
contextBridge.exposeInMainWorld('db', {
  home: (action, ...args) => ipcRenderer.invoke('home', action, args),
  viewer: (action, ...args) => ipcRenderer.invoke('viewer', action, ...args),
  onState: listen('state'),
  onLog: listen('log'),
  onPeer: listen('peer'),
  onSignal: listen('signal'),
});
