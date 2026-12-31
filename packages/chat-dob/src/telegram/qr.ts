import { renderQrSvg } from "../core/qr.ts";

/** Render a `tg://login?token=...` URL as a scalable SVG QR code. */
export const createTgQrSvg = (url: string) => {
  return renderQrSvg(url);
};
