// src/client.ts
import { validateJwt } from './auth.js';

export class SEApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'SEApiError';
  }
}

export interface SEOverlaySummary {
  _id: string;
  name: string;
  type: string;
  createdAt: string;
  updatedAt: string;
}

export interface SEWidget {
  id: string;
  type: string;
  name: string;
  group: string;
  variables: Record<string, unknown>;
}

export interface SEOverlay extends SEOverlaySummary {
  channel: string;
  widgets: SEWidget[];
  settings: Record<string, unknown>;
  preview: string;
}

export interface SEMediaItem {
  _id: string;
  uuid: string;
  name: string;
  type: string;   // MIME type e.g. "image/png"
  size: number;
  url?: string;
}

const BASE_URL = 'https://api.streamelements.com/kappa/v2';

export class SEClient {
  private readonly _jwt: string;
  readonly channelId: string;

  constructor(jwt: string) {
    const info = validateJwt(jwt);
    this._jwt = info.jwt;
    this.channelId = info.channelId;
  }

  private get authHeaders(): Record<string, string> {
    return { Authorization: `Bearer ${this._jwt}` };
  }

  private async request<T>(path: string): Promise<T> {
    const resp = await fetch(`${BASE_URL}${path}`, { headers: this.authHeaders });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({})) as { message?: string; error?: string };
      throw new SEApiError(resp.status, body.message || body.error || resp.statusText);
    }
    return resp.json() as Promise<T>;
  }

  async listOverlays(): Promise<SEOverlaySummary[]> {
    const data = await this.request<{ docs: SEOverlaySummary[] }>(`/overlays/${this.channelId}`);
    return data.docs ?? [];
  }

  async getOverlay(overlayId: string): Promise<SEOverlay> {
    return this.request<SEOverlay>(`/overlays/${this.channelId}/${overlayId}`);
  }

  async *listMedia(opts: { type?: 'image' | 'audio' | 'video' } = {}): AsyncGenerator<SEMediaItem> {
    const PAGE_SIZE = 100;
    let offset = 0;
    let total: number | null = null;
    while (true) {
      const typeParam = opts.type ? `&type=${opts.type}` : '';
      const data = await this.request<{ uploads: SEMediaItem[]; total: number }>(
        `/uploads/${this.channelId}?limit=${PAGE_SIZE}&offset=${offset}${typeParam}`
      );
      if (total === null) total = data.total ?? 0;
      const uploads = data.uploads ?? [];
      for (const item of uploads) yield item;
      offset += uploads.length;
      if (!uploads.length || uploads.length < PAGE_SIZE || offset >= (total ?? 0)) break;
    }
  }
}
