# PhoneBridge Desktop

Electron desktop application for PhoneBridge. This repository is independently versioned and built.

## Development

Requires Node.js 22.11 or newer.

```bash
npm install
npm test
npm start
```

The desktop app currently targets Linux/Fedora and listens for the paired Android device on TCP port 8765. See the root PhoneBridge project documentation for the complete product architecture.

## Shared chat core

`src/chat-core.js` is the desktop-owned copy of the local chat/history core. The Android repository contains its own copy so both applications build independently. Keep the two copies synchronized when changing the shared chat data model or behaviour.
