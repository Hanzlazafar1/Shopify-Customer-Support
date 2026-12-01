/** Errors jinka message user ko seedha dikhaya ja sakta hai. */
export class EmailConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailConnectError";
  }
}
