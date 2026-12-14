import { contextBridge, ipcRenderer } from 'electron';

const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
const listen = (channel: string) => (callback: (data: unknown) => void) =>
  ipcRenderer.on(channel, (_e, data: unknown) => callback(data));

contextBridge.exposeInMainWorld('bridge', {
  getState: invoke('getState'),
  getPairing: invoke('getPairing'),
  getCalendar: invoke('getCalendar'),
  onState: listen('state'),
  onCalendar: listen('calendar'),
  dismiss: (key: string) => ipcRenderer.send('dismiss', key),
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
  detect: invoke('mail:detect'),
  render: invoke('mail:render'),
  seen: invoke('mail:seen'),
  flag: invoke('mail:flag'),
  delete: invoke('mail:delete'),
  sync: invoke('mail:sync'),
  searchServer: invoke('mail:searchServer'),
  settings: invoke('mail:settings'),
  setSetting: invoke('mail:setSetting'),
  onEvent: listen('mail:event'),
  onCompose: listen('mail:compose'),
});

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
  onChange: listen('calls'),
});

contextBridge.exposeInMainWorld('link', {
  get: invoke('link:get'),
  rename: invoke('link:rename'),
  unlink: invoke('link:unlink'),
  onChange: listen('link'),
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
  load: invoke('chat:load'),
  release: invoke('chat:release'),
  status: invoke('chat:status'),
  setProfile: invoke('chat:profile'),
  approve: invoke('chat:approve'),
});
