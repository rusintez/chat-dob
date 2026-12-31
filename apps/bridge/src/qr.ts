import qrGenerator from "qrcode-generator";

export const renderQrSvg = (value: string): string => {
  const code = qrGenerator(0, "M");
  code.addData(value);
  code.make();
  return code.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
};
