import type { SeatifyWindow } from "@seatify/electron/preload";

declare global {
  interface Window {
    seatify: SeatifyWindow;
  }
}
