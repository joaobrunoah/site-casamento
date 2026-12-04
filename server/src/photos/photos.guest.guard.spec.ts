import { UnauthorizedException } from '@nestjs/common';
import { GuestGuard } from './photos.guest.guard';

function contextWith(headers: Record<string, string>) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as any;
}

describe('GuestGuard', () => {
  const original = process.env.GUEST_PHOTOS_PASSWORD;
  afterEach(() => {
    if (original === undefined) delete process.env.GUEST_PHOTOS_PASSWORD;
    else process.env.GUEST_PHOTOS_PASSWORD = original;
  });

  it('lets the right password through', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(new GuestGuard().canActivate(contextWith({ 'x-guest-pass': 'festa' }))).toBe(true);
  });

  it('decodes a URI-encoded password with accents', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'família';
    const encoded = encodeURIComponent('família');
    expect(new GuestGuard().canActivate(contextWith({ 'x-guest-pass': encoded }))).toBe(true);
  });

  it('refuses a wrong password', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(() => new GuestGuard().canActivate(contextWith({ 'x-guest-pass': 'nope' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a missing password', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(() => new GuestGuard().canActivate(contextWith({}))).toThrow(UnauthorizedException);
  });

  it('refuses everyone when no password is configured', () => {
    delete process.env.GUEST_PHOTOS_PASSWORD;
    expect(() => new GuestGuard().canActivate(contextWith({ 'x-guest-pass': '' }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a malformed encoding instead of crashing', () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    expect(() => new GuestGuard().canActivate(contextWith({ 'x-guest-pass': '%E0%A4%A' }))).toThrow(
      UnauthorizedException,
    );
  });
});
