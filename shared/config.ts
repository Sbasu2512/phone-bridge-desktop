// The one place that says where the chat server is and how the apps talk to it.
// Change a value here (and copy the file to the other app, see README) and nothing else needs touching.
//
// API_BASE_URL is empty on purpose: until you fill it in, chats are saved on the device and messages
// wait as "Waiting for chat server". Example once you have a server: 'https://chat.example.com'
export type Route = { method?: string; path: string };
export type Config = {
  API_BASE_URL: string;
  // Chat. {username} and {mediaId} are replaced by the app.
  ROUTES: {
    stream: { path: string };
    deviceBundles: Required<Route>;
    uploadMedia: Required<Route>;
    downloadMedia: Required<Route>;
    iceServers: Required<Route>;
  };
  // Accounts: {userId}, {username} and {deviceId} are replaced by the app.
  ACCOUNT_ROUTES: {
    usernameAvailable: Required<Route>;
    createUser: Required<Route>;
    getUser: Required<Route>;
    registerAccountDevice: Required<Route>;
    listAccountDevices: Required<Route>;
    revokeAccountDevice: Required<Route>;
    startVerification: Required<Route>;
  };
  APPROVAL_VALID_MS: number;
  REQUEST_TIMEOUT_MS: number;
  RECONNECT_MIN_MS: number;
  RECONNECT_MAX_MS: number;
  PING_MS: number;
  SEND_TIMEOUT_MS: number;
  MAX_FILE_BYTES: number;
  CRYPTO: {
    PREKEY_ROTATE_DAYS: number;
    PREKEY_KEEP_DAYS: number;
    MAX_SKIPPED_GROUP_KEYS: number;
    PAD_TO: number;
    MAX_MESSAGE_BYTES: number;
    NEW_DEVICE_POLICY: 'require-approval' | 'trust';
  };
};

export const config: Config = {
  API_BASE_URL: '',

  // Paths on the server. Messages travel over the WebSocket; files and call settings over signed HTTP.
  ROUTES: {
    stream: { path: '/v1/stream' }, // WebSocket; http(s) in API_BASE_URL becomes ws(s)
    deviceBundles: { method: 'GET', path: '/user/username/{username}/devices' }, // public keys of a person's devices
    uploadMedia: { method: 'POST', path: '/v1/media' },
    downloadMedia: { method: 'GET', path: '/v1/media/{mediaId}' },
    iceServers: { method: 'GET', path: '/v1/calls/ice' }, // calls are off on the server until a TURN server exists
  },

  ACCOUNT_ROUTES: {
    usernameAvailable: { method: 'GET', path: '/user/username/{username}/availability' },
    createUser: { method: 'POST', path: '/user' },
    getUser: { method: 'GET', path: '/user/{userId}' },
    registerAccountDevice: { method: 'POST', path: '/user/{userId}/devices' },
    listAccountDevices: { method: 'GET', path: '/user/{userId}/devices' },
    revokeAccountDevice: { method: 'DELETE', path: '/user/{userId}/devices/{deviceId}' },
    startVerification: { method: 'POST', path: '/user/{userId}/verification' },
  },
  // A signed approval (linking a desktop, revoking a device) is valid for this long. The server allows at most 10 minutes.
  APPROVAL_VALID_MS: 5 * 60 * 1000,

  REQUEST_TIMEOUT_MS: 15000,
  RECONNECT_MIN_MS: 1000,
  RECONNECT_MAX_MS: 60000,
  PING_MS: 25000,
  SEND_TIMEOUT_MS: 15000, // how long to wait for the server to accept a message
  MAX_FILE_BYTES: 100 * 1024 * 1024, // same limit as the server (MEDIA_MAX_BYTES)

  // Cryptography settings. These are not secrets; keys are made on each device and never stored in a repository.
  CRYPTO: {
    PREKEY_ROTATE_DAYS: 7, // new signed prekey this often (limits what a stolen key can decrypt)
    PREKEY_KEEP_DAYS: 14, // old prekeys are kept this long so late messages still open, then destroyed
    MAX_SKIPPED_GROUP_KEYS: 1000, // out-of-order group messages tolerated per sender
    PAD_TO: 256, // message sizes are rounded up to this many bytes
    MAX_MESSAGE_BYTES: 16384,
    // When a contact shows up with an additional device: 'require-approval' (safe default) or 'trust'.
    NEW_DEVICE_POLICY: 'require-approval',
  },
};
