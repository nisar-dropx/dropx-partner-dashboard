# DropX Dark Store Network & Load Balancer Monitor

Zero-dependency Node.js agent that runs on **1–3 Windows PCs per Dark Store** (no admin rights needed) to monitor **any store router / load balancer** (auto-detects NetJunior NJ1600G for deep WAN/LB/DHCP/port/syslog telemetry, and automatically falls back to **Generic Router Mode** on TP-Link, MikroTik, Ruijie, ISP ONT, etc. for full internet speed, concurrency bufferbloat load test, latency/DNS, and L2 ARP connected-device audit vs active Shift Headcount `HC + 15`).

## Quick Store Setup (Takes 2 Minutes)

1. **Install Node.js 20 LTS** on the store PC if not already installed: https://nodejs.org (or run `winget install OpenJS.NodeJS.LTS`).
2. **Extract** `dark-store-network-monitor.zip` to a permanent folder on the PC, e.g. `C:\DropX\dark-store-network-monitor\`.
3. **Double-click `1-SETUP-STORE.bat`**.
   - Enter the **Store Code** (e.g. `TCC3`, `TCD4`, `TTB3`, `TTA5`, `TZC4`, `TTG9`, `TFB7`, `TNH1`, `TCB7`).
   - Confirm the **PC Name / Agent ID** (press Enter to use the Windows computer name).
   - Confirm the **Load Balancer / Gateway URL** (auto-detected, usually `http://192.168.100.1` or `http://192.168.1.1`).
   - Enter the router username/password if this store uses a NetJunior NJ1600G (or press Enter to skip on other router brands — `ROUTER_TYPE=auto` will run in Generic Router Mode automatically).
4. The wizard will:
   - Write store settings to `.env.local` (keeping shared `.env` intact).
   - Run an immediate live test + speed/load test and upload to **OpsPulse → Operations → Load Balancer**.
   - Install the **always-on Windows Scheduler** (`DropX-DarkStore-Network-Monitor`) + Startup watchdog so it runs hidden every 5 minutes forever — across reboots, sleep/wake, and UPS/battery mode.

## Installing on 2–3 PCs per Store (High Availability)

Repeat steps 1–3 on a second or third PC at the same store using the **same `STORE_CODE`**:
- Each PC automatically registers under its own `AGENT_ID` (computer name) and staggers its poll time so they don't hit the NJ1600G at the same second.
- Speed/load tests coordinate automatically via the DropX portal (only 1 PC runs the 30-min speed test; if that PC goes offline, another PC seamlessly takes over).
- If one PC goes down, OpsPulse flags degraded redundancy (`1/2 PCs online`) while store data continues uninterrupted.
- If **all** PCs at a store stop reporting for >25 minutes, OpsPulse shows a top alert banner and sends a WhatsApp Offline Alert card via the Report Bot.
- The NJ1600G hardware serial number is bound to the store on first check — if a PC is accidentally configured with the wrong `STORE_CODE`, OpsPulse flags `ROUTER_STORE_MISMATCH`.

## Helper Scripts

- `1-SETUP-STORE.bat` — Interactive setup + live verification + always-on scheduler install.
- `2-RUN-NOW-TEST.bat` — Run an immediate check + full speed/load test and display output.
- `3-UNINSTALL.bat` — Remove the scheduled task and Startup watchdog from this PC.
- `network-monitor.log` — Auto-rotated (5 MB cap) background execution log.
