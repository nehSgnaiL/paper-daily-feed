import { beforeEach, describe, expect, it, mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppConfig } from "../src/app-config.js";
import { openDeliveryHistory } from "../src/delivery-history.js";
import { fetchCrossrefWork } from "../src/crossref.js";
import { enrichFeedPaperMetadata, enrichRecommendationAbstracts } from "../src/paper-metadata.js";
import { normalizeFeedItem } from "../src/rss.js";
import { runDailyFeed, type DailyFeedDependencies } from "../src/daily-feed.js";
import type { FeedPaper, InterestDocument, RecommendedPaper } from "../src/types.js";

const corpusMock = {
  buildInterestCorpus: mock()
};
const feedMock = {
  fetchRecentFeedPapers: mock()
};
const matchingMock = {
  rankPapers: mock(),
  resolveMatchingProvider: mock(() => ({
    active: "api",
    model: "text-embedding-test",
    label: "API embeddings"
  }))
};
const metadataEnrichmentMock = {
  enrichFeedPaperMetadata: mock(),
  enrichRecommendationAbstracts: mock()
};
const metadataRepairMock = {
  repairRecommendationMetadata: mock()
};
const emailMock = {
  sendEmail: mock(),
  fetchDailyRomance: mock<NonNullable<DailyFeedDependencies["delivery"]["fetchDailyRomance"]>>(async () => null)
};
const historySessionMock = {
  filterUndeliveredPapers: mock(),
  confirmSuccessfulDelivery: mock()
};
const historyMock = {
  openDeliveryHistory: mock(() => historySessionMock)
};

const dependencies = {
  ...corpusMock,
  ...feedMock,
  ...matchingMock,
  ...metadataEnrichmentMock,
  ...metadataRepairMock,
  ...historyMock,
  delivery: emailMock
} as unknown as DailyFeedDependencies;

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    interests: {
      profile: {
        enabled: true,
        summary: "urban mobility",
        topics: [],
        methods: [],
        favoriteJournals: [],
        avoidTopics: [],
        referencePapers: []
      },
      zotero: {
        enabled: false,
        userId: "",
        apiKey: "",
        libraryType: "user",
        includeCollections: [],
        excludeCollections: []
      }
    },
    feeds: {
      catalogSelections: ["Nature"],
      customRss: []
    },
    matching: {
      provider: "api",
      api: {
        baseUrl: "https://example.test/v1",
        model: "text-embedding-test",
        apiKey: "embedding-key",
        batchSize: 2
      },
      local: {
        model: "local-embedding-test",
        batchSize: 2
      },
      paperLimit: 10,
      maxPaperAgeDays: 90,
      minScore: 0.35,
      clusterSimilarityThreshold: 0.7,
      avoidPenaltyWeight: 0.35
    },
    metadataRepair: {
      enabled: false,
      model: "onnx-community/bert-base-NER-ONNX",
      timeoutMs: 300000
    },
    metadataEnrichment: {
      enabled: true,
      crossref: {
        enabled: true,
        mailto: ""
      }
    },
    summary: {
      enabled: false,
      baseUrl: "https://example.test/v1",
      model: "summary-test",
      apiKey: "",
      language: "English",
      maxTokens: 1024
    },
    dailyRomance: {
      enabled: true
    },
    personalEdition: {
      enabled: false,
      probability: 0.05
    },
    delivery: {
      mode: "smtp",
      from: "sender@example.test",
      to: "receiver@example.test",
      smtpHost: "smtp.example.test",
      smtpPort: 465,
      smtpPassword: "smtp-secret"
    },
    runtime: {
      debug: false,
      sendEmpty: false
    },
    ...overrides
  };
}

function paper(title: string): FeedPaper {
  return {
    journal: "Nature",
    title,
    abstract: "Abstract",
    url: `https://example.test/${title}`,
    publishedAt: new Date("2026-05-11T00:00:00Z")
  };
}

function recommended(title: string): RecommendedPaper {
  return {
    ...paper(title),
    score: 0.8,
    matchContext: null
  };
}

