# Setting up a Raspberry Pi for local development

This guide is for teammates who want to connect a real Raspberry Pi to the
Voice2Baby platform while running the backend locally (`localhost:3000`).

You will end up with a Pi that:
- Self-provisions on first boot (you never SSH in or manually configure it)
- Appears as **Online** in the Speakers tab of your local app
- Receives and plays audio when you trigger recordings

You do this setup **once** per person. After that, every Pi you flash is
zero-touch — flash card, plug in, it appears. No per-device steps.

---

## How it works (read this — it explains every step)

### The production flow

In production, here is what happens the moment a Pi first boots:

```
Pi (claim cert)
  └─► AWS IoT Core (fleet provisioning)
        └─► Lambda (pre-provisioning hook)
              └─► POST /api/v1/devices/provision  ← your backend on EC2
                    └─► allocates PI-00042, inserts row in DB
        └─► creates IoT Thing "PI-00042", mints a unique cert for it
  └─► Pi saves its new cert + device code, restarts as PI-00042
  └─► Pi connects to IoT Core as PI-00042
        └─► sends "online" on devices/PI-00042/status
              └─► iotSubscriber.js finds "PI-00042" in DB → marks it online
```

Every Pi in production carries a **claim cert** baked into its image — a
shared credential that only allows the provisioning handshake (nothing else).
On first boot it uses that cert to knock on IoT Core, which fires a Lambda to
allocate a unique identity (`PI-00042`), mints a permanent cert just for that
Pi, and writes the device row to the database.

### Why the production flow breaks for local dev

The Lambda runs in AWS. Your backend runs on `localhost:3000`. AWS Lambda
cannot reach a server on your laptop — `localhost` from Lambda's perspective
is Lambda's own environment, not yours.

### What we changed for dev

Two small differences from production:

**1. The Lambda no longer calls your backend.**
Instead of calling `POST /api/v1/devices/provision`, the dev Lambda derives
the device code directly from the Pi's hardware serial number:

```
serial "10000000a7c8d2f1"  →  PI-D2F11  (last 5 alphanumeric chars, uppercase)
```

This is deterministic — the same Pi always gets the same code — and requires
no HTTP call. The Lambda is completely self-contained.

**2. The server auto-creates the device row on first contact.**
Since the Lambda never calls your backend, there is no DB row yet when the Pi
first connects. The server's `iotSubscriber.js` now detects this and creates
the row automatically when it receives the Pi's first `online` heartbeat.
This behaviour is controlled by `AUTO_REGISTER_DEVICES=true` in your `.env`
and is **never enabled in production** (where the Lambda always pre-creates
the row before the Pi ever connects).

**3. The image reads certs + endpoint from the SD card's boot partition.**
The golden image has production certs baked in. Rather than building a
separate image for each team member's AWS account, `firstboot.sh` checks the
SD card for a `nicu-certs/` folder and overwrites the baked-in certs with
yours. You place your files there in Finder — no terminal, no image build.

Everything else — MQTT, topic structure, heartbeats, play/stop commands,
playback confirmation, online/offline detection — is **identical to production**.
You are testing the real stack.

---

## Prerequisites

- An AWS account (free tier is more than enough)
- AWS CLI v2 installed and configured (`aws configure`)
- A Raspberry Pi (any model with Wi-Fi — Pi 3B+, Pi 4, Pi 5)
- An SD card (8 GB or larger)
- Raspberry Pi Imager installed on your laptop
- The golden image file (ask the team for the latest `voice2baby-speaker.img`)
- The repo cloned locally

---

## Step 1 — One-time AWS setup

This runs automation that creates everything IoT needs in your AWS account:
two IoT policies, the provisioning template, two IAM roles, the Lambda, and
your claim cert.

```bash
# From the repo root
./scripts/aws/setup-fleet-provisioning-dev.sh
```

This takes about 2 minutes. At the end it prints output like:

```
============================================================
 DEV fleet provisioning is ready. Follow the steps below.
------------------------------------------------------------

STEP A — Add to server/.env:

  AWS_IOT_ENDPOINT=xxxxxxxxxxxx-ats.iot.us-east-1.amazonaws.com
  AWS_REGION=us-east-1
  AUTO_REGISTER_DEVICES=true

STEP B — Put these 3 files on the SD card boot partition
         (folder: nicu-certs/ inside "bootfs" in Finder):

  Cert:     scripts/certs/claim/claim.cert.pem
  Key:      scripts/certs/claim/claim.private.key
  Endpoint: create a file called endpoint.txt containing:
            xxxxxxxxxxxx-ats.iot.us-east-1.amazonaws.com
------------------------------------------------------------
```

**Save the IoT endpoint and cert paths from this output — you will need them
in steps 2 and 4.**

> The script is idempotent: re-running it on the same account is safe. All
> resources it creates are named identically to production, but they live in
> your AWS account so there is zero overlap.

