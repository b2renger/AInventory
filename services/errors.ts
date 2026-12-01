/** A setting is missing or wrong (key, model name). Retrying will not help. */
export class AiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiConfigError';
  }
}

export class AiRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiRateLimitError';
  }
}

/** The service is overloaded. Usually passes on a later try or another model. */
export class AiBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiBusyError';
  }
}

/** The request never got an answer (dropped connection, timeout). */
export class AiNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiNetworkError';
  }
}

/** The model answered, but not with something usable. */
export class AiParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiParseError';
  }
}
