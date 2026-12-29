import type { AgentRunModel } from "@rakazo/adapter-kit";
import {
  modelRoleChoiceKey,
  modelRoleConnectionId,
  PAIRED_DEVICE_KIND,
  phoneNavigationApps,
} from "@rakazo/contracts";
import { isCallClientNonce } from "@rakazo/core";
import { appliedPhoneModelRole } from "@rakazo/db";
import { resolvePhoneModelChoice } from "../../providers/model/autoglm/phone-binding-model.js";
import type { CatalogReads } from "../../runtime/pi/models/pi-live-catalog.js";
import type { RunRecords } from "../assembly/run-assembly-records.js";
import type { RunHold } from "../lifecycle/run-attempt.js";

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
  resolve: (
    provider: string,
    id: string,
    connectionId: string,
    effort?: string,
  ) => Promise<AgentRunModel>,
) {
  if (
    run.trigger !== "user" ||
    records.sourceMessage?.role !== "user" ||
    run.userId !== records.bot.userId ||
    isCallClientNonce(records.sourceMessage.clientNonce) ||
    takeover.heldForTakeover ||
    records.conversationThread.groupId ||
    records.conversationThread.externalConversationId ||
    records.privateMemberUserId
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
  const { primary, backups, inherited } = await appliedPhoneModelRole(prisma, run);
  const selected = [primary, ...backups].flatMap((option) =>
    option &&
    (!inherited ||
      (option.modelId === binding.modelId &&
        modelRoleConnectionId(option) === binding.credentialId))
      ? [option]
      : [],
  );
  const reads: CatalogReads = new Map();
  const choices = apps.success
    ? (
        await Promise.all(
          selected.map((option) =>
            resolvePhoneModelChoice(prisma, deps.secretStore, run, option, reads),
          ),
        )
      ).flatMap((model) => (model ? [model.choice] : []))
    : [];
  return {
    ...binding,
    apps: apps.data ?? [],
    choices,
    modelKeys: JSON.stringify(selected.map(modelRoleChoiceKey)),
    choice: choices[0],
    resolveModel: (choice: (typeof choices)[number]) =>
      resolve(
        choice.provider,
        choice.modelId,
        choice.credentialId,
        choice.thinkingLevel ?? undefined,
      ),
  };
}
