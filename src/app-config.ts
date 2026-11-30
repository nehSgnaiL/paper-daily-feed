import { existsSync, readFileSync } from "node:fs";
import type { DailyRomanceConfig } from "./daily-romance.js";

export type AppConfig = {
  interests: {
    profile: ProfileInterestConfig;
    zotero: ZoteroInterestConfig;
  };
  feeds: {
    includeCatalog?: boolean;
    catalogSelections: string[];
    customRss: CustomRssFeedConfig[];
  };
  matching: MatchingConfig;
  metadataRepair: MetadataRepairConfig;
  metadataEnrichment: MetadataEnrichmentConfig;
  summary: SummaryConfig;
  dailyRomance: DailyRomanceConfig;
  personalEdition: {
    enabled: boolean;
    probability: number;
  };
  delivery: DeliveryConfig;
  runtime: {
    debug: boolean;
    sendEmpty: boolean;
  };
};

export type ProfileInterestConfig = {
  enabled: boolean;
  summary: string;
  topics: string[];
  methods: string[];
  favoriteJournals: string[];
  avoidTopics: string[];
  referencePapers: ReferencePaperConfig[];
};

export type ZoteroInterestConfig = {
  enabled: boolean;
  userId: string;
  apiKey: string;
  libraryType: "user" | "group";
  includeCollections: string[];
  excludeCollections: string[];
};

export type ReferencePaperConfig = {
  title: string;
  abstract?: string;
  notes?: string;
};

export type CustomRssFeedConfig = {
  name: string;
  rss: string;
};

export type MatchingConfig = {
  provider: "api" | "local";
  api: {
    baseUrl: string;
    model: string;
    apiKey: string;
    batchSize: number;
  };
  local: {
    model: string;
    batchSize: number;
  };
  paperLimit: number;
  maxPaperAgeDays: number;
  minScore: number;
  clusterSimilarityThreshold: number;
  avoidPenaltyWeight: number;
};

export type SummaryConfig = {
  enabled: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  language: string;
  maxTokens: number;
};

export type DeliveryConfig = {
  mode: "smtp";
  from: string;
  to: string;
  smtpHost: string;
  smtpPort: number;
  smtpPassword: string;
};

export type MetadataRepairConfig = {
  enabled: boolean;
  model: string;
  timeoutMs: number;
};

export type MetadataEnrichmentConfig = {
  enabled: boolean;
  crossref: {
    enabled: boolean;
    mailto: string;
  };
};

type Env = Record<string, string | undefined>;
type UnknownRecord = Record<string, unknown>;

const ENV_REFERENCE = /^\$\{oc\.env:([A-Z0-9_]+)\}$/;

function stripJsoncComments(configText: string): string {
  let output = "";
  let inLineString = false;
  let escaped = false;
  let inBlockComment = false;

  for (let index = 0; index < configText.length; index += 1) {
    const char = configText[index];
    const nextChar = configText[index + 1];

    if (inBlockComment) {
      if (char === "*" && nextChar === "/") {
        inBlockComment = false;
        index += 1;
        continue;
      }
      if (char === "\n") {
        output += char;
      }
      continue;
    }

    if (escaped) {
      output += char;
      escaped = false;
      continue;
    }

    if (char === "\\" && inLineString) {
      output += char;
      escaped = true;
      continue;
    }

    if (char === "\"") {
      output += char;
      inLineString = !inLineString;
      continue;
    }

    if (!inLineString && char === "/" && nextChar === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }

    if (!inLineString && (char === "#" || (char === "/" && nextChar === "/"))) {
      while (index < configText.length && configText[index] !== "\n") {
        index += 1;
      }
      if (index < configText.length) {
        output += configText[index];
      }
      continue;
    }

    output += char;
  }

  return output;
}

function stripJsoncTrailingCommas(configText: string): string {
  let output = "";
  let inLineString = false;
  let escaped = false;

  for (let index = 0; index < configText.length; index += 1) {
    const char = configText[index];

    if (escaped) {
      output += char;
      escaped = false;
      continue;
    }

    if (char === "\\" && inLineString) {
      output += char;
      escaped = true;
      continue;
    }

    if (char === "\"") {
      output += char;
      inLineString = !inLineString;
      continue;
    }

    if (!inLineString && char === ",") {
      const nextSignificantChar = configText.slice(index + 1).match(/\S/)?.[0];
      if (nextSignificantChar === "}" || nextSignificantChar === "]") {
        continue;
      }
    }

    output += char;
  }

  return output;
}

function stripJsonc(configText: string): string {
  return stripJsoncTrailingCommas(stripJsoncComments(configText));
}

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : {};
}

