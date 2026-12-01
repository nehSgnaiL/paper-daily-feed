import type { AppConfig, SummaryConfig } from "./app-config.js";
import type { DeliveryHistorySession } from "./delivery-history.js";
import { fetchDailyRomance, type DailyRomance } from "./daily-romance.js";
import { PERSONAL_EDITION_TITLE, renderEmail, renderPersonalEditionEmail, sendEmail } from "./email.js";
import { createOpenAIEditorialSummarizer, type EditorialDigest } from "./summary.js";
import type { InterestClusterSummary, RecommendedPaper } from "./types.js";

type Env = Record<string, string | undefined>;

type DeliveryMode = "run" | "preview-email";
type EmailDeliveryConfig = Pick<AppConfig, "delivery" | "runtime">;

export type RecommendationDeliveryResult = {
  recommendationCount: number;
  html: string;
  sent: boolean;
  deliveryDetails: string;
};

export type RecommendationDeliveryDependencies = {
  sendEmail: typeof sendEmail;
  fetchDailyRomance?: typeof fetchDailyRomance;
};

const defaultDependencies: RecommendationDeliveryDependencies = { sendEmail };

function describeDelivery(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const delivery = result as { messageId?: unknown; accepted?: unknown };
  const details: string[] = [];
  if (typeof delivery.messageId === "string" && delivery.messageId.length > 0) {
    details.push(`message id ${delivery.messageId}`);
  }
  if (Array.isArray(delivery.accepted) && delivery.accepted.length > 0) {
    details.push(`accepted by SMTP for ${delivery.accepted.join(", ")}`);
  }
  return details.length > 0 ? ` (${details.join("; ")})` : "";
}

function ordinalDay(day: number): string {
  if (day >= 11 && day <= 13) return `${day}th`;
  if (day % 10 === 1) return `${day}st`;
  if (day % 10 === 2) return `${day}nd`;
  if (day % 10 === 3) return `${day}rd`;
  return `${day}th`;
}

function formatSubjectDate(date: Date): string {
  return `${ordinalDay(date.getUTCDate())} ${date.toLocaleString("en-US", {
    month: "long",
    timeZone: "UTC"
  })} ${date.getUTCFullYear()}`;
}

function selectedInterestClusters(recommendations: RecommendedPaper[]): InterestClusterSummary[] {
  const clusters = new Map<number, InterestClusterSummary>();
  for (const recommendation of recommendations) {
    const cluster = recommendation.interestCluster;
    if (!cluster || clusters.has(cluster.id)) continue;
    clusters.set(cluster.id, cluster);
  }
  return [...clusters.values()];
}

export async function generateEditorialDigest(
  recommendations: RecommendedPaper[],
  config: SummaryConfig
): Promise<EditorialDigest | null> {
  if (config.enabled && config.apiKey.trim() && recommendations.length > 0) {
    console.log(`Generating Today Brief and ${recommendations.length} paper TLDRs...`);
    try {
      const digest = await createOpenAIEditorialSummarizer(config)(
        recommendations,
        selectedInterestClusters(recommendations)
      );
      console.log(
        digest.todayBrief
          ? "Generated Today Brief and paper TLDRs."
          : "Generated paper TLDRs; Today Brief was unavailable."
      );
      return digest;
    } catch (error) {
      console.log(
        `[summary] generation failed; using abstract excerpts: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return null;
    }
  }

  console.log("Skipping LLM summaries; using abstract excerpts.");
  return null;
}

export function renderRecommendationEmail(
  recommendations: RecommendedPaper[],
  romance: DailyRomance | null = null,
  digest: EditorialDigest | null = null,
  now = new Date()
): string {
  console.log("Rendering email HTML...");
  const html = renderEmail(recommendations, romance, digest, now);
  console.log("Rendered email HTML.");
  return html;
}

function loadDailyRomance(config: AppConfig["dailyRomance"], dependencies: RecommendationDeliveryDependencies) {
  return config.enabled ? (dependencies.fetchDailyRomance ?? fetchDailyRomance)() : null;
}

async function deliverRenderedEmail(
  html: string,
  subject: string,
  label: string,
  mode: DeliveryMode,
  config: EmailDeliveryConfig,
  dependencies: RecommendationDeliveryDependencies
): Promise<Pick<RecommendationDeliveryResult, "sent" | "deliveryDetails">> {
  if (mode === "preview-email" || config.runtime.debug) {
    if (config.runtime.debug && mode === "run") {
      console.log(`Debug mode enabled. Skipping email send for ${label}.`);
    }
    console.log(html);
    return { sent: false, deliveryDetails: "" };
  }

  console.log(`Sending ${label} via SMTP...`);
  const delivery = await dependencies.sendEmail(config.delivery, html, subject);
  const deliveryDetails = describeDelivery(delivery);
  console.log(`Sent ${label}${deliveryDetails}.`);
  return { sent: true, deliveryDetails };
}

export async function deliverPersonalEdition(
  mode: DeliveryMode,
  config: EmailDeliveryConfig & Pick<AppConfig, "dailyRomance">,
  now = new Date(),
  dependencies: RecommendationDeliveryDependencies = defaultDependencies
): Promise<RecommendationDeliveryResult> {
  const romance = await loadDailyRomance(config.dailyRomance, dependencies);
  const html = renderPersonalEditionEmail(romance, now);
  const subject = `${PERSONAL_EDITION_TITLE} · ${formatSubjectDate(now)}`;
  const delivery = await deliverRenderedEmail(html, subject, "the personal edition", mode, config, dependencies);
  return { recommendationCount: 0, html, ...delivery };
}

export async function deliverRecommendations(
  recommendations: RecommendedPaper[],
  mode: DeliveryMode,
  config: Pick<AppConfig, "summary" | "dailyRomance" | "delivery" | "runtime">,
  deliveryHistory: DeliveryHistorySession,
  env: Env = process.env,
  now = new Date(),
  dependencies: RecommendationDeliveryDependencies = defaultDependencies
): Promise<RecommendationDeliveryResult> {
  if (recommendations.length === 0 && !config.runtime.sendEmpty && mode === "run") {
    console.log("No recommended papers above threshold. Skipping email.");
    return { recommendationCount: 0, html: "", sent: false, deliveryDetails: "" };
  }

  const digest = await generateEditorialDigest(recommendations, config.summary);
  const romance = await loadDailyRomance(config.dailyRomance, dependencies);
  const html = renderRecommendationEmail(recommendations, romance, digest, now);
  const delivery = await deliverRenderedEmail(
    html,
    `Paper feed for ${formatSubjectDate(now)}`,
    `${recommendations.length} recommendations`,
    mode,
    config,
    dependencies
  );
  if (delivery.sent && recommendations.length > 0) {
    deliveryHistory.confirmSuccessfulDelivery(recommendations, now);
  }
  return {
    recommendationCount: recommendations.length,
    html,
    ...delivery
  };
}
