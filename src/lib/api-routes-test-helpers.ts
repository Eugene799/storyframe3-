import { NextRequest } from 'next/server';

export interface ApiTestRequestOptions {
  method?: string;
  token?: string | null;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export function apiRequest(
  path: string,
  options: ApiTestRequestOptions = {}
): NextRequest {
  const headers: Record<string, string> = { ...(options.headers || {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  } = {
    method: options.method || 'GET',
    headers,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  return new NextRequest(`http://localhost${path}`, init);
}

export function createEnvSandbox() {
  const backup: Record<string, string | undefined> = {};
  return {
    set(key: string, value: string | undefined) {
      if (!(key in backup)) backup[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    },
    restore() {
      for (const key of Object.keys(backup)) {
        const value = backup[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
        delete backup[key];
      }
    },
  };
}