function asString(value: unknown, defaultValue: string): string {
  if (value === null || value === undefined) {
    return defaultValue;
  }
  return String(value);
}

function asOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return String(value);
}

function asBoolean(value: unknown, defaultValue: boolean): boolean {
  if (value === null || value === undefined || value === "") {
    return defaultValue;
  }
  if (typeof value === "boolean") {
    return value;
  }
  return ["1", "true", "yes", "y"].includes(String(value).trim().toLowerCase());
}

function asNumber(value: unknown, defaultValue: number): number {
  if (value === null || value === undefined || value === "") {
    return defaultValue;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected a number, got ${String(value)}.`);
  }
  return parsed;
}

function asNumberInRange(value: unknown, defaultValue: number, label: string, min: number, max: number): number {
  const parsed = asNumber(value, defaultValue);
  if (parsed < min || parsed > max) {
    throw new Error(`Expected ${label} to be between ${min} and ${max}, got ${parsed}.`);
  }
  return parsed;
}

function asStringArray(value: unknown, defaultValue: string[]): string[] {
  if (value === null || value === undefined || value === "") {
    return defaultValue;
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item));
  }
  return [String(value)];
}

function asReferencePapers(value: unknown): ReferencePaperConfig[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((item) => {
    const paper = asRecord(item);
    const abstract = asOptionalString(paper.abstract);
    const notes = asOptionalString(paper.notes);

    return {
      title: asString(paper.title, ""),
      ...(abstract === undefined ? {} : { abstract }),
      ...(notes === undefined ? {} : { notes })
    };
  });
}

function asCustomRssFeeds(value: unknown): CustomRssFeedConfig[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.map((item) => {
    const feed = asRecord(item);

    return {
      name: asString(feed.name, ""),
      rss: asString(feed.rss, "")
    };
  });
}

function asLibraryType(value: unknown): "user" | "group" {
  return value === "group" ? "group" : "user";
}

function asProvider(value: unknown): "api" | "local" {
  return value === "local" ? "local" : "api";
}

function parseAppConfigJson(configText: string): UnknownRecord {
  try {
    return asRecord(JSON.parse(stripJsonc(configText)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid app config JSON/JSONC: ${message}`);
  }
}

function resolveEnvReference(value: string, env: Env): string {
  const match = value.match(ENV_REFERENCE);
  if (!match) {
    return value;
  }

  const envName = match[1]!;
  const resolved = env[envName];
  if (resolved === undefined) {
    throw new Error(`Missing environment variable for app config secret reference: ${envName}.`);
  }

  return resolved;
}

function resolveConfigReferences(value: unknown, env: Env): unknown {
  if (typeof value === "string") {
    return resolveEnvReference(value, env);
  }

  if (Array.isArray(value)) {
    return value.map((item) => resolveConfigReferences(item, env));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, nestedValue]) => [
        key,
        resolveConfigReferences(nestedValue, env)
      ])
    );
  }

  return value;
}

function readLocalConfig(): string | undefined {
  if (existsSync("config/app.jsonc")) {
    return readFileSync("config/app.jsonc", "utf8");
  }
  return existsSync("config/app.json") ? readFileSync("config/app.json", "utf8") : undefined;
}

function envValue(env: Env, name: string, defaultValue = ""): string {
  return env[name] ?? defaultValue;
}

function configOrEnv(configValue: unknown, env: Env, envName: string): unknown {
  return env[envName] ?? configValue;
}

