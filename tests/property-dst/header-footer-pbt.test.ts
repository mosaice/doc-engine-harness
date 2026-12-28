import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createAtom,
  createDocument,
  createParagraph,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  extractPlainText,
  type ParagraphNode,
  type SectionProps,
} from "../../src/l0-model/index.ts";
import { HeaderFooterSubflowSessionManager } from "../../src/l1-input/subflow-session.ts";
import {
  extractSectionPropsList,
  type HeaderFooterCatalog,
  type HeaderFooterSlotKey,
  hitTestHeaderFooterPoint,
  layoutPageHeaderFooterBands,
  resolveEffectiveSubflow,
  type SectionHeaderFooterDef,
  type SubflowKind,
} from "../../src/l8-layout/header-footer.ts";
import { layoutDocument } from "../../src/l8-layout/index.ts";

const SLOT_KEYS: readonly HeaderFooterSlotKey[] = [
  "header:default",
  "header:first",
  "header:even",
  "footer:default",
  "footer:first",
  "footer:even",
];

const slotDocArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .map((txt) => createDocument([createParagraph([createText(txt)])]));

const sectionDefArb: fc.Arbitrary<SectionHeaderFooterDef> = fc.record({
  differentFirstPage: fc.boolean(),
  linkToPrevious: fc.dictionary(fc.constantFrom(...SLOT_KEYS), fc.boolean()),
  slots: fc.dictionary(fc.constantFrom(...SLOT_KEYS), slotDocArb),
});

const catalogArb = fc
  .record({
    oddAndEvenPages: fc.boolean(),
    sections: fc.array(sectionDefArb, { minLength: 1, maxLength: 5 }),
    pageNumberStarts: fc.array(fc.option(fc.integer({ min: 1, max: 10 }), { nil: undefined }), {
      minLength: 5,
      maxLength: 5,
    }),
  })
  .map(({ oddAndEvenPages, sections, pageNumberStarts }) => {
    const sectionPropsList: SectionProps[] = sections.map((_, idx) => ({
      ...DEFAULT_SECTION_PROPS,
      pageHeight: 240,
      marginTop: 56,
      marginBottom: 56,
      headerText: `H_sec${idx}`,
      footerText: `F_sec${idx}`,
      ...(pageNumberStarts[idx] !== undefined ? { pageNumberStart: pageNumberStarts[idx] } : {}),
    }));

    const catalog: HeaderFooterCatalog = { oddAndEvenPages, sections };
    return { catalog, sectionPropsList };
  });

function buildMultiSectionDoc(sectionPropsList: readonly SectionProps[]): DocumentNode {
  const blocks: ParagraphNode[] = [];
  for (let s = 0; s < sectionPropsList.length; s += 1) {
    const isLast = s === sectionPropsList.length - 1;
    blocks.push(
      createParagraph(
        [createText(`Body Section ${s}`)],
        isLast ? {} : { sectionProps: sectionPropsList[s]! },
      ),
    );
  }
  return createDocument(blocks, {
    sectionProps: sectionPropsList[sectionPropsList.length - 1] ?? DEFAULT_SECTION_PROPS,
  });
}

