const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('peerMesh', Object.freeze({
  command: (command, value) => ipcRenderer.invoke('mesh:command', command, value),
  subscribe: listener => {
    if (typeof listener !== 'function') throw new TypeError('Expected state listener');
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('mesh:state', handler);
    return () => ipcRenderer.removeListener('mesh:state', handler);
  },
}));