function normalizeAppConfig(rawConfig: UnknownRecord, env: Env): AppConfig {
  const interests = asRecord(rawConfig.interests);
  const profile = asRecord(interests.profile);
  const zotero = asRecord(interests.zotero);
  const feeds = asRecord(rawConfig.feeds);
  const matching = asRecord(rawConfig.matching);
  const matchingApi = asRecord(matching.api);
  const matchingLocal = asRecord(matching.local);
  const metadataRepair = asRecord(rawConfig.metadataRepair);
  const metadataEnrichment = asRecord(rawConfig.metadataEnrichment);
  const metadataEnrichmentCrossref = asRecord(metadataEnrichment.crossref);
  const summary = asRecord(rawConfig.summary);
  const dailyRomance = asRecord(rawConfig.dailyRomance);
  const personalEdition = asRecord(rawConfig.personalEdition);
  const delivery = asRecord(rawConfig.delivery);
  const runtime = asRecord(rawConfig.runtime);

  return {
    interests: {
      profile: {
        enabled: asBoolean(profile.enabled, false),
        summary: asString(profile.summary, ""),
        topics: asStringArray(profile.topics, []),
        methods: asStringArray(profile.methods, []),
        favoriteJournals: asStringArray(profile.favoriteJournals, []),
        avoidTopics: asStringArray(profile.avoidTopics, []),
        referencePapers: asReferencePapers(profile.referencePapers)
      },
      zotero: {
        enabled: asBoolean(zotero.enabled, false),
        userId: asString(zotero.userId, envValue(env, "ZOTERO_ID")),
        apiKey: asString(zotero.apiKey, envValue(env, "ZOTERO_KEY")),
        libraryType: asLibraryType(zotero.libraryType),
        includeCollections: asStringArray(zotero.includeCollections, []),
        excludeCollections: asStringArray(zotero.excludeCollections, [])
      }
    },
    feeds: {
      includeCatalog: asBoolean(feeds.includeCatalog, true),
      catalogSelections: asStringArray(feeds.catalogSelections, []),
      customRss: asCustomRssFeeds(feeds.customRss)
    },
    matching: {
      provider: asProvider(matching.provider),
      api: {
        baseUrl: asString(matchingApi.baseUrl, envValue(env, "EMBEDDING_BASE_URL", "https://api.openai.com/v1")),
        model: asString(matchingApi.model, "text-embedding-3-small"),
        apiKey: asString(matchingApi.apiKey, envValue(env, "EMBEDDING_API_KEY")),
        batchSize: asNumber(matchingApi.batchSize, 32)
      },
      local: {
        model: asString(matchingLocal.model, "Xenova/all-MiniLM-L6-v2"),
        batchSize: asNumber(matchingLocal.batchSize, 16)
      },
      paperLimit: asNumber(configOrEnv(matching.paperLimit, env, "PAPER_LIMIT"), 10),
      maxPaperAgeDays: asNumber(matching.maxPaperAgeDays, 90),
      minScore: asNumberInRange(matching.minScore, 0.35, "matching.minScore", 0, 1),
      clusterSimilarityThreshold: asNumberInRange(
        matching.clusterSimilarityThreshold,
        0.7,
        "matching.clusterSimilarityThreshold",
        0,
        1
      ),
      avoidPenaltyWeight: asNumberInRange(matching.avoidPenaltyWeight, 0.35, "matching.avoidPenaltyWeight", 0, 1)
    },
    metadataRepair: {
      enabled: asBoolean(metadataRepair.enabled, false),
      model: asString(metadataRepair.model, "onnx-community/bert-base-NER-ONNX"),
      timeoutMs: asNumber(metadataRepair.timeoutMs, 300000)
    },
    metadataEnrichment: {
      enabled: asBoolean(metadataEnrichment.enabled, true),
      crossref: {
        enabled: asBoolean(metadataEnrichmentCrossref.enabled, true),
        mailto: asString(metadataEnrichmentCrossref.mailto, "")
      }
    },
    summary: {
      enabled: asBoolean(summary.enabled, false),
      baseUrl: asString(summary.baseUrl, envValue(env, "OPENAI_BASE_URL", "https://api.openai.com/v1")),
      model: asString(summary.model, "gpt-4o-mini"),
      apiKey: asString(summary.apiKey, envValue(env, "OPENAI_API_KEY")),
      language: asString(summary.language, "English"),
      maxTokens: asNumber(summary.maxTokens, 1024)
    },
    dailyRomance: {
      enabled: asBoolean(dailyRomance.enabled, true)
    },
    personalEdition: {
      enabled: asBoolean(personalEdition.enabled, true),
      probability: asNumberInRange(personalEdition.probability, 0.05, "personalEdition.probability", 0, 1)
    },
    delivery: {
      mode: "smtp",
      from: asString(delivery.from, envValue(env, "SENDER")),
      to: asString(delivery.to, envValue(env, "RECEIVER")),
      smtpHost: asString(delivery.smtpHost, envValue(env, "SMTP_SERVER")),
      smtpPort: asNumber(delivery.smtpPort ?? env.SMTP_PORT, 465),
      smtpPassword: asString(delivery.smtpPassword, envValue(env, "SENDER_PASSWORD"))
    },
    runtime: {
      debug: asBoolean(configOrEnv(runtime.debug, env, "RUNTIME_DEBUG"), false),
      sendEmpty: asBoolean(runtime.sendEmpty, false)
    }
  };
}

export function loadAppConfig(env: Env = process.env, explicitConfigText?: string): AppConfig {
  const configText = explicitConfigText ?? (env.APP_CONFIG?.trim() ? env.APP_CONFIG : undefined) ?? readLocalConfig();

  if (configText === undefined) {
    throw new Error("Missing app config. Set APP_CONFIG or provide config/app.jsonc or config/app.json.");
  }

  return normalizeAppConfig(asRecord(resolveConfigReferences(parseAppConfigJson(configText), env)), env);
}
