import { describe, expect, it } from "vitest";
import {
  canonicalMemberSetKey,
  type DvBaselineConfig,
  type DvReportJson,
  evaluateDvRatchet,
  isProductionMember,
  normalizeMemberSignature,
  parseFlagValue,
} from "../../scripts/check-dv-ratchet.ts";

const SAMPLE_BASELINE: DvBaselineConfig = {
  version: 1,
  highScoreThreshold: 0.7,
  scoreTolerance: 0.02,
  minTotalForks: 1,
  maxProductionForks: 2,
  maxHighRiskProductionForks: 1,
  maxSamenameProductionForks: 1,
  allowedHighRiskForks: [
    {
      key: "k_samename_1",
      maxScore: 1.0,
      layers: ["samename"],
      members: [
        "src/adapters/codecs/html-clipboard-codec.ts::TextNode",
        "src/l0-model/types.ts::TextNode",
      ],
      note: "known alias",
    },
  ],
};

describe("dv semantic clone baseline ratchet", () => {
  it("normalizes volatile line ranges while preserving file path and symbol name", () => {
    expect(normalizeMemberSignature("src/l0-model/types.ts:104-109:TextNode")).toBe(
      "src/l0-model/types.ts::TextNode",
    );
    expect(isProductionMember("src/l0-model/types.ts:1-2:Foo")).toBe(true);
    expect(isProductionMember("host/mount-editor.ts:1-2:Foo")).toBe(true);
    expect(isProductionMember("workbench/App.tsx:1-2:App")).toBe(true);
    expect(isProductionMember("tests/unit/foo.test.ts:1-2:helper")).toBe(false);
    expect(isProductionMember("e2e/foo.spec.ts:1-2:helper")).toBe(false);
    expect(isProductionMember("scripts/gate.ts:1-2:main")).toBe(false);
    expect(canonicalMemberSetKey(["src/b.ts:10-20:Beta", "src/a.ts:1-5:Alpha"])).toBe(
      "src/a.ts::Alpha|src/b.ts::Beta",
    );
  });

  it("passes when production forks stay within baseline and line numbers shift", () => {
    const report: DvReportJson = {
      forks: [
        {
          cid: "c001",
          key: "k_samename_1",
          score: 1.0,
          layers: ["samename"],
          members: [
            "src/adapters/codecs/html-clipboard-codec.ts:45-45:TextNode",
            "src/l0-model/types.ts:210-218:TextNode",
          ],
        },
        {
          cid: "c002",
          key: "k_low_1",
          score: 0.52,
          layers: ["fieldset"],
          members: ["src/l5-step/steps.ts:1-10:a", "src/l5-step/steps.ts:20-30:b"],
        },
        // Pure test/script fork or single-prod + script literal overlap must not count as a production clone
        {
          cid: "c003",
          key: "k_test_only",
          score: 1.0,
          layers: ["samename"],
          members: ["tests/unit/a.test.ts:1-5:helper", "e2e/b.spec.ts:1-5:helper"],
        },
        {
          cid: "c004",
          key: "k_single_prod_plus_script",
          score: 0.4,
          layers: ["fieldset"],
          members: [
            "scripts/gate.ts:10-20:runGate",
            "workbench/templates.ts:10-20:buildTemplatePreset",
          ],
        },
      ],
    };

    const summary = evaluateDvRatchet(report, SAMPLE_BASELINE);
    expect(summary.ok).toBe(true);
    expect(summary.violations).toEqual([]);
    expect(summary.productionForks).toBe(2);
    expect(summary.highRiskProductionForks).toBe(1);
    expect(summary.samenameProductionForks).toBe(1);
  });

  it("blocks empty or corrupt dv reports so a broken scan cannot silently pass", () => {
    const summary = evaluateDvRatchet({ forks: [] }, SAMPLE_BASELINE);
    expect(summary.ok).toBe(false);
    expect(summary.violations.map((v) => v.rule)).toContain("empty-or-corrupt-report");
  });

  it("blocks unbaselined new high-risk production forks even when total count stays within cap", () => {
    const report: DvReportJson = {
      forks: [
        {
          cid: "c099",
          key: "k_brand_new_clone",
          score: 0.88,
          layers: ["fieldset"],
          members: [
            "src/l3-commands/commands.ts:10-40:dupRuleA",
            "host/mount-editor.ts:10-40:dupRuleB",
          ],
        },
      ],
    };

    const summary = evaluateDvRatchet(report, SAMPLE_BASELINE);
    expect(summary.ok).toBe(false);
    expect(summary.violations.some((v) => v.rule === "unbaselined-high-risk-fork")).toBe(true);
  });

  it("blocks member expansion on a baselined high-risk fork", () => {
    const report: DvReportJson = {
      forks: [
        {
          cid: "c001",
          key: "k_samename_1",
          score: 1.0,
          layers: ["samename"],
          members: [
            "src/adapters/codecs/html-clipboard-codec.ts:30-30:TextNode",
            "src/l0-model/types.ts:104-109:TextNode",
            "host/page-painter.ts:12-18:TextNode",
          ],
        },
      ],
    };

    const summary = evaluateDvRatchet(report, SAMPLE_BASELINE);
    expect(summary.ok).toBe(false);
    expect(summary.violations.some((v) => v.rule === "unbaselined-high-risk-fork")).toBe(true);
  });

  it("blocks production fork count regression and samename fork regression", () => {
    const report: DvReportJson = {
      forks: [
        {
          cid: "c001",
          key: "k_samename_1",
          score: 1.0,
          layers: ["samename"],
          members: [
            "src/adapters/codecs/html-clipboard-codec.ts:30-30:TextNode",
            "src/l0-model/types.ts:104-109:TextNode",
          ],
        },
        {
          cid: "c002",
          key: "k_samename_2",
          score: 1.0,
          layers: ["samename"],
          members: ["src/l1-input/a.ts:1-5:dupFn", "src/l2-selection/b.ts:1-5:dupFn"],
        },
        {
          cid: "c003",
          key: "k_low_extra",
          score: 0.45,
          layers: ["fieldset"],
          members: ["src/l8-layout/a.ts:1-9:x", "src/l8-layout/b.ts:1-9:y"],
        },
      ],
    };

    const summary = evaluateDvRatchet(report, SAMPLE_BASELINE);
    expect(summary.ok).toBe(false);
    const rules = summary.violations.map((v) => v.rule);
    expect(rules).toContain("production-fork-count-regression");
    expect(rules).toContain("high-risk-fork-count-regression");
    expect(rules).toContain("samename-fork-count-regression");
    expect(rules).toContain("unbaselined-high-risk-fork");
  });

  it("fails fast when CLI flags are missing values", () => {
    expect(parseFlagValue(["--report", "out.json"], "--report")).toBe("out.json");
    expect(parseFlagValue([], "--report")).toBeUndefined();
    expect(() => parseFlagValue(["--report"], "--report")).toThrow(/Missing required value/);
    expect(() => parseFlagValue(["--report", "--baseline", "b.json"], "--report")).toThrow(
      /Missing required value/,
    );
  });

  it("emits tightenHints when production forks drop below baseline", () => {
    const report: DvReportJson = {
      forks: [
        {
          cid: "c001",
          key: "k_low_only",
          score: 0.45,
          layers: ["fieldset"],
          members: ["src/l5-step/steps.ts:1-10:a", "src/l5-step/steps.ts:20-30:b"],
        },
      ],
    };

    const summary = evaluateDvRatchet(report, SAMPLE_BASELINE);
    expect(summary.ok).toBe(true);
    expect(summary.tightenHints.length).toBeGreaterThan(0);
  });
});
