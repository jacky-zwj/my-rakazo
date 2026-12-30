# Mobile emulator smoke test

This opt-in [Maestro](https://maestro.mobile.dev/) flow exercises sign-in, bot creation,
thread messaging, and computer takeover/release on a real Android emulator or iOS simulator. It
expects a running Rakazo stack and deliberately stays out of ordinary pull-request CI.

## Prerequisites

1. Install the Maestro CLI and start an Android emulator or iOS simulator.
2. Start Rakazo's database, API, worker, and sandbox supervisor. The computer portion requires a
   working sandbox provider (the normal local Docker provider is sufficient).
3. Create a disposable test account through the mobile or web sign-up screen. Never use a
   production account or put credentials in this repository.
4. Build/install the native app with an API URL that the emulator can reach. For the standard local
   ports, use `http://10.0.2.2:3100` on the Android emulator and `http://127.0.0.1:3100` on the iOS
   simulator. For example:

   ```sh
   EXPO_PUBLIC_API_URL=http://10.0.2.2:3100 pnpm --filter @rakazo/mobile android
   ```

## Run

Pass all fixture values at invocation time so credentials never land in source control:

```sh
pnpm --filter @rakazo/mobile test:e2e -- \
  -e RAKAZO_E2E_EMAIL=mobile-smoke@example.test \
  -e RAKAZO_E2E_PASSWORD='replace-with-the-disposable-password' \
  -e RAKAZO_E2E_MESSAGE=mobile-smoke-message
```

`clearState` resets the app's local session and endpoint data; it does not delete server-side bots.

## Screenshot catalog

Run **Actions → mobile Android screenshots → Run workflow** to build the app, seed an isolated fake
workspace, capture light and dark Android emulator views, upload diagnostics for seven days, and publish a
persistent gallery beside the Playwright reports.

## Bot phone on the iOS Simulator

On a Mac with the project’s supported Xcode, run the same API and paired Android gateway used
for the Android test. From the workspace, run `pnpm --filter @rakazo/mobile ios` with a booted
iPhone simulator. Choose the test server on sign-in. The unsigned simulator build in
`.github/workflows/mobile-ios-simulator.yml` can also be installed with
`xcrun simctl install booted /path/to/Rakazo.app` and launched with
`xcrun simctl launch booted com.rakazo.app`.

1. Open a bot’s profile, choose **Edit → Advanced → Device → Phone**, save a paired phone, and return.
   Open **Phone** and compare **Bound apps** to the same bot on web.
2. Verify that a touch in the live preview leaves the target unchanged. Take control, tap and
   swipe, then test **Phone back** and **Phone home**. Release it and take control from web.
3. Choose **Use snapshots**, take control and enable touch. Try the same actions and refresh.
   Move the app into the background, take control from web, and return to the app. Verify it
   opens read-only. Repeat with the gateway offline, then reconnect and retry.
4. Unbind from web while the app is viewing the phone. Return to the bot’s profile and verify
   it offers **Computer**. Repeat the phone screen check in dark appearance.

Record the simulator model, OS and result separately from Android device and iPhone hardware results.
