import { HTTPException } from "hono/http-exception";

type Status = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429;

/** An error whose message is written for the person using the API. */
export class ApiError extends HTTPException {
  constructor(status: Status, readonly code: string, message: string) {
    super(status, { message });
  }
}

export const notFound = (what: string) => new ApiError(404, "not_found", `${what} was not found.`);
