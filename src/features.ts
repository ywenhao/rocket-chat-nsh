export const previewNames = [
  "secondarySidebar",
  "aiSearch",
  "roomToolboxLayout",
  "realtimeMessageComposer",
  "sidebarRail",
] as const;

export interface FeatureValue {
  name: string;
  value: boolean;
}

export function parseFeatures(raw: unknown): FeatureValue[] {
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Map<string, boolean>();

  for (const entry of raw) {
    if (typeof entry?.name === "string" && typeof entry.value === "boolean") {
      seen.set(entry.name, entry.value);
    }
  }

  return [...seen].map(([name, value]) => ({ name, value }));
}

export function mergedFeatures(defaults: FeatureValue[], choices: FeatureValue[]) {
  const merged = new Map<string, boolean>(previewNames.map((name) => [name, false]));

  for (const item of [...defaults, ...choices]) {
    merged.set(item.name, item.value);
  }

  return [...merged].map(([name, value]) => ({ name, value }));
}

export const aiSettings = [
  ["AI_LLM_OpenAI_Base_URL", "aiBase", "url"],
  ["AI_LLM_OpenAI_Model", "aiModel", "text"],
  ["AI_Intelligent_Search_Enabled", "aiSearch", "toggle"],
  ["AI_Intelligent_Search_Answer_Enabled", "aiAnswer", "toggle"],
  ["AI_Intelligent_Search_Semantic_Weight", "aiWeight", "percent"],
  ["AI_Intelligent_Search_Recency_Weight", "aiRecency", "percent"],
  ["AI_Intelligent_Search_Min_Similarity_Percent", "aiSimilarity", "percent"],
  ["AI_Intelligent_Search_Pipeline_Base_URL", "aiPipelineURL", "url"],
  ["AI_Intelligent_Search_Pipeline_ID", "aiPipelineId", "text"],
] as const;
export const previewSwitch = "Accounts_AllowFeaturePreview";
export const previewDefaults = "Accounts_Default_User_Preferences_featuresPreview";
export const setupKeys = [
  "Site_Name",
  "Organization_Name",
  "Industry",
  "Size",
  "Country",
] as const;
export const privacyKeys = [
  "Livechat_Block_Unknown_Contacts",
  "Livechat_Block_Unverified_Contacts",
  "Livechat_Require_Contact_Verification",
] as const;

export type ConfigId =
  | (typeof setupKeys)[number]
  | "Show_Setup_Wizard"
  | (typeof privacyKeys)[number]
  | typeof previewSwitch
  | typeof previewDefaults
  | (typeof aiSettings)[number][0];
export type SiteOption = { _id: ConfigId; value: boolean | number | string };

export function validOption(setting: SiteOption) {
  if (setting._id === "Show_Setup_Wizard") {
    return setting.value === "completed";
  }

  if (setupKeys.some((k) => k === setting._id)) {
    return (
      typeof setting.value === "string" && !!setting.value.trim() && setting.value.length <= 200
    );
  }

  if (setting._id === privacyKeys[2]) {
    return ["never", "once", "always"].includes(String(setting.value));
  }

  if (privacyKeys.some((k) => k === setting._id)) {
    return typeof setting.value === "boolean";
  }

  if (setting._id === previewSwitch) {
    return typeof setting.value === "boolean";
  }

  if (setting._id === previewDefaults) {
    return (
      typeof setting.value === "string" &&
      JSON.stringify(parseFeatures(setting.value)) === setting.value
    );
  }

  const { value } = setting;
  const spec = aiSettings.find(([key]) => key === setting._id);

  switch (spec?.[2]) {
    case "percent":
      return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 100;
    case "toggle":
      return typeof value === "boolean";
    case "text":
      return typeof value === "string";
    case "url": {
      if (value === "") {
        return true;
      }

      if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s?#\\]/.test(value)) {
        return false;
      }

      try {
        const url = new URL(value);
        return !!url.hostname && !url.username && !url.password;
      } catch {
        return false;
      }
    }

    default:
      return false;
  }
}
