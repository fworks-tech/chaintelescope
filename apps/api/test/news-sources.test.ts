import { describe, expect, it } from "vitest";
import { approvedNewsSourceFeedUrls } from "@chaintelescope/shared";

const SEC_FEED = "https://www.sec.gov/news/pressreleases.rss";
const FEDERAL_REGISTER_FEED =
  "https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=cryptocurrency&order=newest&per_page=20";

describe("approvedNewsSourceFeedUrls", () => {
  it("returns only enabled sources with approved rights", () => {
    expect(
      approvedNewsSourceFeedUrls(new Date("2026-11-24T23:59:59.000Z")),
    ).toEqual([SEC_FEED, FEDERAL_REGISTER_FEED]);
  });

  it("excludes a source on its exclusive UTC expiry date", () => {
    expect(
      approvedNewsSourceFeedUrls(new Date("2027-02-22T00:00:00.000Z")),
    ).toEqual([]);
  });

  it("includes a source through the day before expiry", () => {
    // Federal Register lapses 2027-02-08 (staggered ahead of SEC), so only
    // SEC remains on the day before its own expiry.
    expect(
      approvedNewsSourceFeedUrls(new Date("2027-02-21T23:59:59.000Z")),
    ).toEqual([SEC_FEED]);
    expect(
      approvedNewsSourceFeedUrls(new Date("2027-02-07T23:59:59.000Z")),
    ).toEqual([SEC_FEED, FEDERAL_REGISTER_FEED]);
  });
});
