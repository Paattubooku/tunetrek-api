export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly title?: string,
    /** Server-side detail for the logs only; never sent to the client. */
    readonly internal?: string,
  ) {
    super(message);
  }
}

/** A failed database call: the user gets a plain message, the logs get the database's own text. */
export const dbError = (error: { message: string; code?: string }, what: string) =>
  new HttpError(
    502,
    `Couldn't load or save your ${what}. Try again.`,
    "Bad Gateway",
    `${what}: ${error.code ?? ""} ${error.message}`.trim(),
  );
export const notFound = (what: string) => new HttpError(404, `${what} not found`, "Not Found");
