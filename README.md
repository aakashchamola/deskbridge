# DeskBridge

Use your other PC from this one: its screen, mouse, keyboard, sound, microphone, clipboard and files. Like AnyDesk, but direct between your own PCs on your own network. No account, no server, no address to type.

![DeskBridge on a PC that is being controlled](docs/img/home.png)

## Install

Get the files from [Releases](https://github.com/aakashchamola/deskbridge/releases/latest).

**Ubuntu** (24.04 or newer, GNOME; tested on 26.04):
```
sudo apt install ./DeskBridge-<version>-amd64.deb
```
**Windows 10 / 11:** run `DeskBridge-Setup-<version>.exe`, or extract the `.zip` and run `DeskBridge.cmd`. The app is not code-signed, so SmartScreen warns: *More info*, then *Run anyway*. Allow it in the firewall on private networks.

## Use

1. Open DeskBridge on both PCs. They find each other on the same Wi-Fi or network.
2. Press **Control** on the PC in front of you.
3. On the other PC, check that both show the same number and press **Always allow**. From then on it connects without asking.

On Ubuntu, the PC being controlled also needs the desktop's own permission, once. Press **Give permission** in DeskBridge, turn on **Allow Remote Interaction**, choose the screen, press **Share**. Do this before you leave that PC alone.

In the connection window:

| | |
|---|---|
| **Sound**, **My mic**, **My sound** | hear that PC, talk through its speakers, play this PC's sound there |
| **Send file** | or drop files on the picture; they land in `Downloads/DeskBridge` |
| **Keys** | Alt+Tab, the Windows key and others that this PC would keep for itself |
| **Full screen** (Ctrl+Alt+F) | sends those keys too; move the mouse to the top edge for the menu |
| **1080p / 720p** | a smaller picture, faster on slow PCs |

**Just sound** connects without the screen. Copied text works on both PCs.

Closing the main window keeps DeskBridge running in the tray (Ubuntu: top right, Windows: next to the clock), so the PC stays reachable. Stop it with **Quit** in the window, in the tray menu, or in the right-click menu of the dock or taskbar icon. Turn on **Start with the computer** to reach a PC after a restart, once someone has signed in.

## Safety

- Nobody connects without being allowed on the PC itself. *Always allow* remembers a private key, not a name or an address, so another PC cannot pretend to be yours.
- Choose per device: control, only see and hear, or only sound. Change or remove it at any time.
- The PC being used always says so, in a notification, the window and the tray, and **Stop** ends it.
- Its microphone can only be switched on at that PC.
- Everything between the PCs is encrypted. Nothing goes through the internet.

## Limits

- Same network only. For another network, use a VPN that joins both PCs to one LAN (it must pass broadcasts).
- Windows does not let normal programs control administrator windows, the UAC question, the lock screen or the sign-in screen.
- Copy and paste is text only. Use **Send file** for the rest.
- On Ubuntu, one GNOME permission covers the screens chosen when it was given.

More: [troubleshooting](docs/TROUBLESHOOTING.md) · [how it works](docs/ARCHITECTURE.md)

## Build

```
npm install
npm start
npm test                # protocol, key map, file safety
node scripts/test-app.js  # the whole app, Windows only
npm run dist:linux      # .deb
npm run dist            # Windows installer, on Windows
```

MIT license.
