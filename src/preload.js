const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('bridge', {
  getState: invoke('getState'),
  getPairing: invoke('getPairing'),
  getCalendar: invoke('getCalendar'),
  onState: (callback) => ipcRenderer.on('state', (_e, state) => callback(state)),
  onCalendar: (callback) => ipcRenderer.on('calendar', (_e, data) => callback(data)),
  dismiss: (key) => ipcRenderer.send('dismiss', key),
  dismissAll: () => ipcRenderer.send('dismissAll'),
});

contextBridge.exposeInMainWorld('mail', {
  accounts: invoke('mail:accounts'),
  add: invoke('mail:add'),
  remove: invoke('mail:remove'),
  list: invoke('mail:list'),
  read: invoke('mail:read'),
  send: invoke('mail:send'),
  help: invoke('mail:help'),
});

const listen = (channel) => (callback) => ipcRenderer.on(channel, (_e, data) => callback(data));

contextBridge.exposeInMainWorld('contactsApi', {
  get: invoke('contacts:get'),
  onChange: listen('contacts'),
  merge: invoke('contacts:merge'),
  keepSeparate: invoke('contacts:separate'),
  unmerge: invoke('contacts:unmerge'),
  openFolder: invoke('contacts:folder'),
});

contextBridge.exposeInMainWorld('sms', {
  get: invoke('messages:get'),
  onChange: listen('messages'),
  send: invoke('messages:send'),
});

contextBridge.exposeInMainWorld('calls', {
  dial: invoke('calls:dial'),
  get: invoke('calls:get'),
  onChange: (callback) => ipcRenderer.on('calls', (_e, data) => callback(data)),
});

contextBridge.exposeInMainWorld('link', {
  get: invoke('link:get'),
  rename: invoke('link:rename'),
  unlink: invoke('link:unlink'),
  onChange: (callback) => ipcRenderer.on('link', (_e, data) => callback(data)),
});

contextBridge.exposeInMainWorld('planner', {
  add: invoke('planner:add'),
  done: invoke('planner:done'),
  remove: invoke('planner:delete'),
});

contextBridge.exposeInMainWorld('weather', { get: invoke('weather:get'), setCity: invoke('weather:setCity') });

contextBridge.exposeInMainWorld('files', {
  send: invoke('files:send'),
  openFolder: invoke('files:folder'),
  onReceived: listen('file'),
});

contextBridge.exposeInMainWorld('chat', {
  get: invoke('chat:get'),
  onChange: listen('chat'),
  createDirect: invoke('chat:direct'),
  createGroup: invoke('chat:group'),
  send: invoke('chat:send'),
});
