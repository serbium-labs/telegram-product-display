import type { Request } from 'express';

export interface AuthContext {
  readonly adminUserId: number;
  readonly sessionId: string;
  readonly tokenId: string;
}

export interface AdminUserSafe {
  readonly id: number;
  readonly username: string;
  readonly isActive: boolean;
  readonly createdAt: number;
  readonly lastLoginAt: number | null;
}

export interface AuthenticatedRequest extends Request {
  auth: AuthContext;
}

export function asAuthenticatedRequest(request: Request): AuthenticatedRequest {
  return request as AuthenticatedRequest;
}
