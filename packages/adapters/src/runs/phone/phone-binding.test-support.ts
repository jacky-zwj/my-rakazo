/**
 * Gives a fake database its phone bindings table: empty, unless the test lists some. Every run a
 * person starts reads it, to tell a phone task from a chat message.
 */
export function withPhoneBindings<T>(prisma: T): T {
  if (prisma && typeof prisma === "object" && !("phoneBinding" in prisma))
    Object.assign(prisma, { phoneBinding: { findFirst: async () => null } });
  return prisma;
}
