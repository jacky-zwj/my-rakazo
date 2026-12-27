import type { SecretStore } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import { modelRoleChoiceKey, OPENAI_COMPATIBLE_PROVIDER_ID } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { appliedModelRole } from "@rakazo/db";
import {
  modelProviderAllowed,
  modelProviderAllowlist,
} from "../../../models/model-provider-allowlist.js";
import { findConnectedModelCredential, loadModelSecret } from "../../../models/model-selection.js";
import { connectionModelSettings } from "../../../models/model-settings.js";
import { modelAcceptsImageInput } from "../../../models/model-vision.js";
import { supportsAutoGlmPhoneModel } from "./phone-completion.js";

export async function phoneBindingModel(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  actor: Pick<Actor, "userId" | "spaceId">,
) {
  if (!modelProviderAllowed(modelProviderAllowlist(), OPENAI_COMPATIBLE_PROVIDER_ID)) return;
  const { primary, backups } = await appliedModelRole(prisma, actor, "computer");
  for (const choice of [primary, ...backups]) {
    if (!choice?.credentialId || choice.provider !== OPENAI_COMPATIBLE_PROVIDER_ID) continue;
    const { provider, credentialId, modelId } = choice;
    const credential = await findConnectedModelCredential(
      prisma,
      secrets,
      actor,
      provider,
      modelId,
      { credentialId },
    );
    if (!credential) continue;
    const secret = await loadModelSecret(prisma, secrets, actor.userId, credential.secretId);
    if (secret?.kind !== "openai_compatible") continue;
    if (
      secret.enabledModelIds?.length &&
      credential.defaultModel !== modelId &&
      !secret.enabledModelIds.includes(modelId)
    )
      continue;
    const settings = connectionModelSettings(secret, provider, modelId, credential);
    if (
      !supportsAutoGlmPhoneModel({
        provider,
        id: modelId,
        connectionId: credentialId,
        baseUrl: secret.baseUrl,
        apiKey: secret.apiKey,
        acceptsImages: modelAcceptsImageInput(provider, modelId, settings.images),
        apiProtocol: settings.apiProtocol ?? secret.apiProtocol,
      })
    )
      continue;
    return {
      credentialId,
      modelId,
      key: modelRoleChoiceKey(choice),
      label: secret.listedModels?.[modelId]?.displayName || credential.label,
    };
  }
}
