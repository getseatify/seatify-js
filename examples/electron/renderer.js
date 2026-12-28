const activation = element("activation");
const trial = element("trial");
const release = element("release");
const message = element("message");

window.seatify.subscribe((state) => {
  element("state").textContent = describe(state);
  activation.hidden = state.grantsAccess;
  trial.hidden = state.type !== "unlicensed";
  release.hidden = !state.grantsAccess;
});

activation.addEventListener("submit", (event) => {
  event.preventDefault();
  const input = /** @type {HTMLInputElement} */ (element("license-key"));
  show(window.seatify.activate({ licenseKey: input.value }));
});
trial.addEventListener("click", () => show(window.seatify.startTrial()));
release.addEventListener("click", () => show(window.seatify.release()));

/** @param {Promise<import("@seatify/electron/preload").WindowResult>} result */
async function show(result) {
  const { error } = await result;
  if (!error) {
    message.textContent = "";
  } else if (error.code === "network") {
    message.textContent = "Seatify cannot be reached. Check the internet connection.";
  } else {
    message.textContent = `The action failed: ${error.reason ?? error.message}`;
  }
}

/** @param {import("@seatify/electron/preload").WindowLicenseState} state */
function describe(state) {
  switch (state.type) {
    case "loading":
      return "The license is loading.";
    case "licensed":
      return "The license is active.";
    case "trial":
      return `The trial ends on ${state.license.expiresAt?.toLocaleString()}.`;
    case "trialEnded":
      return "The trial has ended.";
    case "refused":
      return `The license cannot be used: ${state.reason}`;
    case "unverified":
      return "Connect to the internet to check the license.";
    case "storageUnavailable":
      return "The stored license cannot be read.";
    default:
      return "This device has no license.";
  }
}

/** @param {string} id */
function element(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id));
}
