# VisioBall

## Student adaptation — current review version

This review version builds on the supplied VisioBall student project. The original BLE connection, navigation, music player, and 3D interaction are part of the starting code. My current contribution is a mint/teal UI direction across the app, a locally saved training routine, and a draft Supabase data model for a possible future cloud backend. See [`docs/stakeholder-review.md`](docs/stakeholder-review.md) for review questions and [`backend/supabase-schema.sql`](backend/supabase-schema.sql) for the backend proposal. The cloud schema is not connected to the app yet. Credit the original repository and author when presenting or submitting this adaptation.

A React Native mobile application for connecting to and controlling a BLE-enabled smart training ball. Built as a student prototype using Expo, Three.js, and `react-native-ble-plx`.

---

## Features

- **Bluetooth scanning & connection** - scans for nearby BLE devices, connects to the VisioBall, and maintains a persistent session across screens
- **3D ball visualization** - interactive Three.js model that responds to touch (pan to rotate) and reflects device state
- **Device control** - send BLE commands (`ON`, `OFF`, `FREQ:<hz>`, `SLEEP`, `WAKE`, custom) directly from the app
- **Radar screen** - animated BLE search visualization with pulse rings while scanning
- **Sound & music player** - track list with volume control, frequency slider, and playback UI
- **Saved training routine** - save speed, interval, motor mode, and light mode locally on the phone
- **Light controls** - on the main control screen, toggle the connected
  ball's light and adjust brightness. Light and audio status are read from
  the ball using the versioned BLE status protocol; this requires updated
  firmware. Brightness is sent when released and does not turn the light on.
  The ball turns it off on a deliberate disconnect, but keeps its current
  light and audio settings on unexpected connection loss.
- **Connection recovery** - while the app is running it retries an unexpected
  BLE loss; manual disconnect cancels retries. The updated ball firmware is
  required to distinguish these cases. Background or closed-app recovery
  depends on OS and browser restrictions. On the DevKit, ten consecutive
  minutes without movement after loss causes deep sleep.
