import { describe, expect, it } from 'vitest';
import app from '../index';
import { isAllowedOrigin } from './origin';

describe('editor and studio origins', () => {
  it.each([
    'https://openreel-3pq.pages.dev',
    'https://openreel-studio.pages.dev',
    'https://next-branch.openreel-studio.pages.dev',
    'http://localhost:5173',
  ])('allows %s in the API and collaboration origin policy', async (origin) => {
    expect(isAllowedOrigin(origin)).toBe(true);
    const response = await app.request('/v1/collab/rooms', {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
  });

  it.each([
    'https://app.openreel.video',
    'https://studio.openreel.video',
    'https://another.openreel.video',
    'http://preview.openreel-studio.pages.dev',
    'https://openreel-3pq.pages.dev.example.org',
    'https://unrelated.pages.dev',
    'null',
  ])('does not return a CORS grant to %s', async (origin) => {
    const response = await app.request('/v1/collab/rooms', {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
    expect(isAllowedOrigin(origin)).toBe(false);
  });
});
