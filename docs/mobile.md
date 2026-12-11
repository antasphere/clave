# Clave on the phone: the two native apps and what they share

Clave on the phone is two native apps on the same server and the same wire contract: a
SwiftUI app under `apps/mobile-ios` and a Kotlin and Jetpack Compose app under
`apps/mobile-android`. Neither holds React Native, Expo, a JavaScript engine or a screen
rendered by a WebView (the decision of 9 November 2026). Each app's README is the reference
for its toolchain, its commands and its identifiers; this page says what they share and
where it lives.

The React Native prototype that came first (`@clave/mobile`, React Native 0.88.1 on Expo
SDK 58) is retired from this tree, with its scripts. It stays readable on the branch
`mobile-react-native-baseline-20261109` (at `00e16111`): the apps' sources name the
prototype files they were ported from by their path on that branch.

## The two apps

|                  | iPhone                                                                   | Android                                                            |
| ---------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Folder           | `apps/mobile-ios`                                                        | `apps/mobile-android`                                              |
| Interface        | SwiftUI, its logic in the Swift package `ClaveCore`                      | Kotlin and Jetpack Compose, its own Gradle build                   |
| Toolchain        | Xcode 26.0.1 and Swift 6.2 (CI: the app on Xcode 26.2); iOS 17 and later | JDK 21, compileSdk 37; Android 8.0 (minSdk 26) and later           |
| Identifier       | bundle `com.clave.ios.dev` (Debug), `com.clave.ios` (Release)            | application id `com.clave.app.android` (`.debug` on a debug build) |
| Sign-in callback | `clave-ios://oauth/callback`                                             | `clave-android://oauth/callback`                                   |
| CI entry         | `bash apps/mobile-ios/ci.sh`                                             | `bash apps/mobile-android/ci.sh`                                   |
| Reference        | `apps/mobile-ios/README.md`                                              | `apps/mobile-android/README.md`                                    |

Neither identifier is the prototype's `com.clave.app.mobile` or the Mac app's
`com.clave.app`, so a test install never replaces another app or reads its data. Both apps
sign in at the Antasphere hub through the system browser, keep their credentials in
the platform's protected store (the Keychain, the Android Keystore), one namespace per owner
(issuer and subject), apart from settings and drafts, and speak https only in a release
build; plain http to the loopback is for debug builds and the fixture.

## The wire

Both apps speak the server's contract (`packages/contract/src`) as the Mac does. The
server's side of it is documented beside this page: pairing and the device session in
[mobile-pairing.md](mobile-pairing.md), machine discovery through the relay in
[mobile-relay.md](mobile-relay.md), the notification contract in [mobile-push.md](mobile-push.md)
(the server's notify domain is not on this branch), the ordered history in
[mobile-timeline.md](mobile-timeline.md), the account in
[antasphere-account.md](antasphere-account.md), the reads beyond the sessions in
[mobile-server-reads.md](mobile-server-reads.md) and the agents' requests in
[server-requests.md](server-requests.md).

## Launch

Both apps start a chat from the saved launch profiles of a paired machine, chat profiles
first. A start carries the agent family, the profile by its id and its full definition, and
the workspace, never an account: the machine's accounts stay its own. The prototype's Launch
screen, which this launch was ported from, is described in this page as it stood on the
branch `mobile-react-native-baseline-20261109`.

## What `packages/mobile-native` holds for the phones

`packages/mobile-native/README.md` is the reference. Neither app reads these files at its
head yet: each runs a fixture stack of its own (`apps/mobile-ios/scripts/fixture-stack.mjs`,
`apps/mobile-android/scripts/fixture-env.mjs`), and the Android one runs the same three boot
checks as the fixture server below. In one screen:

- `fixtures/`: the fixture vectors, the wire shapes and commands the phones use, exported
  from the contract's own Effect schemas and commands, each sample decoded through the
  contract; `vectors.test.ts` exports them again and fails on any drift.
- `assets/`: the four desktop themes' tokens read from `packages/ui/src/tokens.css`, the
  Heroicons paths and Geist Sans (OFL), generated deterministically; `assets.test.mjs` fails
  when a generated file no longer matches its source.
- `scripts/fixture-server.mjs`: a fixture server for the phones, this checkout's own server
  as a daemon with the Echo adapter, a local relay and a local OpenID Connect provider on
  ports the caller names, its processes kept off every real provider and proven so. `--check`
  runs its proof and exits 0 only with its summary line.

```sh
npm ci
npm run vectors:check --workspace @clave/mobile-native   # exit 1 on drift, writes nothing
npm run assets:check --workspace @clave/mobile-native
node packages/mobile-native/scripts/fixture-server.mjs --check \
  --server 47301 --relay 47302 --issuer 47303 --tmpdir /private/tmp/clave-native-c
```

The iOS simulator reaches the Mac's `127.0.0.1` directly; the Android emulator reaches the
three ports through `adb reverse`. Each app's README says how its own fixture check starts
the stack and drives the app against it.

## CI

`.github/workflows/mobile.yml` has four jobs: one that finds which apps hold their entry,
`ci.sh`; the Linux job for the vectors, the assets and the fixture server, its booted cases
included; the iPhone app on macOS, its core package's tests on Xcode 26.0.1 and the app built
and tested on Xcode 26.2, since the runner image has no iOS 26.0 runtime, which Xcode 26.0.1
needs to build the app; the Android app on Linux with JDK 21. While an app's `ci.sh` is absent
its job is skipped, with a notice, so a green app check is never a pass on an absent app.

## What a fixture result proves

Every result obtained with the Echo adapter is a fixture result: the Echo repeats what it is
told, deterministically, and raises no request. A check on a real provider is a separate,
explicitly authorized step, named as such where it is reported. The evidence stays in four
classes, never merged: package and signing; simulator or emulator; hosted relay; physical
device.

## Signing and distribution

Nothing in this tree signs a device build or publishes one. What a beta needs from the team,
and how the beta is used from the Mac, is in [mobile-beta.md](mobile-beta.md).