- **Audio mute** - mute or restore the previous volume without pausing audio.
- **Light & dark theme** - full theme system with a deep teal dark mode and a mint light mode, applies across the app
- **5 languages** - English, Dutch, French, German, Bulgarian (switch in Settings)
- **Settings** - theme toggle, language picker, links to Privacy Policy, Terms of Service, and Firmware History

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | [Expo](https://expo.dev) SDK 54 |
| Language | TypeScript 5.9 |
| Navigation | [Expo Router](https://expo.github.io/router) v6 (file-based) |
| 3D Rendering | [@react-three/fiber](https://docs.pmnd.rs/react-three-fiber) + [Three.js](https://threejs.org) via `expo-gl` |
| Bluetooth | [react-native-ble-plx](https://github.com/dotintent/react-native-ble-plx) |
| Animations | React Native `Animated` API + `react-native-reanimated` |
| Styling | `StyleSheet.create` with a typed theme system |
| Gradients | `expo-linear-gradient` |
| i18n | Custom `I18nContext` with 5-locale translation map |

---

## Project Structure

```
visiobal/
├── app/                        # Screens (Expo Router file-based routing)
│   ├── _layout.tsx             # Root layout — providers + Stack navigator
│   ├── index.tsx               # Splash / loading screen
│   ├── landing.tsx             # Home screen — 3D ball, music player, scan button
│   ├── scan.tsx                # BLE device list + connect / disconnect
│   ├── control.tsx             # Main control screen — commands, sheet menu, tiles
│   ├── radar.tsx               # Animated radar while searching for a device
│   ├── sound.tsx               # Music player — track list, volume, frequency
│   ├── settings.tsx            # Theme toggle, language picker, links
│   ├── privacy.tsx             # Privacy policy
│   ├── terms.tsx               # Terms of service
│   └── firmware-history.tsx    # ESP32 firmware changelog
│
├── src/
│   ├── components/
│   │   ├── VisioballModel.tsx  # Three.js textured ball + background dust
│   │   ├── FrequencySlider.tsx # Custom PanResponder slider with step snapping
│   │   └── deviceListItem.tsx  # BLE scan result row
│   ├── context/
│   │   ├── ThemeContext.tsx    # isDark, theme, toggleTheme
│   │   └── I18nContext.tsx     # locale, setLocale, t(key)
│   ├── hooks/
│   │   └── useBluetoothSession.ts  # BLE session state (connect, disconnect, send)
│   ├── services/
│   │   └── bluetoothService.ts     # Low-level BLE scan + write logic
│   ├── i18n/
│   │   └── translations.ts    # All strings for en / nl / fr / de / bg
│   ├── types/
│   │   └── bluetooth.ts       # Shared BLE TypeScript types
│   └── utils/
│       ├── configureThreeNativeRenderer.ts
│       └── filterKnownThreeLogs.js
│
├── assets/                     # App icons, splash screen, ball texture
├── docs/                       # Architecture diagram, user flow, research docs
└── app.json                    # Expo project config (package name, plugins, EAS)
```

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org) 18 or newer
- [Expo CLI](https://docs.expo.dev/more/expo-cli/) — `npm install -g expo-cli`
- Android device or emulator (Bluetooth BLE requires a real device for actual connectivity)

### Install

```bash
git clone <repo-url>
cd visiobal
npm install
```

### Run

```bash
# Start the dev server
npm start

# Run directly on Android
npm run android

# Run on iOS
npm run ios

# Run in browser (Web Bluetooth requires a supported browser and secure context)
npm run web
```

> **Note:** Expo Go does **not** support `react-native-ble-plx`. Use a [development build](https://docs.expo.dev/develop/development-builds/introduction/) or `expo run:android` for Bluetooth features.

---

## Server Games

Open **Spellen** from the connection screen or the controller's game icon.
Games are loaded from `GET /games` on the Visioball Go server, not from a
local hardcoded list. Starting a game returns to the main control screen after
ball confirms the selected audio file has loaded.

Games use an `audioType` ID derived from a catalog name: lowercase with spaces
and underscores replaced by hyphens. The current files expose `musicbox`,
`piano`, `xylophone`, `fireball`, `hedwigs-theme` and `synth`. Update server
presets that use the old `music-box`, `wav` or `mozzi` IDs; unavailable IDs
produce an explicit error and do not silently select a different track.
Mode indices are resolved from the connected ball, never hardcoded.

### Audio BLE protocol

The sound library reads the ball's LittleFS metadata, not local app assets.
The sound page, landing page, controller and games all use this same catalog.
No audio is downloaded to the phone.

- Service: `4fafc201-1fb5-459e-8fcc-c5c9c331914b`.
- Read audio catalog: `a1b2c3d4-1111-2222-3333-abcdefabcdf1`.
  The complete JSON value is at most 512 bytes (GATT long read); schema:
  `{"version":1,"modes":[{"index":0,"name":"Musicbox","type":"sf2"}]}`.
  Types are `sf2`, `wav`, `synth`. Names currently use ASCII letters, digits,
  spaces, underscores and hyphens. Read again on every connection.
- Command: `beb5483e-36e1-4688-b7f5-ea07361b26a8`.
  Write `MODE:<index>` using a catalog index (0-24). File selection does not
  unmute the ball. The app waits for confirmation, then sends `PLAY`.
- Read/notify status: `a1b2c3d4-1111-2222-3333-abcdefabcdf0`.
  Version 2 bytes: `[2, flags, lightIntensity, audioVolume, batteryPercent,
  audioModeIndex]`. Flags retain the v1 meanings. `255` in byte 5 means no
  active/loaded audio selection. Failed file loads are logged on the ball;
  the app times out after 15 seconds rather than showing success.
  Version 1 status remains readable but cannot confirm audio selection.

Missing/invalid catalogs show an error instead of a hardcoded list. After
updating the N32R16 firmware, upload the five audio files with PlatformIO's
`uploadfs` task and reconnect the app. The complete files require the N32R16's
larger filesystem and PSRAM; the XIAO cannot hold this full collection.

The server address can be changed on the games screen. Web defaults to the
the current origin on HTTPS or the browser's hostname on port 8082 on HTTP;
native defaults to localhost. Set
`EXPO_PUBLIC_GAME_API_URL` before building to provide a different default.
On a phone, use the PC's LAN/hotspot IP, never localhost.

### Installable offline web app

Build and deploy the entire `dist` directory at the root of
`https://visioball-demo.rongroenen.com`:

```bash
npm run build:web
```

The build creates the manifest, icons and versioned service worker. The supplied
design is stored as a 1024×1024 master in `assets/images/pwa-master.png`; it was
upscaled from the supplied image. Cloudflare and the origin must serve `/sw.js`
without long-lived caching, and static paths must not be redirected to the games
API. Serve the exported HTML routes as before. HTTPS is required on phones;
`localhost` is also a secure context for desktop testing.

- **iPhone/iPad:** open the HTTPS site in Safari, then Share → Add to Home Screen
  and select Open as Web App if offered. The installed app uses Apple's web
  runtime and **does not inherit Beac.io's Bluetooth bridge**. Use Beac.io itself
  (if it exposes `navigator.bluetooth.requestDevice`) or a native iOS build for
  BLE. Offline support inside Beac.io depends on its service-worker support.
- **Android:** use a Web Bluetooth-capable browser such as Chrome and install
  when prompted or through the browser menu. Bluetooth and location permissions
  may be required. Test BLE on an actual device.
- **Windows/macOS:** use the browser's install prompt or menu when available.
  BLE support depends on browser and operating system.

Open the site online first and allow the service worker to finish installing.
The interface and exported assets are then cached for offline startup. The
offline indicator reflects the browser's network status, not BLE connectivity:
direct BLE can work without internet in supported browsers, while server games
still need the server. No games API responses are cached. Browser storage can be
evicted, and private browsing or unsupported webviews can prevent offline use.

New builds are cached when the site is visited online; they activate after
the old app windows are closed. Reload/reopen online to check for updates. Verify
the installed app on each target device, including a real BLE connection; a
desktop browser test cannot establish iOS or Android Bluetooth support.

---

## Bluetooth Setup

The app communicates with an ESP32 over BLE using a UART-style service:

- **Device name:** `Visioball`
- **Characteristics:** separate RX (write) and TX (notify)

On native devices, scan results appear as they are found; select the desired
ball to connect. On web, select it in the browser's Bluetooth picker. The app
opens the control screen immediately after connecting. Browser and operating
system Bluetooth permission prompts still apply.

### Android permissions

The following are already configured in `app.json`:

```json
"android.permissions": [
  "BLUETOOTH_SCAN",
  "BLUETOOTH_CONNECT",
  "ACCESS_FINE_LOCATION"
]
```

### Supported commands

| Command | Effect |
|---|---|
| `ON` | Start LED behavior |
| `OFF` | Stop LED behavior |
| `FREQ:<hz>` | Set blink frequency (1–10 Hz) |
| `SLEEP` | Enter low-power mode |
| `WAKE` | Exit low-power mode |
| `STATUS?` | Request current state (power, blink, frequency) |

---

## Internationalisation

Switch language in **Settings → Language**. Supported locales:

| Code | Language |
|---|---|
| `en` | English |
| `nl` | Dutch |
| `fr` | French |
| `de` | German |
| `bg` | Bulgarian |

All UI strings are defined in [`src/i18n/translations.ts`](src/i18n/translations.ts). The `t(key)` helper falls back to English if a key is missing in the active locale.

---

## Theme System

Every screen uses a `makeStyles(theme: ThemeColors)` pattern — styles are recomputed via `useMemo` whenever the theme changes. Toggle between dark and light in **Settings → Appearance**.

```ts
const { isDark, theme, toggleTheme } = useTheme();
```

`ThemeColors` covers 18 tokens: backgrounds, text levels, borders, gradient stops, tick marks, and status bar style.

---

## Linting

```bash
npm run lint
```

Uses the [Expo ESLint config](https://docs.expo.dev/guides/using-eslint/).

---

## Documentation

Additional project documentation is in the [`docs/`](docs/) folder:

- `Architecture-application.png` — system architecture diagram
- `Userflow Diagram - App.png` — screen-by-screen user flow
- `Visioball_App_Tech_Stack_Decisions.docx` — rationale for technology choices
- `MoSCoW Prioritisation – Visioball.docx` — feature priority list

---

## Disclaimer

VisioBall is a **student prototype** built for learning, testing, and demonstration purposes. It is not a production product. Features may be incomplete, and the app is provided as-is without any warranty.
