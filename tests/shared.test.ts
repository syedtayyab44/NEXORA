import { describe, expect, it } from "vitest";
import { hasRole, LoginSchema, RegisterSchema } from "../packages/shared/src/index";

describe("shared authentication schemas", () => {
  it("requires strong registration passwords and a workspace name", () => {
    expect(RegisterSchema.safeParse({
      email: "person@example.com",
      password: "short",
      displayName: "Person",
      workspaceName: "Studio"
    }).success).toBe(false);
    expect(RegisterSchema.safeParse({
      email: "person@example.com",
      password: "a-secure-password",
      displayName: "Person",
      workspaceName: "Studio"
    }).success).toBe(true);
  });

  it("accepts a login without returning a permissive role by default", () => {
    expect(LoginSchema.safeParse({ email: " person@example.com ", password: "x" }).success).toBe(true);
    expect(hasRole("Member", ["Owner"])).toBe(false);
    expect(hasRole("Owner", ["Owner"])).toBe(true);
  });
});
