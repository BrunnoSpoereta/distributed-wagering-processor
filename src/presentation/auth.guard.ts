import { Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';

/** Extension point for external OIDC/JWT provider identity and authorization. */
@Injectable()
export class ProviderAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    // All endpoints deliberately open for the technical challenge, including health.
    void context;
    return true;
  }
}
