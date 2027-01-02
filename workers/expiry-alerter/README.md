# Expiry removed alerter (WorkSpaces VM)

Reads Grocery Central **Expiration** (`getInventorySnapshot`) with the Firefox Amazon login and, from 06:00 to 10:00 IST, flashes any in-stock row whose Expiration or Shrink date is today or earlier. This replaces the Report Bot question `Expiry removed? Share dashboard screenshot`.

N/A dates (`0001-01-01`) and FOH bins are skipped. A failed store fetch never sends "all clear".

## First-time setup on the VM

```
cd D:\expiry-alerter
npm install
copy .env.example .env     # paste WHATSAPP_WORKER_TOKEN from the PPI .env
```

In Firefox, open once and finish Midway login:

`https://grocerycentral.amazon.dev/ihm-inv-expiration-audit-dashboard/inventory-expiration-audit-main-page`

Then:

```
node expiry-alerter.mjs --preview --store TFB7
node expiry-alerter.mjs --job flash --store TFB7 --group 120363429732355530@g.us
powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1
```

Keep `TESTING_GROUP_JID` set until the Dark Store Testing card looks right. After that, clear it, fill `AMAZON_STATION_GROUP_JIDS` for stations that already have a war room, set `EXPIRY_MODE=live`, and delete `state\sent-alerts.json`.

TNH1 and TCB7 are checked, but live WhatsApp stays off until their group JIDs are added. `--preview`, `--har` and `--group` never write the once-only slot state.

Stores: TCC3, TCD4, TTA5, TTB3, TTG9, TZC4, TFB7, **TNH1** (`DU-AA-1500`), **TCB7** (`DU-AA-31`).
