export type GdutErrorCode =
  | "BAD_CREDENTIALS"
  | "CAPTCHA_REQUIRED"
  | "SESSION_EXPIRED"
  | "ACCESS_DENIED"
  | "SERVER_ERROR"
  | "NETWORK"
  | "HTTP"
  | "PARSE"
  | "NOT_CONFIGURED"
  | "UNSUPPORTED_USER_TYPE"
  | "TOO_MANY_REDIRECTS"
  | "EMPTY_SCHEDULE";

export class GdutError extends Error {
  public readonly code: GdutErrorCode;
  public readonly detail?: string;
  public readonly statusCode?: number;

  constructor(
    code: GdutErrorCode,
    message: string,
    options?: { detail?: string; statusCode?: number; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = "GdutError";
    this.code = code;
    this.detail = options?.detail;
    this.statusCode = options?.statusCode;
  }

  public get shouldRetryLogin(): boolean {
    return this.code === "SESSION_EXPIRED";
  }

  public toPublicJson(): { code: GdutErrorCode; message: string; statusCode?: number } {
    return {
      code: this.code,
      message: this.message,
      ...(this.statusCode !== undefined ? { statusCode: this.statusCode } : {}),
    };
  }
}
