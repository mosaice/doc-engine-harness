import {
  type AnnotationTable,
  createAtom,
  createDocument,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  DEFAULT_SECTION_PROPS,
  type DocumentNode,
  extractPlainText,
} from "../src/l0-model/index.ts";
import { DocumentEngineCoordinator } from "../src/l1-input/index.ts";
import { selectionComparisonKey } from "../src/l2-selection/index.ts";
import { AuthoritativeCollabServer } from "../src/l7-collab/index.ts";
import type { PageBox } from "../src/l8-layout/index.ts";
import { paintFormOfCaret } from "../src/l9-view/index.ts";

function buildShowcaseDocument(): { doc: DocumentNode; annotations: AnnotationTable } {
  const compactPageSection = {
    ...DEFAULT_SECTION_PROPS,
    pageWidth: 520,
    pageHeight: 340,
    marginTop: 42,
    marginBottom: 42,
    marginLeft: 44,
    marginRight: 44,
    headerText: "Section 1 · Architecture Harness",
    footerText: "Dual-Tree BreakToken Engine",
  };

  const blocks = [
    createParagraph(
      [
        createText("1. Hourglass Waist (L5): ", ["bold"]),
        createText("All 300+ commands reduce to 4 closed Steps. Page "),
        createAtom("page_number"),
        createText(" of "),
        createAtom("num_pages"),
        createText("."),
      ],
      {
        floatingObstacles: [{ id: "float_hero", width: 110, height: 48, offsetY: 4 }],
      },
    ),
    createParagraph([
      createText(
        "Click on the dynamic {PAGE} badge vs its trailing right whitespace to observe Case #09 geometry-first hit-testing!",
      ),
    ]),
    createParagraph([createText("Item A: Empty section carriers never consume list numbers.")], {
      listNumId: 1,
    }),
    // Empty section boundary carrier (`isBodySectionBoundaryCarrier === true`)
    createParagraph([], {
      listNumId: 1,
      sectionProps: { ...compactPageSection, sectionType: "continuous" },
    }),
    createParagraph([createText("Item B: Numbering continues at 2. across collapsed carrier.")], {
      listNumId: 1,
    }),
    createTable([
      createTableRow(
        [
          createTableCell([createParagraph([createText("Layer", ["bold"])])]),
          createTableCell([createParagraph([createText("Invariant / Seam", ["bold"])])]),
        ],
        { isHeader: true },
      ),
      createTableRow([
        createTableCell([createParagraph([createText("L2 Selection")])]),
        createTableCell([createParagraph([createText("commitSelectionWrite sole gate")])]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("L4 Seal")])]),
        createTableCell([
          createParagraph([createText("3-stage bounded post-fix + bookmark 4-step")]),
        ]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("L8 Layout")])]),
        createTableCell([
          createParagraph([createText("BreakToken split + PageBox === early-exit")]),
        ]),
      ]),
      createTableRow([
        createTableCell([createParagraph([createText("L7 Collab")])]),
        createTableCell([
          createParagraph([createText("Authoritative OT rebase + Selective Undo")]),
        ]),
      ]),
    ]),
    createParagraph([
      createText(
        "Trailing Page Paragraph: Edit paragraph 1 and watch trailing PageBox instances highlight GREEN (=== reference reused)!",
      ),
    ]),
  ];

  const doc = createDocument(blocks, { sectionProps: compactPageSection });
  const annotations: AnnotationTable = [
    {
      id: "bm_spine",
      kind: "bookmark",
      start: 1,
      end: 25,
      startAssoc: -1,
      endAssoc: -1,
    },
  ];
  return { doc, annotations };
}

let prevPagesSnapshot: readonly PageBox[] = [];
let engine: DocumentEngineCoordinator;

function showToast(msg: string, isInfo = false): void {
  const el = document.getElementById("toast-banner")!;
  el.textContent = msg;
  el.className = isInfo ? "toast-banner info" : "toast-banner";
}

