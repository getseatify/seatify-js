import { setTimeout as sleep } from "node:timers/promises";
import type { LicenseManager } from "@seatify/node";
import { app, type Event, powerMonitor } from "electron";

// The user waits for the application to end, and a network that does not answer must not hold it longer.
const quitTimeoutMs = 2_000;

const managers = new Set<LicenseManager>();
let quitStep: "waiting" | "stopping" | "stopped" = "waiting";

export function followApplication(manager: LicenseManager): void {
  if (managers.size === 0) {
    app.on("will-quit", stopBeforeQuit);
    // Only macOS reports that the user came back to the application. The other systems report each window.
    if (process.platform === "darwin") {
      app.on("did-become-active", notifyActive);
    } else {
      app.on("browser-window-focus", notifyActive);
    }
    void app.whenReady().then(() => powerMonitor.on("resume", notifyActive));
  }
  managers.add(manager);
}

function notifyActive(): void {
  for (const manager of managers) {
    manager.notifyActive();
  }
}

// Electron does not wait for a promise, so the first quit is canceled and sent again after the stop. All windows
// are closed at will-quit, so no window can cancel the second quit.
function stopBeforeQuit(event: Event): void {
  if (quitStep === "stopped") {
    quitStep = "waiting";
    return;
  }
  if (quitStep === "stopping") {
    event.preventDefault();
    return;
  }

  const running = [...managers].filter((manager) => manager.isRunning);
  if (running.length === 0 || !app.isReady()) {
    return;
  }
  event.preventDefault();
  quitStep = "stopping";
  void Promise.race([
    Promise.all(running.map((manager) => manager.stop())),
    sleep(quitTimeoutMs),
  ]).then(() => {
    quitStep = "stopped";
    // Electron ignores a quit during the event of the canceled quit. A stop without a request ends that early.
    setImmediate(() => app.quit());
  });
}
