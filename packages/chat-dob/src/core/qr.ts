import qrGenerator from "qrcode-generator";

/** Render any string (pairing payload, `tg://` URL) as a scalable SVG QR. */
export const renderQrSvg = (value: string) => {
  const code = qrGenerator(0, "M");
  code.addData(value);
  code.make();
  return code.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
};