function resetWithShowcase(): void {
  const { doc, annotations } = buildShowcaseDocument();
  prevPagesSnapshot = [];
  engine = new DocumentEngineCoordinator(doc, annotations, "client_A");
  renderAll();
  showToast(
    "Loaded multi-page showcase (Dynamic {PAGE}, Collapsed Section Carrier, Split Table, Floating Obstacle, Bookmark).",
    true,
  );
}

function renderCanvas(): void {
  const canvas = document.getElementById("doc-canvas") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const layout = engine.getLayout();
  const stack = engine.getPlacements();
  const state = engine.getState();

  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.ceil(stack.totalCanvasWidth * dpr);
  canvas.height = Math.ceil(stack.totalCanvasHeight * dpr);
  canvas.style.width = `${stack.totalCanvasWidth}px`;
  canvas.style.height = `${stack.totalCanvasHeight}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = "#0b0d13";
  ctx.fillRect(0, 0, stack.totalCanvasWidth, stack.totalCanvasHeight);

  const padX = 24;

  for (const pl of stack.placements) {
    const page = pl.page;
    const isReusedRef = prevPagesSnapshot.includes(page);
    const pageLeft = padX + (stack.totalCanvasWidth - padX * 2 - page.pageWidth) / 2;
    const cropTop = pl.canonicalVisibleBounds.cropTop;
    const visH = pl.canonicalVisibleBounds.visibleHeight;

    ctx.save();
    ctx.beginPath();
    ctx.rect(pageLeft, pl.displayOffsetY, page.pageWidth, visH);
    ctx.clip();

    // Paper background
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(pageLeft, pl.displayOffsetY, page.pageWidth, visH);

    // Page border (green glow if `PageBox ===` reused from previous layout!)
    ctx.strokeStyle = isReusedRef ? "#2ac769" : "#cfd5e2";
    ctx.lineWidth = isReusedRef ? 3 : 1;
    ctx.strokeRect(pageLeft + 0.5, pl.displayOffsetY + 0.5, page.pageWidth - 1, visH - 1);

    const toScreenY = (localY: number): number => pl.displayOffsetY + (localY - cropTop);

    // Header & Footer (hidden automatically in L9 `hidePageWhitespace` mode!)
    if (pl.showHeaderFooter) {
      ctx.fillStyle = "#7a8499";
      ctx.font = "11px -apple-system, sans-serif";
      ctx.fillText(
        `${page.headerText}  [Sec ${page.sectionIndex + 1}]`,
        pageLeft + page.marginLeft,
        toScreenY(24),
      );
      ctx.fillText(
        `${page.footerText}  ·  Page ${page.displayPageNumber}`,
        pageLeft + page.marginLeft,
        toScreenY(page.pageHeight - 18),
      );
      ctx.strokeStyle = "#eaedf3";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pageLeft + page.marginLeft, toScreenY(page.marginTop - 6));
      ctx.lineTo(pageLeft + page.pageWidth - page.marginRight, toScreenY(page.marginTop - 6));
      ctx.stroke();
    } else if (pl.pageIndex > 0) {
      // Seam indicator for hidden whitespace crop
      ctx.strokeStyle = "#9aa5bd";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pageLeft, pl.displayOffsetY + 0.5);
      ctx.lineTo(pageLeft + page.pageWidth, pl.displayOffsetY + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Floating obstacles
    for (const fl of page.floats) {
      const fy = toScreenY(fl.y);
      ctx.fillStyle = "rgba(79, 140, 255, 0.12)";
      ctx.strokeStyle = "#4f8cff";
      ctx.lineWidth = 1.2;
      ctx.fillRect(pageLeft + fl.x, fy, fl.width, fl.height);
      ctx.strokeRect(pageLeft + fl.x, fy, fl.width, fl.height);
      ctx.fillStyle = "#2b5fd9";
      ctx.font = "10px ui-monospace, monospace";
      ctx.fillText(`Float:${fl.id}`, pageLeft + fl.x + 6, fy + 18);
      ctx.fillText("(Warm-Start)", pageLeft + fl.x + 6, fy + 33);
    }

    // Lines & Inline fragments
    for (const line of page.lines) {
      const ly = toScreenY(line.y);

      if (line.isRepeatedTableHeader) {
        ctx.fillStyle = "#eef4ff";
        ctx.fillRect(pageLeft + line.x, ly - 2, line.width, line.height);
      }

      // Selection range highlight
      if (!state.selection.empty) {
        const overlapFrom = Math.max(line.posFrom, state.selection.from);
        const overlapTo = Math.min(line.posTo, state.selection.to);
        if (
          overlapTo > overlapFrom ||
          (state.selection.kind === "cell" &&
            overlapFrom === overlapTo &&
            overlapFrom >= state.selection.from &&
            overlapTo <= state.selection.to)
        ) {
          ctx.fillStyle = "rgba(79, 140, 255, 0.22)";
          ctx.fillRect(pageLeft + line.x, ly, line.width, line.height - 2);
        }
      }

      if (line.listMarkerText) {
        ctx.fillStyle = "#394150";
        ctx.font = "600 13px -apple-system, sans-serif";
        ctx.fillText(line.listMarkerText, pageLeft + line.x, ly + 16);
      }

      // Draw subtle cell border if line belongs to a table
      if (line.blockId.startsWith("tbl")) {
        ctx.strokeStyle = "#d8dee9";
        ctx.lineWidth = 1;
        ctx.strokeRect(pageLeft + line.x, ly - 2, line.width, line.height + 2);
      }

      for (const frag of line.fragments) {
        const fx = pageLeft + frag.x;
        const fy = toScreenY(frag.y);
        if (frag.isDynamicField) {
          ctx.fillStyle = "#fff3d6";
          ctx.strokeStyle = "#e09b27";
          ctx.lineWidth = 1;
          ctx.fillRect(fx, fy + 2, frag.width - 2, frag.height - 6);
          ctx.strokeRect(fx, fy + 2, frag.width - 2, frag.height - 6);
        }
        ctx.fillStyle = frag.isDynamicField ? "#9c5700" : "#1a1f2c";
        const weight = frag.marks.includes("bold") ? "700" : "400";
        ctx.font = `${weight} 13px "SF Mono", ui-monospace, monospace`;
        ctx.fillText(frag.text, fx + (frag.isDynamicField ? 4 : 0), fy + 16);
      }
    }

    ctx.restore();
  }

  // Paint projected caret via L9 `paintFormOfCaret`
  const caret = paintFormOfCaret(
    layout,
    stack,
    state.selection.head,
    state.selection.affinity,
    padX,
  );
  ctx.fillStyle = caret.isProjectedCollapsedCarrier ? "#f5a623" : "#e03131";
  ctx.fillRect(caret.screenX, caret.screenY + 2, 2, caret.height - 4);

  document.getElementById("caret-readout")!.textContent =
    `Caret pos=${state.selection.head} (page ${caret.pageIndex + 1}, x=${Math.round(caret.screenX)}, y=${Math.round(caret.screenY)}${caret.isProjectedCollapsedCarrier ? " · Projected Collapsed Carrier" : ""})`;
}

function renderInspectorAndToolbar(): void {
  const state = engine.getState();
  const layout = engine.getLayout();
  const diag = layout.diagnostics;
  const placements = engine.getPlacements();
  const toolbarVm = engine.getToolbarViewModel();
  const cmdSnap = engine.getCommandStates();

  // 1. Toolbar projected strictly from L9 `getToolbarViewModel()`
  const strip = document.getElementById("toolbar-strip")!;
  strip.innerHTML = "";

  for (const btnVm of toolbarVm) {
    const btn = document.createElement("button");
    btn.textContent = btnVm.label;
    btn.disabled = btnVm.disabled;
    btn.title = btnVm.tooltipZh;
    if (btnVm.pressed) btn.classList.add("active");
    btn.addEventListener("click", () => {
      prevPagesSnapshot = engine.getLayout().pages;
      const params =
        btnVm.id === "insert_text"
          ? { text: "⚡" }
          : btnVm.id === "insert_section_break"
            ? { sectionType: "nextPage" as const }
            : undefined;
      const res = engine.dispatchCommand(btnVm.id, params);
      if (res.status === "denied") {
        showToast(`[${res.denialCode}] ${res.messageZh}`);
      } else {
        renderAll();
      }
    });
    strip.appendChild(btn);
  }

  const addDivider = (): void => {
    const d = document.createElement("span");
    d.className = "divider";
    strip.appendChild(d);
  };
  addDivider();

  const undoBtn = document.createElement("button");
  undoBtn.textContent = `Undo (${engine.getHistory().undoBranch.length})`;
  undoBtn.disabled = engine.getHistory().undoBranch.length === 0;
  undoBtn.onclick = () => {
    prevPagesSnapshot = engine.getLayout().pages;
    engine.undo();
    renderAll();
  };
  strip.appendChild(undoBtn);

  const redoBtn = document.createElement("button");
  redoBtn.textContent = `Redo (${engine.getHistory().redoBranch.length})`;
  redoBtn.disabled = engine.getHistory().redoBranch.length === 0;
  redoBtn.onclick = () => {
    prevPagesSnapshot = engine.getLayout().pages;
    engine.redo();
    renderAll();
  };
  strip.appendChild(redoBtn);

  addDivider();

  // Mode toggles: Hide Page Whitespace (L9), Track Revisions (L0/L4), Read-Only (L0/L4)
  const cropBtn = document.createElement("button");
  cropBtn.textContent = placements.hidePageWhitespace
    ? "Whitespace: Cropped (L9)"
    : "Whitespace: Shown";
  if (placements.hidePageWhitespace) cropBtn.classList.add("active");
  cropBtn.onclick = () => {
    prevPagesSnapshot = engine.getLayout().pages;
    engine.setHidePageWhitespace(!placements.hidePageWhitespace);
    showToast(
      "L9 PageViewPlacement toggled whitespace crop with ZERO L8 reflow (100% PageBox === preserved)!",
      true,
    );
    renderAll();
  };
  strip.appendChild(cropBtn);

  const revBtn = document.createElement("button");
  const revOn = Boolean(state.doc.attrs.trackRevisions);
  revBtn.textContent = revOn ? "Track Changes: ON" : "Track Changes: OFF";
  if (revOn) revBtn.classList.add("active");
  revBtn.onclick = () => {
    engine.setDocumentFlags({ trackRevisions: !revOn });
    showToast(
      !revOn
        ? "Track Changes ON: Observe L4 Admission disable Structural Section/Table-Row commands immediately!"
        : "Track Changes OFF",
      true,
    );
    renderAll();
  };
  strip.appendChild(revBtn);

  const roBtn = document.createElement("button");
  const roOn = Boolean(state.doc.attrs.readOnly);
  roBtn.textContent = roOn ? "Read-Only: ON" : "Read-Only: OFF";
  if (roOn) roBtn.classList.add("active");
  roBtn.onclick = () => {
    engine.setDocumentFlags({ readOnly: !roOn });
    renderAll();
  };
  strip.appendChild(roBtn);

  // 2. Telemetry Layout Card
  const layoutEl = document.getElementById("telemetry-layout")!;
  layoutEl.innerHTML = [
    ["Total Pages", String(diag.totalPages)],
    ["Reflowed Pages", String(diag.reflowedPagesCount)],
    ["=== Reused Pages", String(diag.reusedPagesCount)],
    ["Para Cache Hits", String(diag.paragraphCacheHits)],
    [
      "Warm-Start Floats",
      `${diag.reusedFloatingObstacles} kept / ${diag.invalidatedFloatingObstacles} inv`,
    ],
    ["Feedback Passes", `${diag.feedbackPasses}${diag.oscillationClamped ? " (clamped)" : ""}`],
  ]
    .map(([k, v]) => `<div class="kv-box"><div class="k">${k}</div><div class="v">${v}</div></div>`)
    .join("");

  const pillsEl = document.getElementById("page-reuse-pills")!;
  pillsEl.innerHTML = layout.pages
    .map((p) => {
      const reused = prevPagesSnapshot.includes(p);
      return `<span class="page-pill ${reused ? "reused" : "reflowed"}">Page ${p.pageIndex + 1}: ${reused ? "=== Reused" : "Reflowed"}</span>`;
    })
    .join("");

  // 3. State / Selection / Annotations / Collab Card
  const collab = engine.getCollabState();
  const hist = engine.getHistory();
  document.getElementById("telemetry-state")!.textContent = [
    `Revision         : ${state.revision} | Summary: ${cmdSnap.selectionSummary}`,
    `ComparisonKey    : ${selectionComparisonKey(state.selection)}`,
    `StoredMarks (G1) : [${state.selection.storedMarks.join(", ")}] (0 empty text leaves in tree)`,
    `Annotations      : ${
      state.annotations.length === 0
        ? "none"
        : state.annotations.map((a) => `${a.kind}#${a.id}[${a.start}..${a.end}]`).join(", ")
    }`,
    `L6 History       : undo=${hist.undoBranch.length} (topId=${hist.undoBranch[hist.undoBranch.length - 1]?.entryId ?? "-"}) | redo=${hist.redoBranch.length}`,
    `L7 Collab        : client=${collab.clientId} | serverVer=${collab.version} | unconfirmedSteps=${collab.unconfirmed.length}`,
  ].join("\n");

  // 4. CommandState Table
  const cmdRows = Object.values(cmdSnap.items)
    .map(
      (it) =>
        `<tr>
          <td>${it.id}</td>
          <td class="${it.enabled ? "status-ok" : "status-denied"}">${it.enabled ? "ENABLED" : "DISABLED"}</td>
          <td>${it.active ? "ON" : "-"}</td>
          <td>${it.denialCode ?? "-"}</td>
        </tr>`,
    )
    .join("");
  document.getElementById("telemetry-commands")!.innerHTML =
    `<table class="cmd-table"><thead><tr><th>Command</th><th>Gate</th><th>Active</th><th>DenialCode</th></tr></thead><tbody>${cmdRows}</tbody></table>`;

  // 5. L5 Transaction Audit Stream
  const tracesEl = document.getElementById("telemetry-traces")!;
  tracesEl.innerHTML = engine
    .getTraces()
    .map(
      (t) =>
        `<div class="trace-item">
          <div class="meta">#${t.seq} [${t.source}] <strong>${t.label}</strong> · reflow=${t.reflowedPages} / ===reused=${t.reusedPages}</div>
          <div>Steps: ${t.stepsSummary.join(" -> ") || "(geometry/selection only)"}</div>
          ${t.mapRanges.length > 0 ? `<div>StepMap: ${t.mapRanges.join(", ")}</div>` : ""}
        </div>`,
    )
    .join("");
}

function renderAll(): void {
  renderCanvas();
  renderInspectorAndToolbar();
}

function mountScenarioButtons(): void {
  const bar = document.getElementById("scenario-bar")!;
  const addScenario = (label: string, fn: () => void): void => {
    const b = document.createElement("button");
    b.className = "scenario-btn";
    b.textContent = label;
    b.onclick = fn;
    bar.appendChild(b);
  };

  addScenario("1. Reset Showcase", () => resetWithShowcase());

  addScenario("2. Edit Page 1 -> Verify Page 2+ === Early-Exit", () => {
    prevPagesSnapshot = engine.getLayout().pages;
    engine.setSelection({ kind: "text", anchor: 1, head: 1 });
    engine.dispatchCommand("insert_text", { text: "[EditP1] " });
    const diag = engine.getLayout().diagnostics;
    showToast(
      `Edited Page 1: reflowed=${diag.reflowedPagesCount} page(s), === reference-reused=${diag.reusedPagesCount} trailing page(s)!`,
      true,
    );
    renderAll();
  });

  addScenario("3. Dual-Client OT Rebase + Selective Undo", () => {
    const baseDoc = createDocument([createParagraph([createText("Shared Document")])]);
    const server = new AuthoritativeCollabServer({ doc: baseDoc, annotations: [] });
    const clientA = new DocumentEngineCoordinator(baseDoc, [], "client_A");
    const clientB = new DocumentEngineCoordinator(baseDoc, [], "client_B");

    // Client A types at start; concurrently Client B types at end
    clientA.setSelection({ kind: "text", anchor: 1, head: 1 });
    clientA.dispatchCommand("insert_text", { text: "Alice:" });

    clientB.setSelection({ kind: "text", anchor: 16, head: 16 });
    clientB.dispatchCommand("insert_text", { text: " [BobPeerEdit]" });

    // Server sequences B first!
    const batchB = clientB.flushSendableCollabBatch()!;
    const accB = server.submitBatch(batchB);
    if (accB.accepted) {
      clientA.receiveRemoteCollabSteps(accB.newEnvelopes);
    }

    // Client A rebases and sends A's batch, then presses Selective Undo!
    const batchA = clientA.flushSendableCollabBatch()!;
    const accA = server.submitBatch(batchA);
    if (accA.accepted) {
      clientA.receiveRemoteCollabSteps(accA.newEnvelopes);
    }
    clientA.undo();

    engine = clientA;
    prevPagesSnapshot = [];
    renderAll();
    showToast(
      `OT + Selective Undo result: "${extractPlainText(engine.getState().doc)}" (Alice undid ONLY her prefix; Bob's concurrent edit survived!)`,
      true,
    );
  });

  addScenario("4. Corrupt Private Paste -> HTML Fallback + Bad Magic Asset", () => {
    prevPagesSnapshot = engine.getLayout().pages;
    const outcome = engine.paste({
      privateJson: "{corrupt_version: 999",
      html: '<p>FallbackFromHTML<img data-ref="bad_img" /></p>',
      resources: [
        {
          localRefId: "bad_img",
          bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
          claimedFileName: "fake.png",
        },
      ],
    });
    renderAll();
    if (outcome.status === "committed") {
      showToast(
        `Paste succeeded via ${outcome.usedCarrier}! Degradations: [${outcome.degradations.join(", ")}]`,
        true,
      );
    }
  });
}

