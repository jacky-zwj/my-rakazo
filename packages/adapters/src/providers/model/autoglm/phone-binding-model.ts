import type { SecretStore } from "@rakazo/adapter-kit";
import type { Actor, ModelRoleChoice, SettingsScope } from "@rakazo/contracts";
import { modelRoleChoiceKey, OPENAI_COMPATIBLE_PROVIDER_ID } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { appliedModelRole, appliedPhoneModelRole } from "@rakazo/db";
import {
  modelProviderAllowed,
  modelProviderAllowlist,
} from "../../../models/model-provider-allowlist.js";
import { findConnectedModelCredential, loadModelSecret } from "../../../models/model-selection.js";
import { connectionModelSettings } from "../../../models/model-settings.js";
import { modelAcceptsImageInput } from "../../../models/model-vision.js";
import type { CatalogReads } from "../../../runtime/pi/models/pi-live-catalog.js";
import { supportsAutoGlmPhoneModel } from "./phone-completion.js";

export async function resolvePhoneModelChoice(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  actor: Pick<Actor, "userId" | "spaceId">,
  choice: ModelRoleChoice,
  reads?: CatalogReads,
) {
  const { provider, credentialId, modelId } = choice;
  if (
    !credentialId ||
    provider !== OPENAI_COMPATIBLE_PROVIDER_ID ||
    !modelProviderAllowed(modelProviderAllowlist(), provider)
  )
    return;
  const credential = await findConnectedModelCredential(prisma, secrets, actor, provider, modelId, {
    credentialId,
    reads,
  });
  if (!credential) return;
  const secret = await loadModelSecret(prisma, secrets, actor.userId, credential.secretId, reads);
  if (secret?.kind !== "openai_compatible") return;
  if (
    secret.enabledModelIds?.length &&
    credential.defaultModel !== modelId &&
    !secret.enabledModelIds.includes(modelId)
  )
    return;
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
    return;
  return {
    choice: { ...choice, credentialId },
    credentialId,
    modelId,
    key: modelRoleChoiceKey(choice),
    label: secret.listedModels?.[modelId]?.displayName || credential.label,
  };
}

export async function phoneBindingModel(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  actor: Pick<Actor, "userId" | "spaceId">,
  options?: { scope?: SettingsScope; legacy?: true },
) {
  const { primary, backups } = options?.legacy
    ? await appliedModelRole(prisma, actor, "computer", options.scope)
    : await appliedPhoneModelRole(prisma, actor, options?.scope);
  const reads: CatalogReads = new Map();
  for (const choice of [primary, ...backups]) {
    if (!choice) continue;
    const model = await resolvePhoneModelChoice(prisma, secrets, actor, choice, reads);
    if (model) return model;
  }
}
