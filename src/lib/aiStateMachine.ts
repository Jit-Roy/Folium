export type AiTabState =
  | "not_installed"
  | "downloading"
  | "needs_sign_in"
  | "ready"
  | "error";

export type BinarySource = "none" | "managed" | "path";

export interface AiModelOptionDto {
  modelId: string;
  name: string;
}

export interface AiSelectOptionDto {
  value: string;
  name: string;
}

export interface AiStatusSnapshot {
  providerId: string;
  providerName: string;
  installState: AiTabState;
  binarySource: BinarySource;
  binaryPath: string | null;
  pathAvailable: string | null;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  authenticated: boolean;
  working: boolean;
  authenticating: boolean;
  authUrl?: string | null;
  authAwaitingCode?: boolean;
  accountEmail?: string | null;
  tierName: string | null;
  tierId?: string | null;
  tierUpgradeUri?: string | null;
  modelName: string | null;
  currentModelId: string | null;
  currentBaseModelId?: string | null;
  availableModels: AiModelOptionDto[];
  baseModels?: AiModelOptionDto[];
  thoughtLevel: string | null;
  thoughtLevelOptions: AiSelectOptionDto[];
  sessionId: string | null;
  error: string | null;
  termsUrl: string;
  consentAccepted: boolean;
}

export type AiStateAction =
  | { type: "START_DOWNLOAD" }
  | { type: "DOWNLOAD_CANCELLED" }
  | { type: "DOWNLOAD_SUCCEEDED"; authenticated: boolean }
  | { type: "USE_PATH_BINARY"; authenticated: boolean }
  | { type: "AUTH_SUCCEEDED" }
  | { type: "AUTH_REQUIRED" }
  | { type: "SIGNED_OUT" }
  | { type: "REMOVED" }
  | { type: "FAILED"; error: string; hasBinary: boolean }
  | { type: "RETRY"; hasBinary: boolean; authenticated: boolean };

export function transitionAiTabState(
  current: AiTabState,
  action: AiStateAction,
): AiTabState {
  switch (action.type) {
    case "START_DOWNLOAD":
      return "downloading";
    case "DOWNLOAD_CANCELLED":
      return "not_installed";
    case "DOWNLOAD_SUCCEEDED":
    case "USE_PATH_BINARY":
      return action.authenticated ? "ready" : "needs_sign_in";
    case "AUTH_SUCCEEDED":
      return "ready";
    case "AUTH_REQUIRED":
    case "SIGNED_OUT":
      return "needs_sign_in";
    case "REMOVED":
      return "not_installed";
    case "FAILED":
      return "error";
    case "RETRY":
      if (!action.hasBinary) return "not_installed";
      return action.authenticated ? "ready" : "needs_sign_in";
    default:
      return current;
  }
}

export function createDefaultAiStatus(): AiStatusSnapshot {
  return {
    providerId: "antigravity",
    providerName: "Antigravity",
    installState: "not_installed",
    binarySource: "none",
    binaryPath: null,
    pathAvailable: null,
    installedVersion: null,
    latestVersion: null,
    updateAvailable: false,
    authenticated: false,
    working: false,
    authenticating: false,
    authUrl: null,
    authAwaitingCode: false,
    accountEmail: null,
    tierName: null,
    tierId: null,
    tierUpgradeUri: null,
    modelName: null,
    currentModelId: null,
    currentBaseModelId: null,
    availableModels: [],
    baseModels: [],
    thoughtLevel: null,
    thoughtLevelOptions: [],
    sessionId: null,
    error: null,
    termsUrl: "https://antigravity.google/terms",
    consentAccepted: false,
  };
}