const interest: InterestDocument = {
  source: "profile",
  title: "Profile",
  text: "Urban mobility",
  topics: ["urban mobility"]
};

describe("runDailyFeed delivery history", () => {
  beforeEach(() => {
    mock.clearAllMocks();
    historySessionMock.filterUndeliveredPapers.mockImplementation((papers: FeedPaper[]) =>
      papers.filter((paper) => paper.title !== "Delivered")
    );
    corpusMock.buildInterestCorpus.mockResolvedValue([interest]);
    feedMock.fetchRecentFeedPapers.mockResolvedValue([paper("Delivered"), paper("Fresh")]);
    metadataEnrichmentMock.enrichFeedPaperMetadata.mockImplementation(async (papers) =>
      papers.map((candidate: FeedPaper) => ({ ...candidate, abstract: `Enriched ${candidate.abstract}` }))
    );
    matchingMock.rankPapers.mockResolvedValue([recommended("Fresh")]);
    metadataEnrichmentMock.enrichRecommendationAbstracts.mockImplementation(
      async (recommendations) => recommendations
    );
    metadataRepairMock.repairRecommendationMetadata.mockImplementation(async (recommendations) => recommendations);
    emailMock.sendEmail.mockResolvedValue({ messageId: "message-id" });
    emailMock.fetchDailyRomance.mockResolvedValue(null);
  });

  it("sends a personal edition with Daily Romance and skips paper processing and history", async () => {
    emailMock.fetchDailyRomance.mockResolvedValue({
      text: "Let this day be yours.",
      author: "Example Author",
      sourceTitle: "",
      sourceName: "Example",
      sourceUrl: "https://example.test/quote"
    });

    const result = await runDailyFeed(
      "run",
      {},
      config({ personalEdition: { enabled: true, probability: 1 } }),
      dependencies
    );

    expect(result.sent).toBe(true);
    expect(result.recommendationCount).toBe(0);
    expect(result.html).toContain("Time for something else");
    expect(result.html).toContain("Let this day be yours.");
    expect(result.html).not.toContain('class="paper-card');
    expect(result.html).not.toContain("No recommended papers today");
    expect(emailMock.sendEmail).toHaveBeenCalledTimes(1);
    expect(emailMock.sendEmail.mock.calls[0]?.[2]).toMatch(/^Time for something else · /);
    expect(corpusMock.buildInterestCorpus).not.toHaveBeenCalled();
    expect(feedMock.fetchRecentFeedPapers).not.toHaveBeenCalled();
    expect(matchingMock.rankPapers).not.toHaveBeenCalled();
    expect(historyMock.openDeliveryHistory).not.toHaveBeenCalled();
  });

  it("previews a personal edition without sending when Daily Romance is disabled", async () => {
    const result = await runDailyFeed(
      "preview-email",
      {},
      config({
        personalEdition: { enabled: true, probability: 1 },
        dailyRomance: { enabled: false }
      }),
      dependencies
    );

    expect(result.html).toContain("Time for something else");
    expect(result.sent).toBe(false);
    expect(emailMock.fetchDailyRomance).not.toHaveBeenCalled();
    expect(emailMock.sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    { enabled: true, probability: 0 },
    { enabled: false, probability: 1 }
  ])("runs the normal paper feed when the personal edition is off (%j)", async (personalEdition) => {
    const result = await runDailyFeed(
      "run",
      {},
      config({ personalEdition }),
      dependencies
    );

    expect(result.recommendationCount).toBe(1);
    expect(result.html).not.toContain("Time for something else");
  });

  it("filters delivered papers before ranking and saves history after successful delivery", async () => {
    const result = await runDailyFeed("run", {}, config(), dependencies);

    expect(historyMock.openDeliveryHistory).toHaveBeenCalledWith({ env: {} });
    expect(historySessionMock.filterUndeliveredPapers).toHaveBeenCalledWith([
      paper("Delivered"),
      paper("Fresh")
    ]);
    expect(metadataEnrichmentMock.enrichFeedPaperMetadata).toHaveBeenCalledWith(
      [paper("Fresh")],
      config().metadataEnrichment
    );
    expect(matchingMock.rankPapers).toHaveBeenCalledWith(
      config().matching,
      [{ ...paper("Fresh"), abstract: "Enriched Abstract" }],
      [interest],
      {}
    );
    expect(metadataEnrichmentMock.enrichRecommendationAbstracts).toHaveBeenCalledWith(
      [recommended("Fresh")],
      config().metadataEnrichment
    );
    expect(metadataRepairMock.repairRecommendationMetadata).toHaveBeenCalledWith(
      [recommended("Fresh")],
      config().metadataRepair
    );
    expect(emailMock.sendEmail).toHaveBeenCalledWith(
      config().delivery,
      expect.any(String),
      expect.stringMatching(/^Paper feed for \d{1,2}(?:st|nd|rd|th) [A-Z][a-z]+ \d{4}$/)
    );
    expect(historySessionMock.confirmSuccessfulDelivery).toHaveBeenCalledWith(
      [recommended("Fresh")],
      expect.any(Date)
    );
    expect(result.sent).toBe(true);
  });

  it("does not save history for preview or debug runs", async () => {
    await runDailyFeed("preview-email", {}, config(), dependencies);
    await runDailyFeed("run", {}, config({ runtime: { debug: true, sendEmpty: false } }), dependencies);

    expect(historySessionMock.filterUndeliveredPapers).toHaveBeenCalledTimes(6);
    expect(historySessionMock.confirmSuccessfulDelivery).not.toHaveBeenCalled();
  });

  it("does not save history when delivery fails", async () => {
    emailMock.sendEmail.mockRejectedValue(new Error("smtp down"));

    await expect(runDailyFeed("run", {}, config(), dependencies)).rejects.toThrow("smtp down");

    expect(historySessionMock.confirmSuccessfulDelivery).not.toHaveBeenCalled();
  });

  for (const enrichmentStage of ["feed", "selected"] as const) {
    it(`does not resend a paper whose title changed during ${enrichmentStage} enrichment`, async () => {
      const directory = mkdtempSync(join(tmpdir(), "feed-repeat-"));
      try {
        const doi = "10.1080/02723638.2026.2706843";
        const rawTitle = "Re-reading\n <i>Hustle Urbanism</i>\n with others";
        const rss = normalizeFeedItem("Urban Geography", {
          title: rawTitle,
          link: `https://www.tandfonline.com/doi/full/${doi}`
        })!;
        const fetchCrossref = async () => fetchCrossrefWork(doi, {
          fetcher: async () => Response.json({ message: { DOI: doi, title: [rawTitle] } })
        });
        const localDependencies: DailyFeedDependencies = {
          ...dependencies,
          openDeliveryHistory: () => openDeliveryHistory({ path: join(directory, "history.json"), env: {} }),
          fetchRecentFeedPapers: async () => [rss],
          enrichFeedPaperMetadata: enrichmentStage === "feed"
            ? (papers, settings) => enrichFeedPaperMetadata(papers, settings, { fetchCrossref })
            : async (papers) => papers,
          rankPapers: async (_settings, papers) => papers.map((paper) => ({ ...paper, score: 0.8, matchContext: null })),
          enrichRecommendationAbstracts: (papers, settings) => enrichRecommendationAbstracts(papers, settings, { fetchCrossref })
        };

        expect((await runDailyFeed("run", {}, config(), localDependencies)).sent).toBe(true);
        const nextDay = await runDailyFeed("run", {}, config(), localDependencies);
        expect(nextDay.recommendationCount).toBe(0);
        expect(nextDay.sent).toBe(false);
        expect(emailMock.sendEmail).toHaveBeenCalledTimes(1);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });
  }

  it("reports possible delivery when Delivery History persistence fails after SMTP success", async () => {
    historySessionMock.confirmSuccessfulDelivery.mockImplementation(() => {
      throw new Error("Delivery may have succeeded, but Delivery History could not be saved: disk full");
    });

    await expect(runDailyFeed("run", {}, config(), dependencies)).rejects.toThrow(
      "Delivery may have succeeded, but Delivery History could not be saved"
    );

    expect(emailMock.sendEmail).toHaveBeenCalledTimes(1);
  });
});
