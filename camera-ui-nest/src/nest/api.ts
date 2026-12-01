import type { NestDevice } from './types.js';

const TOKEN_URL = 'https://www.googleapis.com/oauth2/v4/token';
const SDM_URL = 'https://smartdevicemanagement.googleapis.com/v1';
const REDIRECT_URI = 'https://www.google.com';
const SCOPES = ['https://www.googleapis.com/auth/sdm.service', 'https://www.googleapis.com/auth/pubsub'];
const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_MARGIN_MS = 60_000;
const IMAGE_WIDTH = 1600;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

export class NestApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly reason?: string,
  ) {
    super(message);
  }
}

export class NestApi {
  private accessToken?: string;
  private expiresAt = 0;

  constructor(
    private readonly projectId: string,
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly refreshToken: string,
  ) {}

  public async listDevices(): Promise<NestDevice[]> {
    const body = await this.request(`${this.enterpriseUrl()}/devices`);
    return (body.devices as NestDevice[] | undefined) ?? [];
  }

  public async generateImage(deviceId: string, eventId: string): Promise<{ url: string; token: string }> {
    const body = await this.request(`${this.enterpriseUrl()}/devices/${encodeURIComponent(deviceId)}:executeCommand`, {
      method: 'POST',
      body: { command: 'sdm.devices.commands.CameraEventImage.GenerateImage', params: { eventId } },
    });
    return body.results;
  }

  public async request(url: string, init: RequestOptions = {}): Promise<Record<string, any>> {
    const token = await this.token();
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await readJson(res);
    if (!res.ok) throw apiError(res.status, body);
    return body;
  }

  private enterpriseUrl(): string {
    return `${SDM_URL}/enterprises/${encodeURIComponent(this.projectId)}`;
  }

  private async token(): Promise<string> {
    if (this.accessToken && Date.now() < this.expiresAt - TOKEN_MARGIN_MS) return this.accessToken;

    const body = await requestToken({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: this.refreshToken,
    });
    this.accessToken = body.access_token as string;
    this.expiresAt = Date.now() + Number(body.expires_in ?? 0) * 1000;
    return this.accessToken;
  }
}

export function authorizationUrl(projectId: string, clientId: string): string {
  const query = new URLSearchParams({
    redirect_uri: REDIRECT_URI,
    access_type: 'offline',
    prompt: 'consent',
    client_id: clientId,
    response_type: 'code',
    scope: SCOPES.join(' '),
  });
  return `https://nestservices.google.com/partnerconnections/${encodeURIComponent(projectId)}/auth?${query}`;
}

export async function fetchEventImage(url: string, token: string): Promise<ArrayBuffer> {
  const imageUrl = new URL(url);
  imageUrl.searchParams.set('width', String(IMAGE_WIDTH));
  const res = await fetch(imageUrl, { headers: { Authorization: `Basic ${token}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new NestApiError(`event image answered HTTP ${res.status}`, res.status);
  return res.arrayBuffer();
}

export function codeFromRedirect(input: string): string | undefined {
  const text = input.trim();
  if (!text) return undefined;
  if (!/^https?:\/\//i.test(text)) return text;

  try {
    return new URL(text).searchParams.get('code') ?? undefined;
  } catch {
    return undefined;
  }
}

export async function exchangeCode(clientId: string, clientSecret: string, code: string): Promise<string> {
  const body = await requestToken({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: REDIRECT_URI,
  });
  if (!body.refresh_token) {
    throw new NestApiError('Google sent no refresh token, start the sign-in again', 400);
  }
  return body.refresh_token as string;
}

async function requestToken(params: Record<string, string>): Promise<Record<string, any>> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = await readJson(res);
  if (!res.ok) throw apiError(res.status, body);
  return body;
}

async function readJson(res: Response): Promise<Record<string, any>> {
  try {
    return (await res.json()) as Record<string, any>;
  } catch {
    return {};
  }
}

function apiError(status: number, body: Record<string, any>): NestApiError {
  // the token endpoint answers { error, error_description }, the device api { error: { message, status } }
  if (typeof body.error === 'string') {
    return new NestApiError(body.error_description ?? body.error, status, body.error);
  }
  return new NestApiError(body.error?.message ?? `HTTP ${status}`, status, body.error?.status);
}