---

## Step 2 — Server `.env`

Open `server/.env` and add or update these values:

```env
# AWS credentials — create an IAM user (see below) or use your CLI profile
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1

# IoT endpoint from Step 1 output
AWS_IOT_ENDPOINT=xxxxxxxxxxxx-ats.iot.us-east-1.amazonaws.com

# Tells iotSubscriber to auto-create the device row on first Pi contact.
# NEVER set this to true in production.
AUTO_REGISTER_DEVICES=true

# The dev Lambda never calls this endpoint, but the field must be non-empty
# for the server to start cleanly. Any string works.
DEVICE_PROVISION_SECRET=local-dev-not-used
```

### Creating the IAM user for the server

The server connects to IoT Core via SigV4 (IAM auth, not a certificate). It
needs an IAM user with permission to publish and subscribe.

1. AWS Console → IAM → Users → **Create user**
2. Name: `voice2baby-local-dev`
3. Permissions → **Attach policies directly** → search for and attach:
   `AWSIoTDataAccess`
4. After creating: Security credentials → **Create access key**
   → "Application running outside AWS" → download the key ID and secret
5. Put those values in `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` above.

> Why does the server use IAM while the Pi uses a certificate? Certificates
> are for physical devices — they are hardware-bound identities. IAM is for
> software services — your backend authenticates as itself, not as a device.
> This is the AWS-recommended pattern.

---

## Step 3 — Flash the golden image

1. Open **Raspberry Pi Imager**
2. Choose OS → **Use custom** → select `voice2baby-speaker.img`
3. Choose your SD card
4. Click the **gear icon** (settings) before writing:
   - Set a **hostname** (e.g. `nicu-speaker-dev`) — optional but helps SSH
   - Set a **username and password** — you will need this to SSH in if
     troubleshooting
   - Set your **Wi-Fi SSID and password** — the Pi needs internet on first boot
   - Enable **SSH**
5. Click **Write**

> Do NOT use Raspberry Pi OS Lite from the library. Use the golden image file —
> it already has all the Pi software (provisioning agent, subscriber, Python
> deps, systemd services) baked in. If you flash vanilla Pi OS, the Pi will
> connect to Wi-Fi but nothing else will happen.

---

## Step 4 — Put your AWS config on the SD card

This is the step that makes the Pi connect to YOUR AWS account instead of the
baked-in production account.

After Raspberry Pi Imager finishes writing, **do not eject yet**. The SD card
mounts two partitions. On a Mac, Finder shows them as:

```
bootfs        ← this is the one you want (FAT32, readable on any OS)
rootfs        ← Linux ext4 partition, ignore this
```

Inside `bootfs`:

1. Create a new folder called **`nicu-certs`**
2. Copy **`scripts/certs/claim/claim.cert.pem`** into it
3. Copy **`scripts/certs/claim/claim.private.key`** into it
4. Create a plain text file called **`endpoint.txt`** containing your IoT
   endpoint on a single line, e.g.:
   ```
   xxxxxxxxxxxx-ats.iot.us-east-1.amazonaws.com
   ```

The boot partition should look like this:

```
bootfs/
├── nicu-certs/
│   ├── claim.cert.pem       ← your claim cert (from scripts/certs/claim/)
│   ├── claim.private.key    ← your claim key
│   └── endpoint.txt         ← your IoT endpoint, one line
├── wifi.txt                 ← already there (written by Raspberry Pi Imager)
└── ...                      ← other Pi OS files, leave them alone
```

5. **Eject** the SD card safely

> **Why does this work?** The `firstboot.sh` script that runs on the Pi's first
> boot checks for `nicu-certs/` on the boot partition. If it finds your cert
> and endpoint file, it overwrites the baked-in production credentials before
> the provisioning agent runs. The boot partition is FAT32 — readable and
> writable from any OS — so this needs no special tools, just Finder.
>
> If `nicu-certs/` is absent (every production Pi), `firstboot.sh` uses the
> baked-in certs and endpoint unchanged. Zero impact on production.

---

## Step 5 — Boot the Pi

Insert the SD card, connect power, and wait. The first boot takes 2–4 minutes
(it installs system packages). What happens internally:

```
Boot
  └─► nicu-firstboot.service runs (as root, once only)
        ├─► Applies your Wi-Fi
        ├─► Copies nicu-certs/ → ~/certs/claim/ (your AWS certs)
        ├─► Patches provisioning_config.py with your endpoint
        └─► Reboots

Second boot
  └─► pi-provision.service runs (as user, once only)
        └─► Uses your claim cert → connects to YOUR IoT Core
              └─► Lambda derives device code from Pi serial, e.g. PI-A3F7C
              └─► Pi receives its unique permanent cert + device code
        └─► Saves PI-A3F7C cert + device_config.py → exits

  └─► pi-subscriber.service runs (as user, forever)
        └─► Connects to YOUR IoT Core as PI-A3F7C
        └─► Publishes {"status": "online"} on devices/PI-A3F7C/status
              └─► iotSubscriber.js receives it
                    └─► Device "PI-A3F7C" not in DB yet
                    └─► AUTO_REGISTER_DEVICES=true → inserts the row
                    └─► Updates is_online=true, last_seen_at=now
        └─► Sends heartbeat every 15s to stay marked online
```

