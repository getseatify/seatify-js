// A window can open before the application creates its license manager. This needs a process without a manager, so the
// program run.mjs starts this file on its own.
import * as seatify from "@seatify/electron";
import { app } from "electron";
import { checkEarlyWindow } from "./manager.mjs";

app.on("window-all-closed", () => {});
app
  .whenReady()
  .then(() => checkEarlyWindow(seatify))
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
