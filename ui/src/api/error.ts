interface RawErrorPayload {
  readonly error?: unknown;
}

export class APIError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'APIError';
    this.status = status;
  }
}

export async function parseAPIError(response: Response): Promise<APIError> {
  let message = `HTTP ${response.status}`;

  try {
    const payload = (await response.clone().json()) as RawErrorPayload;
    if (typeof payload.error === 'string' && payload.error.trim().length > 0) {
      message = payload.error.trim();
    }
  } catch {
    const text = await response.text().catch(() => '');
    if (text.trim().length > 0) {
      message = text.trim().slice(0, 200);
    }
  }

  return new APIError(response.status, message);
}
