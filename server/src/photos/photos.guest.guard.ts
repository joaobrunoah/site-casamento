import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * One shared password for every guest. The env var is read per request so a
 * redeploy with a new password takes effect without code changes, and an unset
 * variable refuses everyone rather than letting everyone in.
 */
@Injectable()
export class GuestGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.GUEST_PHOTOS_PASSWORD;
    const raw = context.switchToHttp().getRequest().headers['x-guest-pass'];

    if (!expected || typeof raw !== 'string' || raw === '') {
      throw new UnauthorizedException('Senha incorreta');
    }

    let given: string;
    try {
      // Header values cannot carry accents, so the client URI-encodes them.
      given = decodeURIComponent(raw);
    } catch {
      throw new UnauthorizedException('Senha incorreta');
    }

    // Hashing both sides gives equal-length buffers for timingSafeEqual.
    if (!timingSafeEqual(digest(given), digest(expected))) {
      throw new UnauthorizedException('Senha incorreta');
    }
    return true;
  }
}
