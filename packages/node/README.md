# Seatify for Node.js

`@seatify/node` keeps the [Seatify](https://seatify.dev) license of a Node.js program valid. It also starts trials and checks for updates. Every answer from Seatify is verified against the signing keys that the application embeds.

Use [`@seatify/electron`](https://github.com/getseatify/seatify-js/tree/main/packages/electron) for an Electron app.

## Requirements

- Node.js 22 or later
- macOS, Windows or Linux. On another platform, the application sets its own [device](#the-device).

The package has no dependencies. It has ES modules, CommonJS and TypeScript types.

## Installation

```bash
npm install @seatify/node
```

## Examples

The folder [`examples`](https://github.com/getseatify/seatify-js/tree/main/examples) has small programs that you can run: a command-line tool with a license, a service, an update check and a license check without the license manager.

## Usage

Copy the product ID and the publishable key of your product from the Seatify dashboard. Also copy the key ID and the public key of your signing key. Embed these values in your application.

### The license manager

Most applications use only `LicenseManager`. It stores the license, validates it and works without a network:

```js
import { LicenseManager } from "@seatify/node";

const manager = new LicenseManager({
  productId: "<product id>",
  publishableKey: "<publishable key>",
  signingKeyId: "<key id>",
  signingKeys: { "<key id>": "<public key in Base64>" },
  licenseFileAlgorithm: "encrypted",
  appVersion: "1.0.0",
});

await manager.start();

const { state } = manager;
if (state.grantsAccess) {
  unlockFeatures(state.license.entitlements);
}

await manager.stop();
```

`licenseFileAlgorithm` must be the algorithm of your policy. Use `"plain"` when the policy does not encrypt license files. Leave it out when the policy does not allow offline validation.

With a valid license file, `start` does not wait for the network, and the manager validates the license in the background. `start` does not fail, because the state has the result.

Call `stop` before the program ends. It gives the validation in the background up to two seconds to finish. It also frees the device slot or the process slot of this run.

Node.js does not wait for a promise when a signal ends the program. Catch the signals, so that `stop` also runs after Ctrl+C or when a service is stopped:

```js
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await manager.stop();
    process.exit();
  });
}
```

Activate the license key that the user enters:

```js
import { LicenseRefusedError } from "@seatify/node";

try {
  await manager.activate({ licenseKey });
} catch (error) {
  if (error instanceof LicenseRefusedError) {
    showMessage(`The license was refused: ${error.reason}`);
  } else {
    throw error;
  }
}
```

| Method | Purpose |
| --- | --- |
| `activate` | Claims the license and stores it. |
| `startTrial` | Starts the trial of the product and stores it. |
| `refresh` | Validates the stored license. |
| `release` | Frees the device slot and removes the stored license. |
| `forget` | Removes the stored license without a request. |
| `importLicense` | Takes over a license that your application stored before it used the manager. |

Decide on `grantsAccess`. Use the type of the state to choose the message for the user:

```js
switch (manager.state.type) {
  case "licensed":
  case "trial":
    showApplication();
    break;
  case "trialEnded":
    showMessage("The trial has ended.");
    break;
  case "refused":
    showMessage(`The license cannot be used: ${manager.state.reason}`);
    break;
  case "unverified":
    showMessage("Connect to the internet to check the license.");
    break;
  case "storageUnavailable":
    showMessage("The stored license cannot be read.");
    break;
  default:
    askForLicenseKey();
}
```

`subscribe` calls a function with the current state and with each new state. Use it in a program that runs for a long time, because the state can change at any time. The returned function ends the subscription.

### Work in the background

From `start` until `stop`, the manager does this work without a call:

| Work | Time |
| --- | --- |
| It validates the license. | After each start and then every seven days, at the expiry date of the license, and at the end of its grace period |
| It renews the license file. | When a quarter of the lifetime of the file is left |
| It sends the heartbeats of the policy. | Shortly before each interval ends |
| It tries a failed validation again. | After one hour |
| It tries a failed heartbeat again. | After a quarter of the interval |

Set `refreshIntervalMs` and `retryIntervalMs` to change the seven days and the hour. Seatify can also ask the manager to wait longer. The timers of the manager do not keep a program running.

When `startTrial` cannot reach Seatify, the call fails, and the manager tries the start again after `retryIntervalMs`. `trialStartPending` is then `true`.

`lastError` has the error of the latest validation. While the license file is valid, a failed validation does not change the state.

Call `notifyNetworkAvailable` when your program detects that the network came back. The manager then immediately runs the work that failed on the network.

### The stored license

The manager stores the license in a file that only the user can read. The file is in the folder `seatify` in one of these places:

| Platform | Place |
| --- | --- |
| macOS | `~/Library/Application Support` |
| Windows | `%LocalAppData%` |
| Linux | `$XDG_CONFIG_HOME`, or `~/.config` |

A system service often has no user folder. Set `storeDir` for it, such as `/var/lib/myapp`. To keep the license in another place, such as a keychain, set your own `store`. It has the functions `load`, `save` and `delete`.

Several copies of your application can share the stored license. A copy never brings back a license that another copy released or replaced.

### Requests

`LicenseClient` sends one request for each endpoint of the License API and stores no data. Use it when the license manager does not fit your application:

```js
import { LicenseClient } from "@seatify/node";

const client = new LicenseClient({
  publishableKey: "<publishable key>",
  signingKeyId: "<key id>",
  signingKeys: { "<key id>": "<public key in Base64>" },
});

const check = await client.claim({ licenseKey });
if (!check.valid) {
  showMessage(`The license was refused: ${check.reason}`);
}
```

A refused license is a result and not an error. Decide on `valid`, and use `reason` to choose the message for the user.

| Method | Purpose |
| --- | --- |
| `ping` | Checks the publishable key and the connection. |
| `claim` | Claims the license for the device and the user. |
| `validate` | Checks the license. Call it on each start. |
| `heartbeat` | Starts the heartbeat lease of the device again. |
| `release` | Frees the device slot. |
| `checkOut` | Returns a signed license file for a check without a network. |
| `startTrial` | Starts the trial of the product, or returns the trial of the device. |
| `spawnProcess`, `processHeartbeat`, `exitProcess` | Count the copies of the application that run on the device. |

Each method takes a `signal` as its last argument, such as `client.ping({ signal: AbortSignal.timeout(3000) })`.

### Users

If the policy binds users, pass the user in the activation or in the claim:

```js
await manager.activate({
  licenseKey,
  user: { externalRef: "user-42", email: "ada@example.com" },
});
```

### The device

The SDK identifies the device by a hash of its hardware ID. The hardware ID never leaves the device. All Seatify SDKs send the same fingerprint on one device.

The hardware ID exists on macOS, Windows and Linux. A container often has no hardware ID, and the methods then fail with the code `fingerprintUnavailable`. Set your own fingerprint in the options in this case:

```js
const options = { device: { fingerprint: "<your own value>" } };
```

The SDK does not send the name of the device, because the name often contains the name of a person. To send it, set `includeHostname` to `true`.

### Device details

The dashboard shows where your application runs. Set these options of `LicenseManager` or `LicenseClient` to choose the details:

| Option | Effect |
| --- | --- |
| `appVersion`, `appBuild` | Sends the version and the build of your application. |
| `omitPlatform` | Does not send the platform, the version of the operating system and the architecture. |
| `includeModel` | Sends the model of the device. |
| `includeLocale` | Sends the preferred language of the user. |

### Work without a network

The license manager does this work for you. With `LicenseClient`, check out a license file after each successful validation. Store the file next to the license key:

```js
const checkOut = await client.checkOut({ licenseKey });
if (checkOut.valid) {
  store(checkOut.licenseFile, checkOut.signedAt);
}
```

When Seatify cannot be reached, open the stored file and check it:

```js
import { checkLicenseFile, openLicenseFile } from "@seatify/node";

const contents = await openLicenseFile({
  licenseFile: storedLicenseFile,
  licenseKey,
  signingKeys: { "<key id>": "<public key in Base64>" },
  algorithm: "encrypted",
});

const check = checkLicenseFile(contents, { latestSeenAt: storedLatestSeenAt });
if (check.valid) {
  unlockFeatures(contents.entitlements);
}
```

`algorithm` must be the algorithm of your policy.

Store `check.latestSeenAt` after each check, and pass it to the next check. The file is then refused when the clock of the device is set back. If you set `device` in the client, set the same value in `openLicenseFile`.

`checkLicenseFile` throws a `LicenseFileExpiredError` when the lifetime of the file has ended. Ask the user to connect to the internet, and check out a new file.

### Updates

`DistributionClient` checks for an update of your application. It uses the same signing keys:

```js
import { DistributionClient } from "@seatify/node";

const distribution = new DistributionClient({
  productId: "<product id>",
  signingKeyId: "<key id>",
  signingKeys: { "<key id>": "<public key in Base64>" },
});

const { update } = await distribution.checkForUpdate({ version: "1.0.0", licenseKey });
if (update) {
  console.log(`Version ${update.version} is available.`);
}
```

`version` must be a semantic version without the prefix `v`, such as `1.4.0`. The SDK sends the platform and the architecture of the running build. Leave out `licenseKey` when the distribution setting of your product is `open`.

These fields change the check:

| Field | Effect |
| --- | --- |
| `channel` | Uses another channel than the channel of `version`, such as `"beta"`. |
| `constraint` | Offers only versions on one line, such as `"2"` or `"2.1"`. |
| `platform`, `arch` | Choose the file for another platform or architecture. |
| `anyPlatform` | Matches files of every platform. Use it for a file that has no platform. |
| `filetype` | Chooses the file type when a release has several files for one platform. |
| `device` | Shows the device in the activity of the license. Pass the device that your application claims the license with. |

If your application downloads the update itself, take the file from `update.artifact`. It is `null` when no single file matches the check. Send the license key with the download. The license manager gives you the headers:

```js
const response = await fetch(update.artifact.url, { headers: await manager.updateHeaders() });
```

Verify the downloaded file before you install it:

```js
await distribution.verify(update.artifact, path);
```

`verify` fails with the code `invalidArtifact` when the file is not the file of the release. Delete the file in this case. The SDK does not install the update.

### Errors

Every error of the SDK is a `SeatifyError`. Its `code` names the cause. For example, `invalidSignature` means that the answer has no valid signature. Handle such an answer as if the API could not be reached.

Some errors have more data, and each of them has its own class:

```js
import { RateLimitedError } from "@seatify/node";

if (error instanceof RateLimitedError) {
  await sleep(error.retryAfterMs);
}
```

The message of an error is for developers. Show the users of your application your own message for each code. The types of the package describe every code.

## Documentation

The [Seatify documentation](https://seatify.dev/docs/) has the guides and the API reference.

## License

The package is available under the [MIT license](https://github.com/getseatify/seatify-js/blob/main/LICENSE).
