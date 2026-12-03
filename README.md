# Persepolis Umbrel

An Umbrel app that reads the Bitcoin miners on a local [Public Pool](https://github.com/benjamin-wilson/public-pool) and pushes them to the [Persepolis canister](https://github.com/persepolis-technologies/persepolis_app). It does not keep a copy of the hashrate. The canister does.

The manifest lists `public-pool` under `dependencies`, the same way Public Pool lists `bitcoin`. In the App Store, Install opens a dialog that names the required app. Public Pool's own dialog names Bitcoin Node. Both have to be installed before Persepolis will run.

The package follows the Umbrel app layout from [getumbrel/umbrel-apps](https://github.com/getumbrel/umbrel-apps): `umbrel-app.yml` plus `docker-compose.yml`, with the app itself in this folder. There is no separate upstream image yet, so the container is built on the Umbrel instead of pulled from a registry. This is not published to the Umbrel App Store.

The project folder is `persepolis_umbrel`. umbrelOS app ids are lowercase letters, numbers, and dashes, and the folder it installs from has to use that id, so the copy on the device is named `persepolis-umbrel`.

## What it pushes

About once a minute it reads Public Pool and calls `submitReports` with one report per active worker.

| Canister field | Public Pool source |
|---|---|
| `btcAddress` | The address the miner is using on Public Pool. Bech32 is stored lowercase. |
| `name` | `workers[].name`, the stratum worker name. |
| `hashrateHs` | `workers[].hashRate`, hashes per second, floored. |
| `bestDifficulty` | `workers[].bestDifficulty`, floored. The canister keeps the highest value it has seen. |
| `sessionId` | `workers[].sessionId`, when it uses the canister's character set. |
| `sessionStartedAt` | `workers[].startTime`, converted to nanoseconds. Omitted when it is outside the canister's window. |
| `userAgent` | Included only when that worker's own record has one. |

Public Pool's client API is per address, and it has no list of every miner. The app reads the addresses from the local Public Pool database, then loads each miner with `GET /api/client/<address>`. The pool-wide count comes from `GET /api/pool`. On this Umbrel those are served at `http://umbrel.local:2019/api`. From another app container the same API is `http://public-pool_proxy_1/api`, which is the default. The database is mounted from the Public Pool app, so nothing has to be typed in.

Several sessions with the same worker name are one miner. Their hashrates are added. The best difficulty is the max. The session id is the one seen most recently.

A worker is active when Public Pool's `lastSeen` is within the last three minutes, the same window the canister uses for `active`. Anything else is shown and not pushed.

These rounds do not call the canister:

- Public Pool cannot be reached, including a dropped network.
- The miner list cannot be read.
- The pool answers, and it has no connected miners.
- The workers are all quiet, or their names and figures cannot be submitted.
- The canister is paused.

An empty push is not sent. The canister rejects it. One worker that cannot be submitted is left out of the batch, so it does not reject the others. A rejected push does not change the miners that were already stored. The page says Connected, Not connected, or Not sending. The Umbrel logs keep the longer reason.

The canister allows 100 miners per call. A larger list is sent in batches of 100. A home pool stays in one call.

## Identity

The canister rejects an anonymous caller, and the caller principal owns the miner. The first successful push for an address and worker name claims it. A later push from a different principal gets `notOwner`, and nothing in that batch is saved.

On first start the app creates an Ed25519 identity. On Umbrel the key is derived from the app seed Umbrel passes in, so uninstalling and installing again on the same Umbrel produces the same principal. The key is then stored at `data/identity.json`. If that file is already there, it is the one that signs. A file that cannot be read is left in place rather than replaced with a new principal.

The page has nothing to fill in. A green Connected means miners are being sent every minute, and each miner is listed with its hashrate. Not connected means Public Pool did not answer. Not sending means the push did not go through, and it tries again. Quiet miners stay on the list. The signing key is stored in `data/identity.json`. That file is the only thing the app writes. Hashrate samples are not stored here.

The live canister is `ruzk3-viaaa-aaaae-qku6a-cai`, on `https://icp-api.io`.

## Run it on this computer

Node.js 20 or newer. This checks the page against the Public Pool on the Umbrel. It creates a principal in `data/` that is not the Umbrel app's principal. Do not push real miners from here if the Umbrel install should be the owner.

```bash
cd persepolis_umbrel
npm ci
POOL_API_URL=http://umbrel.local:2019 PORT=8642 npm start
```

Open http://127.0.0.1:8642. The page should say whether it is connected. A local run cannot see miner names unless `POOL_DB` points at a copy of Public Pool's `public-pool.sqlite`. The Umbrel install mounts that file itself.

`npm test` covers address checks, reading miner addresses from a Public Pool database, the worker-to-report mapping, a down pool, a quiet miner, a paused canister, and the identity file.

## Install it on the Umbrel

Do these steps in Terminal on the Mac. SSH and rsync ask for the umbrelOS account password in that terminal. The Umbrel is http://umbrel.local/, the SSH account is `umbrel`, and the app id is `persepolis-umbrel`.

On this Umbrel the app store directory is:

```text
/home/umbrel/umbrel/app-stores/getumbrel-umbrel-apps-github-53f74447
```

1. Copy the app. The folder name on the Umbrel has to be the app id.

```bash
rsync -av --delete \
  --exclude node_modules \
  --exclude data \
  --exclude .git \
  --exclude '.tmp-*' \
  "/path/to/persepolis_umbrel/" \
  umbrel@umbrel.local:/home/umbrel/umbrel/app-stores/getumbrel-umbrel-apps-github-53f74447/persepolis-umbrel/
```

A copy of these files is already in that folder. Run the command again if you have changed the app since then.

2. Build the image on the Umbrel. The `umbrel` account cannot use Docker directly, so this uses `sudo` and asks for the same password. The first build downloads the Node image, so the Umbrel needs a path to the internet.

```bash
ssh umbrel@umbrel.local
cd ~/umbrel/app-stores/getumbrel-umbrel-apps-github-53f74447/persepolis-umbrel
sudo docker build -t persepolis-umbrel:0.1.0 .
```

3. Install it from the App Store on the Umbrel home screen. Open the App Store, find Persepolis, and install it. The install dialog lists Public Pool. Install that if it is not already installed. Public Pool's dialog lists Bitcoin Node. Leave the build from step 2 in place. Umbrel uses that local image and does not pull one from the internet.

To install from the same SSH session instead of the App Store:

```bash
umbreld client apps.install.mutate --appId persepolis-umbrel
```

That command does not install Public Pool for you. Public Pool is already on this Umbrel. On a machine where it is missing, install `public-pool` before `persepolis-umbrel`.

4. Open Persepolis from the Umbrel home screen, or at http://umbrel.local:8642. Umbrel's own login sits in front of the page. Nothing is entered. It sends every minute. The page shows Connected and the miners.

From this app the pool is reached at `http://public-pool_proxy_1/api`, and the miner list is read from Public Pool's database. If the page says Not connected, check that Public Pool is running.

Restart the app from the home screen after a code change, once the image has been rebuilt with the same `docker build` command. Restart keeps `identity.json`. Uninstall deletes it. On this same Umbrel the next install derives the same principal again.

The home screen can show a Persepolis widget: miners about to be pushed, their hashrate, whether Public Pool answered, and the last push.

## Layout

```text
persepolis_umbrel/
  umbrel-app.yml       Umbrel listing, port 8642
  docker-compose.yml   app_proxy plus the web container
  Dockerfile
  src/                 pool reader, identity, canister client, scheduler
  public/              status page
  data/                empty in git; the signing key is created at runtime
```

The container listens on port 8080. umbrelOS publishes the app on port 8642 and proxies to it. Nothing has to be edited after install.
