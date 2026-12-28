# Seatify for JavaScript

The Seatify JavaScript SDK keeps the [Seatify](https://seatify.dev) license of a Node.js program or an Electron app valid. It also starts trials and checks for updates. Every answer from Seatify is verified against the signing keys that the application embeds.

| Package | Purpose |
| --- | --- |
| [`@seatify/node`](packages/node) | The SDK for every Node.js program |
| [`@seatify/electron`](packages/electron) | The SDK for the main process of an Electron app. It has everything of `@seatify/node`. |

## Requirements

- Node.js 22 or later
- Electron 43 or later for `@seatify/electron`
- macOS, Windows or Linux. On another platform, the application sets its own [device](packages/node/README.md#the-device).

The packages have no other dependencies. Each package has ES modules, CommonJS and TypeScript types.

## Installation

For a Node.js program:

```bash
npm install @seatify/node
```

For an Electron app:

```bash
npm install @seatify/electron
```

## Usage

- The [README of `@seatify/node`](packages/node/README.md) explains the license manager, trials, license files, updates and errors.
- The [README of `@seatify/electron`](packages/electron/README.md) explains the windows, the stored license and `electron-updater`.
- The folder [`examples`](examples) has small programs that you can run.
- The [Seatify documentation](https://seatify.dev/docs/) has the guides and the API reference.

## Development

The repository needs [pnpm](https://pnpm.io). These commands run all checks:

```bash
pnpm install
pnpm check
pnpm test
pnpm build
pnpm check:examples
pnpm test:package
pnpm test:electron
```

The last three commands use the built packages, so run `pnpm build` first. The folder `testdata/vectors` has the test data that all Seatify SDKs share.

## License

The SDK is available under the [MIT license](LICENSE).
