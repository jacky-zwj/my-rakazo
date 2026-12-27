import type { AgentRunModel } from "@rakazo/adapter-kit";
import { modelRoleConnectionId, PAIRED_DEVICE_KIND, phoneNavigationApps } from "@rakazo/contracts";
import { appliedModelRole } from "@rakazo/db";
import type { RunRecords } from "../assembly/run-assembly-records.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import { PHONE_NAVIGATION_TOOL } from "./phone-navigation.tool-definition.js";

export function activePhoneBinding(scope: { botId: string; userId: string; spaceId: string }) {
  return {
    botId: scope.botId,
    userId: scope.userId,
    spaceId: scope.spaceId,
    bot: { userId: scope.userId, spaceId: scope.spaceId, archivedAt: null },
    device: { userId: scope.userId, kind: PAIRED_DEVICE_KIND.emulator, revokedAt: null },
  };
}

export async function loadPhoneRunBinding(
  { deps, run, takeover }: Pick<RunHold, "deps" | "run" | "takeover">,
  records: Pick<RunRecords, "bot" | "sourceMessage" | "conversationThread" | "privateMemberUserId">,
  {
    ownerStartedRun,
    voiceCall,
    disabledBuiltinTools,
  }: {
    ownerStartedRun: boolean;
    voiceCall: boolean;
    disabledBuiltinTools: ReadonlySet<string>;
  },
  resolve: (
    provider: string,
    id: string,
    connectionId: string,
    effort?: string,
  ) => Promise<AgentRunModel>,
) {
  if (
    !deps.userDevices?.phoneDevice ||
    run.trigger !== "user" ||
    records.sourceMessage?.role !== "user" ||
    run.userId !== records.bot.userId ||
    !ownerStartedRun ||
    voiceCall ||
    takeover.heldForTakeover ||
    records.conversationThread.groupId ||
    records.conversationThread.externalConversationId ||
    records.privateMemberUserId ||
    disabledBuiltinTools.has(PHONE_NAVIGATION_TOOL)
  )
    return;
  const { prisma } = deps;
  const binding = await prisma.phoneBinding.findFirst({
    where: activePhoneBinding(run),
    select: {
      id: true,
      deviceId: true,
      credentialId: true,
      modelId: true,
      apps: true,
      launcherPackage: true,
    },
  });
  if (!binding) return;
  const apps = phoneNavigationApps.safeParse(binding.apps);
  if (!apps.success) return;
  const { primary, backups } = await appliedModelRole(prisma, run, "computer");
  const choice = [primary, ...backups].find(
    (option) =>
      option?.modelId === binding.modelId && modelRoleConnectionId(option) === binding.credentialId,
  );
  if (!choice) return;
  return {
    ...binding,
    apps: apps.data,
    resolveModel: () =>
      resolve(
        choice.provider,
        binding.modelId,
        binding.credentialId,
        choice.thinkingLevel ?? undefined,
      ),
  };
}