---

## Step 6 — Verify

**On the Pi** (SSH in if you want to watch live):
```bash
ssh pi@nicu-speaker-dev.local   # or use the IP

# Watch provisioning (first boot only):
journalctl --user -u pi-provision.service -b

# Watch the subscriber (ongoing):
journalctl --user -u pi-subscriber.service -f
```

You should see:
```
Connected to AWS IoT Core (reason code: 0)
Subscribed to: devices/PI-A3F7C/play
Subscribed to: devices/PI-A3F7C/stop
Published status 'online' to devices/PI-A3F7C/status
```

**On your laptop** (server logs):
```
iotSubscriber: auto-registered new device PI-A3F7C (AUTO_REGISTER_DEVICES=true).
iotSubscriber: device PI-A3F7C is online.
```

**In the UI:**
Navigate to the Speakers tab (admin view). `PI-A3F7C` should appear as Online,
Unassigned. You can now assign it to a baby and test recordings end-to-end.

---

## Adding more Pis

Zero extra work. For each additional Pi:

1. Flash the golden image (Raspberry Pi Imager)
2. Drop the same 3 files in `nicu-certs/` on the boot partition
   (same cert + key + endpoint — these are shared across all your Pis)
3. Plug in → it self-provisions, appears in the Speakers tab

Each Pi has a different hardware serial, so each gets a different device code.
They are all independent devices in your platform.

---

## Troubleshooting

### Pi does not appear in the Speakers tab

**Check the provisioning log on the Pi:**
```bash
# If you can SSH in:
journalctl --user -u pi-provision.service -b

# Or read the boot-partition log (no SSH needed — just open the SD card):
# The file nicu-firstboot.log appears in the bootfs drive after first boot.
```

Common causes:

| Symptom | Likely cause | Fix |
|---|---|---|
| `claim.cert.pem: No such file` | Missed Step 4 | Remount SD card, add `nicu-certs/` |
| `Connect failed: certificate verify failed` | Wrong cert (maybe copied production's) | Re-run Step 1, use certs from `scripts/certs/claim/` |
| `Connect failed: network unreachable` | Wi-Fi not configured | Reflash with correct Wi-Fi in Raspberry Pi Imager |
| `RegisterThing rejected` | Lambda not set up | Re-run `setup-fleet-provisioning-dev.sh` |

**Check the server logs:**

If the Pi connects but doesn't appear in the UI, the server may not have
created the device row. Look for:

```
iotSubscriber: auto-registered new device PI-A3F7C
```

If you see `no device found for device_code PI-A3F7C` instead, your `.env`
is missing `AUTO_REGISTER_DEVICES=true`. Add it and restart the server.

### Server cannot connect to IoT Core

```
iotSubscriber: connection error: ...
```

Check that `AWS_IOT_ENDPOINT`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY`
are set in `server/.env` and that the IAM user has `AWSIoTDataAccess` attached.

### Device shows as Offline right away

The online/offline logic requires a heartbeat within the last 45 seconds. If
`pi-subscriber.service` is restarting repeatedly (crash loop), the heartbeats
stop. Check subscriber logs on the Pi.

---

## Production vs dev — reference table

| | Production | Dev (this guide) |
|---|---|---|
| **Lambda** | Calls `POST /api/v1/devices/provision` on the backend to allocate `PI-00042` | Derives `PI-XXXXX` from hardware serial, no HTTP call |
| **Device row creation** | Lambda → backend → DB (before Pi ever connects) | `iotSubscriber.js` auto-creates on first `online` heartbeat |
| **Claim cert** | Baked into the golden image | Baked into image, **overridden from SD card boot partition** |
| **IoT endpoint** | Baked into the golden image | Baked into image, **overridden from SD card boot partition** |
| **Device code format** | Sequential: `PI-00001`, `PI-00002`, … | Serial-derived: `PI-A3F7C`, `PI-D2F11`, … |
| **`AUTO_REGISTER_DEVICES`** | Never set (false) | `true` in `server/.env` |
| **Re-flash idempotency** | Same serial → same `PI-00042` (backend checks serial column) | Same serial → same `PI-XXXXX` (Lambda re-derives same code) |
| **Image rebuild needed?** | Yes, when prod certs change | No, certs come from boot partition |

The MQTT protocol, topic structure, play/stop commands, heartbeat, playback
confirmation, and online/offline detection are **identical in both environments**.
You are exercising the same code paths as production.
