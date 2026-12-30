# Troubleshooting

Check the **Log** section at the bottom of the DeskBridge window first. To print
logs to the terminal, start with `DB_LOG=1`.

## The two PCs do not see each other

- DeskBridge must be open on both PCs, on the same local network.
- Turn on **Let nearby PCs find this one** in the Home window settings. When it
  is off, beacons stop and incoming connections are refused.
- Allow DeskBridge through the firewall for **both TCP and UDP port 47811** on
  private networks. (If 47811 is busy, TCP falls back to another free port,
  which is announced in the UDP beacon.)
- Guest Wi-Fi and router "client isolation" / "AP isolation" block devices from
  seeing each other. Switch to a regular LAN or Wi-Fi network that allows local
  traffic.

## Black screen or no picture on Ubuntu

- DeskBridge needs the desktop's remote-desktop permission (`xdg-desktop-portal`).
  Click **Give permission** in the Home window and press **Share** after picking
  your screen.
- If the picture is still black or fails, click **Give the screen permission again** at the end of the settings, make
  sure **Remember This Selection** is ticked, select your screen, and press
  **Share**.
- Check that the required system packages are installed (`python3`, `python3-gi`,
  `gir1.2-gstreamer-1.0`, `gstreamer1.0-plugins-base`, `gstreamer1.0-pipewire`,
  `xdg-desktop-portal`). Errors from `lib/portal.py` show up in the Log.

## I can watch the screen, but mouse and keyboard do not work

- On Ubuntu, **Allow Remote Interaction** must be turned on in the system
  permission dialog. If the Home window says other PCs can only watch, give the
  permission again with **Allow Remote Interaction** turned on.
- When approving a connection request on the host PC, make sure **It may** was
  set to *use the mouse and keyboard, see and hear*, not *only see and hear*.
- You can change a remembered PC's permission at the bottom of its card under
  *Without asking, it may...*.

## Keys like Alt+Tab or Super stay on this PC

- Switch to **Full screen** (`Ctrl+Alt+F`). Full screen requests keyboard lock
  so combinations like `Alt+Tab` go to the other PC. Move the mouse to the top
  edge to show the bar, or press `Ctrl+Alt+F` again to leave full screen.
- Use the **Keys** button in the viewer bar to send common combos directly:
  Windows/Super, `Alt+Tab`, `Alt+F4`, `Ctrl+Alt+T`, `Ctrl+Shift+Esc`, Print
  Screen, and `Esc`.

## Windows: cannot control admin apps, UAC, lock, or sign-in screens

- DeskBridge sends Windows input with `SendInput`. Windows ignores `SendInput`
  for programs running as administrator unless DeskBridge is also running as
  administrator.
- UAC prompts, the lock screen, and the sign-in screen run on Windows' secure
  desktop and cannot be controlled by normal user-session apps.

## No tray icon on plain GNOME

- DeskBridge creates a system tray icon (`lib/background.js`) and hides the Home
  window when you close it. Plain GNOME does not display tray icons without an
  extension.
- To stop DeskBridge completely, click **Quit** in the top bar of the Home
  window, or right-click its dock/app entry and choose **Quit DeskBridge**
  (which runs `deskbridge --quit`). Opening DeskBridge again shows the hidden
  window.

## The picture is slow or laggy

- In the viewer bar, lower the picture size from **Full size** to **1080p** or
  **720p, fastest**.
- Use an Ethernet cable or 5 GHz Wi-Fi on both PCs. 2.4 GHz Wi-Fi drops frames
  and adds delay under load.
- On the viewer bar, check the stats next to the PC's name (resolution and round-trip
  time in ms).

## I hear an echo

- On Linux, system-audio capture includes what guests play on the host PC.
  DeskBridge turns echo cancellation on automatically while a guest is sending
  **My mic** or **My sound**, and leaves it off otherwise.
- If you still hear a loop or echo (for example, speakers feeding back into a
  microphone), mute **Sound** or turn off **My mic** / **My sound** on the PC
  that does not need them, or use headphones.
