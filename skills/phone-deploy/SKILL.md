---
name: phone-deploy
description: Get the user's Android phones (Pixel 9a, 7a, 6a) onto adb over wifi to install an app (APK) on them, falling back to the laptop's usb cable to switch a phone to wifi adb. Use whenever a project deploys or installs to a phone or "all 3 phones", or a phone can't be reached over adb, on any host (wsl, win or srv).
---

# Deploying to the phones

The phones are known by serial, never by address (DHCP moves them between deploys): Pixel 9a
`56221JEBF01987`, Pixel 6a `28231JEGR06978`, Pixel 7a `3A121JEHN02086`. Deploy to all three unless
the user names fewer, or the project's own notes say how its phones are picked (then they win).

Building the APK and the install command belong to the project (its CLAUDE.md and `.claude/` notes:
`build-apk`, `./deploy <addr>`, `./apk <addr>` ...). This skill gets each phone onto adb over wifi and
says where it is. The helper is `phones`, next to this file. Run it with bash on any host:
`bash ~/.claude/skills/phone-deploy/phones scan|usb`. On win (Git Bash) it runs itself in the
laptop's wsl.

1. **Wifi first, for every phone wanted:** `phones scan` (or `phones scan <serial>...`). It scans
   192.168.1.1-254 for adb on port 5555, connects, and keeps the phones that are wanted: for each it
   prints `<serial> <model> <ip>:5555` and leaves it connected on this host's adb. From the laptop, a
   phone it can't reach is reached through hahnca.com instead, and its address is then
   `127.0.0.N:5555`: always use the address `scan` printed, never one worked out from the phone's ip.
   It exits 1 and names each wanted phone it didn't find. Install to each found phone by its address with the
   project's own command, or `adb -s <ip>:5555 install -r <apk>` with `ping -i 2 <ip>` running
   alongside (a dozing phone's wifi drops a long install), then `adb disconnect <ip>:5555`.
2. **Any phone missing:** `phones usb`. Whatever host calls it, it runs on the laptop's wsl: srv gets
   there through Windows' OpenSSH server (`ssh mark@192.168.1.62`, the laptop's reserved address;
   that shell is PowerShell, and `wsl -e ...` reaches wsl). It attaches every phone on the laptop's
   usb to wsl with usbipd (binding it first if it isn't shared), reads its wifi address and runs
   `adb tcpip 5555`. It prints the same `<serial> <model> <ip>:5555` line for each. It only reaches
   phones plugged into the laptop.
3. **Then wifi again for every phone wanted:** `phones scan`, and install to the ones not done yet.
4. **Report each phone** as installed or not, and why not (not on the cable, off the home wifi,
   unauthorized). Don't go round again; ask the user to plug in or wake the missing ones.
5. **When the user then says a missing phone is plugged in**, do only that phone: `phones usb`,
   `phones scan <its serial>`, and install to it alone. The phones already done are left alone.

## Gotchas

- The laptop on `hahn-fi` (2.4 GHz) could not reach the 9a on `hahn-fi-5g` (2026-12-29): the router
  dropped everything between those two, and only those two. Reconnecting either one's wifi didn't
  help; the laptop on `hahn-fi-5g` did. That is what the way through hahnca.com is for: `scan`
  opens an ssh tunnel per phone, which closes by itself after `adb disconnect 127.0.0.N:5555`.
- Never send an APK over the usb cable: the usbipd link into wsl stalls on anything over a few
  hundred KB. The cable is only for `adb tcpip`; the install goes over wifi.
- Never `adb usb`: it takes the phone off tcp. tcp mode lasts until the phone reboots or something
  runs `adb usb` (tv's `apps/android/build-apk` does, after each install).
- srv's adb must carry the laptop's key, `ADB_VENDOR_KEYS=/root/.android/wsl-adbkey`, which the
  phones trust. `phones scan` restarts an adb server there that lacks it if it has no devices on
  it; with devices on it, it says so and the phones answer unauthorized.
- win: Windows' `adb.exe` on localhost:5037 is wsl's adb server, through wslrelay. When wsl's server
  is down, `adb.exe` starts Windows' own, which has a key the phones don't trust and can't see a
  phone attached to wsl. So use adb through wsl there too:
  `MSYS_NO_PATHCONV=1 wsl.exe -e adb -s <ip>:5555 install -r /mnt/c/<path to apk>`.
- A phone's wifi dozes: one that just answered the scan can give `No route to host` to
  `adb connect`. `phones scan` pings it and retries; do the same for a hand-run connect.
- Anything else on port 5555 is skipped (192.168.1.47 answers `unauthorized` every time).
- A phone `unauthorized` on usb: unlock it and allow usb debugging. No wifi address: it is off the
  home wifi.
- The laptop keeps `usbipd attach --wsl --busid 2-6 --auto-attach` running (since 2026-11-24), so a
  phone on that port re-attaches by itself. An attach error `Device not found` right after a detach
  is that race and does no harm.
- A failed install on a signature mismatch: uninstalling wipes the app's data. Follow the project's
  rule; if it has none, ask.
