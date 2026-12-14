# PhoneBridge Desktop

Electron app for Linux (built and tested on Fedora Workstation 45). Shows your Android phone's notifications,
SMS with contacts, calls, calendar and planner, contacts and files, plus email and weather that run on the PC.
It pairs with the PhoneBridge Mobile app over your own Wi-Fi.

This repository is one of four: `desktop` (this), `mobile`, `server` and `master` (the release repository
that pulls `desktop` and `mobile` in as submodules and builds the downloads).

## Branches

| Branch | Use |
|---|---|
| `dev` | Day-to-day work. Push freely. |
| `master` | Tested code. Changes arrive from `dev` by pull request. |
| `public` | Code that has been released. Changes arrive from `master` by pull request. The release repository builds from here. |

CI (`.github/workflows/ci.yml`) runs the tests on every push and pull request, and checks that the Fedora
package builds for anything going into `public`.

## Run it

Needs Node 22.11 or newer and yarn.

    yarn install
    yarn test
    yarn start

It listens on TCP 8765. If the phone cannot connect: `sudo firewall-cmd --add-port=8765/tcp`

## Layout

    src/            main process, preload, renderer (src/ui), mail, phone data
    shared/         chat-core.ts: the chat engine that mobile also has a copy of (see shared/README.md)
    assets/         icon sources and generated SVGs
    build/icons/    PNG icons used by the RPM
    scripts/        build-rpm.sh (Fedora package), make-icons.py (rebuilds every icon)
    test/           node --test

## Build the Fedora package

    sudo dnf install rpm-build ruby ruby-devel gcc make libxcrypt-compat
    scripts/build-rpm.sh            # writes dist/PhoneBridge-<version>.rpm
    sudo dnf install ./dist/PhoneBridge-*.rpm

The release repository runs the same script, so a package that builds here builds there.

## Icons

`python3 scripts/make-icons.py` rebuilds `assets/icons/`, `build/icons/` and `src/icons/` from the two PNGs in
`assets/icon-source/`. Needs `pip install vtracer potracer pillow numpy` and `rsvg-convert`
(`sudo dnf install librsvg2-tools`).

## Behaviour worth knowing

- **Pairing:** the QR code holds this PC's address, a secret token and the certificate fingerprint. Anyone
  with the QR code can act as your phone. Unlinking on the Phone page replaces the token. To reset by hand,
  delete `~/.config/phonebridge-desktop/identity.json` and restart.
- **Contacts** are saved unencrypted in `~/Documents/PhoneBridge`. Merging changes only the PC copy.
- **Files:** up to 4 GB, one at a time. Received files go to `~/Downloads/PhoneBridge`.
- **Weather:** Open-Meteo, free for non-commercial use only.
- **Email:** independent of the phone. Gmail and Yahoo need an app password, Microsoft needs your own app
  registration (client ID). Secrets are encrypted with the desktop keyring.
- **Texts sent from the PC:** Android does not store texts sent by an app that is not the default SMS app, so
  the PC keeps its own copy (`sent-sms.json` in the app data folder).
- **Internet chat:** the interface and encrypted local history exist, but nothing is delivered until the
  server exists. End-to-end encryption still has to be built into the transport (see `shared/README.md`).

## TypeScript

Everything is TypeScript (`src/`, `shared/`, `test/`). `yarn build` compiles to `out/` (git-ignored), `yarn typecheck` checks without writing, `yarn test` builds and runs the tests, `yarn start` builds and opens the app, `yarn dist` builds the Fedora RPM, `yarn pack:dir` makes an unpacked app for a quick look. Renderer scripts in `src/ui/` are compiled by `tsconfig.ui.json` (browser scripts, no imports); the rest by `tsconfig.json` (strict). Tests use a slightly looser setting (`tsconfig.test.json`).
