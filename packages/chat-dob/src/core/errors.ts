export class BridgeUnsupportedError extends Error {
  constructor(feature: string) {
    super(`bridge driver does not support ${feature}`);
    this.name = "BridgeUnsupportedError";
  }
}