describe("Header/Footer Subflows Property-Based Tests (DST)", () => {
  it("inheritance resolution always terminates within section bounds, never underflows, and never mutates catalog", async () => {
    await fc.assert(
      fc.property(
        catalogArb,
        fc.nat({ max: 4 }),
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1, max: 20 }),
        fc.constantFrom<SubflowKind>("header", "footer"),
        ({ catalog, sectionPropsList }, rawSecIdx, pageOffset, displayPage, kind) => {
          const sectionIndex = rawSecIdx % catalog.sections.length;
          const snapshotBefore = JSON.stringify(catalog);

          const resolved = resolveEffectiveSubflow(
            catalog,
            sectionPropsList,
            sectionIndex,
            pageOffset,
            displayPage,
            kind,
          );

          expect(resolved.ownerSectionIndex).toBeGreaterThanOrEqual(0);
          expect(resolved.ownerSectionIndex).toBeLessThanOrEqual(sectionIndex);
          expect(resolved.ownerSectionIndex).toBeLessThan(catalog.sections.length);
          expect(resolved.inherited).toBe(resolved.ownerSectionIndex !== sectionIndex);
          expect(resolved.kind).toBe(kind);
          expect(resolved.subflowDoc.children.length).toBeGreaterThanOrEqual(1);
          expect(JSON.stringify(catalog)).toBe(snapshotBefore);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("detaching linkToPrevious preserves current rendered text while isolating subsequent edits from upstream sections", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 5 }),
        fc.string({ minLength: 1, maxLength: 10 }),
        fc.string({ minLength: 1, maxLength: 8 }),
        (numSections, baseText, suffix) => {
          const sectionPropsList: SectionProps[] = Array.from({ length: numSections }, (_, i) => ({
            ...DEFAULT_SECTION_PROPS,
            pageHeight: 240,
            marginTop: 56,
            marginBottom: 56,
            headerText: `Fallback ${i}`,
          }));
          const bodyDoc = buildMultiSectionDoc(sectionPropsList);

          const sections: SectionHeaderFooterDef[] = [
            {
              slots: {
                "header:default": createDocument([createParagraph([createText(baseText)])]),
              },
            },
            ...Array.from({ length: numSections - 1 }, () => ({
              linkToPrevious: { "header:default": true } as const,
            })),
          ];

          const mgr = new HeaderFooterSubflowSessionManager(bodyDoc, {
            oddAndEvenPages: false,
            sections,
          });
          const targetSec = numSections - 1;
          const targetPageIdx = mgr
            .getHostLayout()
            .pages.findIndex((p) => p.sectionIndex === targetSec);
          expect(targetPageIdx).toBeGreaterThanOrEqual(0);

          const beforeDetachText = mgr.layoutPageBands(targetPageIdx).header.renderedText;
          const upstreamBeforeText = mgr.layoutPageBands(0).header.renderedText;
          expect(beforeDetachText).toBe(baseText);
          expect(upstreamBeforeText).toBe(baseText);

          // Detach targetSec from previous
          mgr.setLinkToPrevious(targetSec, "header:default", false);
          expect(mgr.layoutPageBands(targetPageIdx).header.renderedText).toBe(beforeDetachText);

          // Edit targetSec header and verify upstream section 0 is completely isolated
          const openRes = mgr.openSubflowSession(targetPageIdx, "header");
          expect(openRes.opened).toBe(true);
          if (!openRes.opened) return;
          expect(openRes.session.ownerSectionIndex).toBe(targetSec);
          expect(openRes.session.inherited).toBe(false);

          const endPos = 1 + baseText.length;
          mgr.setSubflowSelection({ kind: "text", anchor: endPos, head: endPos });
          const edit = mgr.dispatchSubflowCommand("insert_text", { text: suffix });
          expect(edit.status).toBe("executed");
          mgr.closeSubflowSession("double_click_body");

          expect(mgr.layoutPageBands(targetPageIdx).header.renderedText).toBe(baseText + suffix);
          expect(mgr.layoutPageBands(0).header.renderedText).toBe(upstreamBeforeText);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("dynamic {PAGE}/{NUMPAGES} fields in header/footer bands always honor ADR-06 bbox snap", async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 8 }),
        fc.constantFrom<"page_number" | "num_pages">("page_number", "num_pages"),
        fc.integer({ min: 1, max: 50 }),
        (prefix, fieldKind, totalPages) => {
          const bodyDoc = createDocument([createParagraph([createText("Body")])]);
          const layout = layoutDocument(bodyDoc);
          const page0 = layout.pages[0]!;
          const headerDoc = createDocument([
            createParagraph([
              ...(prefix.length > 0 ? [createText(prefix)] : []),
              createAtom(fieldKind),
            ]),
          ]);
          const catalog: HeaderFooterCatalog = {
            sections: [{ slots: { "header:default": headerDoc } }],
          };
          const sectionPropsList = extractSectionPropsList(bodyDoc);
          const resolvedHeader = resolveEffectiveSubflow(
            catalog,
            sectionPropsList,
            0,
            0,
            1,
            "header",
          );
          const resolvedFooter = resolveEffectiveSubflow(
            catalog,
            sectionPropsList,
            0,
            0,
            1,
            "footer",
          );

          const bands = layoutPageHeaderFooterBands(
            page0,
            resolvedHeader,
            resolvedFooter,
            totalPages,
          );
          const fieldFrag = bands.header.lines
            .flatMap((l) => l.fragments)
            .find((f) => f.isDynamicField);
          expect(fieldFrag).toBeDefined();

          const expectedFieldText = fieldKind === "page_number" ? "1" : String(totalPages);
          expect(fieldFrag!.text).toBe(expectedFieldText);
          expect(extractPlainText(headerDoc)).toContain(
            fieldKind === "page_number" ? "{PAGE}" : "{NUMPAGES}",
          );

          // Clicking inside dynamic field bbox snaps strictly to posFrom
          const insideHit = hitTestHeaderFooterPoint(
            bands.header,
            fieldFrag!.x + fieldFrag!.width / 2,
            fieldFrag!.y + 4,
          );
          expect(insideHit.hitDynamicField).toBe(true);
          expect(insideHit.pos).toBe(fieldFrag!.posFrom);

          // Clicking right of field snaps to posTo
          const afterHit = hitTestHeaderFooterPoint(
            bands.header,
            fieldFrag!.x + fieldFrag!.width + 15,
            fieldFrag!.y + 4,
          );
          expect(afterHit.hitDynamicField).toBe(false);
          expect(afterHit.pos).toBe(fieldFrag!.posTo);
        },
      ),
      { numRuns: 80 },
    );
  });
});
