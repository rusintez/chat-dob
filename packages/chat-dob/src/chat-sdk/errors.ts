/** Thrown when a bridge thread id or payload cannot be parsed. */
export class BridgeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeValidationError";
  }
}
