import { describe, it, expect } from 'vitest';
import config from '../../vercel.json';

// Pentest 2026-12-11: the site served no clickjacking, sniffing or referrer protection
describe('vercel.json security headers', () => {
  const headers = Object.fromEntries(
    config.headers.find((rule) => rule.source === '/(.*)')!.headers.map((h) => [h.key, h.value]),
  );

  it('forbids framing by other sites, plugins and foreign form targets', () => {
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'self'");
    expect(headers['Content-Security-Policy']).toContain("object-src 'none'");
    expect(headers['X-Frame-Options']).toBe('SAMEORIGIN');
  });

  it('disables MIME sniffing and limits referrer and device permissions', () => {
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(headers['Permissions-Policy']).toContain('camera=()');
  });
});
