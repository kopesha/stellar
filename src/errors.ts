export interface ResultCodes {
  transaction?: string;
  operations?: string[];
}

// the tx was rejected for good, retrying the same envelope will not help
export class StellarTxError extends Error {
  constructor(
    message: string,
    public readonly resultCodes: ResultCodes,
    public readonly hash: string,
  ) {
    super(message);
    this.name = "StellarTxError";
  }
}

// ran out of attempts without learning whether the tx landed
export class StellarSubmitUncertainError extends Error {
  constructor(
    public readonly hash: string,
    public readonly attempts: number,
    cause: unknown,
  ) {
    super(`could not confirm tx ${hash} after ${attempts} attempts`);
    this.name = "StellarSubmitUncertainError";
    this.cause = cause;
  }
}
