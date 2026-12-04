# Persepolis

Sends the miners on your Umbrel's Public Pool to Persepolis, so you can see them at [persepolis.space](https://persepolis.space).

This repository is a community app store. It is not in the official Umbrel App Store. The app needs Public Pool, and Public Pool needs Bitcoin Node.

## Install

1. Open the App Store, then the menu, then Community App Stores.
2. Add `https://github.com/persepolis-technologies/persepolis-app-store`.
3. Install Persepolis.

The first install builds the container on the Umbrel. Open the app from the home screen when it appears. It sends about once a minute. A higher `version` in `persepolis-umbrel/umbrel-app.yml` is offered as an update.

## Develop

```bash
cd persepolis-umbrel
npm ci
npm test
```