function bindCanvasAndKeyboard(): void {
  const canvas = document.getElementById("doc-canvas") as HTMLCanvasElement;
  canvas.addEventListener("mousedown", (ev) => {
    const rect = canvas.getBoundingClientRect();
    prevPagesSnapshot = engine.getLayout().pages;
    const res = engine.clickScreenPoint(ev.clientX - rect.left, ev.clientY - rect.top);
    if (res.hitDynamicField) {
      showToast(
        `Case #09 Geometry Hit-Test: Clicked inside {PAGE} bounding box -> snapped cleanly to pos=${res.pos} (before field)!`,
        true,
      );
    }
    renderAll();
  });

  window.addEventListener("keydown", (ev) => {
    if (ev.metaKey || ev.ctrlKey) {
      if (ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        prevPagesSnapshot = engine.getLayout().pages;
        if (ev.shiftKey) engine.redo();
        else engine.undo();
        renderAll();
      }
      return;
    }
    if (ev.key === "Backspace") {
      ev.preventDefault();
      prevPagesSnapshot = engine.getLayout().pages;
      engine.dispatchCommand("delete_backward");
      renderAll();
    } else if (ev.key === "Delete") {
      ev.preventDefault();
      prevPagesSnapshot = engine.getLayout().pages;
      engine.dispatchCommand("delete_forward");
      renderAll();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      prevPagesSnapshot = engine.getLayout().pages;
      engine.dispatchCommand("enter_key");
      renderAll();
    } else if (ev.key.length === 1 && !ev.altKey) {
      prevPagesSnapshot = engine.getLayout().pages;
      const out = engine.dispatchCommand("insert_text", { text: ev.key });
      if (out.status === "denied") {
        showToast(`[${out.denialCode}] ${out.messageZh}`);
      }
      renderAll();
    }
  });
}

mountScenarioButtons();
bindCanvasAndKeyboard();
resetWithShowcase();
