import qrcodeFactory from "qrcode-generator";

/** Render a `tg://login?token=...` URL as a scalable SVG QR code. */
export const createTgQrSvg = (url: string): string => {
  const qr = qrcodeFactory(0, "M");
  qr.addData(url);
  qr.make();
  return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
};
