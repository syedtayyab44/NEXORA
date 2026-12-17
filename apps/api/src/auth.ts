import type { FastifyReply, FastifyRequest } from "fastify";
import type { UserRole } from "@orbita/shared";

export interface UserContext {
  id: string;
  email: string;
  displayName: string;
  workspaceId: string;
  workspaceName: string;
  role: UserRole;
}

declare module "fastify" {
  interface FastifyRequest {
    userContext: UserContext | null;
  }
}

export function requireRoles(allowed: readonly UserRole[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.userContext) {
      return reply.code(401).send({ error: "Authentication required." });
    }
    if (!allowed.includes(request.userContext.role)) {
      return reply.code(403).send({ error: "Insufficient permissions." });
    }
  };
}
