/**
 * Error types that carry an HTTP status and a stable machine-readable code.
 */
export class AddonError extends Error {
  constructor(status, code, message, options) {
    super(message, options);
    this.name = 'AddonError';
    this.status = status;
    this.code = code;
    this.expose = status < 500;
  }
}

export class RelayError extends Error {
  constructor(status, code, message, options) {
    super(message, options);
    this.name = 'RelayError';
    this.status = status;
    this.code = code;
  }
}
