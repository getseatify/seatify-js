# Examples

The constants at the top of each program hold placeholders. Replace them with the values of your product from the Seatify dashboard.

The programs expect a policy that encrypts license files. For a policy with plain license files, use `"plain"` for `licenseFileAlgorithm`. For a policy without offline validation, leave the option out.

| Example | It shows |
| --- | --- |
| [`node/license-manager.js`](node/license-manager.js) | A command-line tool that activates a license, starts a trial, shows the state and releases the license |
| [`node/service.js`](node/service.js) | A program that runs for a long time, follows each change of the state and stops cleanly |
| [`node/updates.js`](node/updates.js) | An update check, a download and the verification of the downloaded file |
| [`node/license-client.js`](node/license-client.js) | A license check without the license manager, with a license file for the time without a network |
| [`electron`](electron) | An Electron app whose window activates a license, starts a trial and shows the state |

Clone the repository, and build the packages in its root folder. The repository needs [pnpm](https://pnpm.io).

```bash
pnpm install
pnpm build
```

Then run an example from the root folder:

```bash
node examples/node/license-manager.js status
```

This command starts the Electron app:

```bash
pnpm --dir examples/electron start
```
