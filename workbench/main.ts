import { selectionComparisonKey } from "../src/l2-selection/index.ts";
import {
  type HeaderFooterBandLayout,
  type RealizedTableCellBox,
  resolveEffectivePageTokenDelta,
} from "../src/l8-layout/index.ts";
import { paintFormOfCaret } from "../src/l9-view/index.ts";
import { type ClientId, WorkbenchController } from "./workbench-controller.ts";

const controller = new WorkbenchController();

function showToast(msg: string, isInfo = false): void {
  const el = document.getElementById("toast-banner")!;
  el.textContent = msg;
  el.className = isInfo ? "toast-banner info" : "toast-banner";
}

function drawTableCellBorders(
  ctx: CanvasRenderingContext2D,
  cell: RealizedTableCellBox,
  pageLeft: number,
  toScreenY: (localY: number) => number,
): void {
  const x = pageLeft + cell.x;
  const y = toScreenY(cell.y);
  const w = cell.width;
  const h = cell.height;

  if (cell.isRepeatedTableHeader) {
    ctx.fillStyle = "#eef4ff";
    ctx.fillRect(x, y, w, h);
  } else if (cell.effectiveRowSpan > 1 || cell.colSpan > 1) {
    ctx.fillStyle = "rgba(79, 140, 255, 0.05)";
    ctx.fillRect(x, y, w, h);
  }

  const drawEdge = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    closed: boolean,
    isContinuationSeam: boolean,
  ): void => {
    ctx.save();
    ctx.beginPath();
    if (isContinuationSeam || !closed) {
      ctx.strokeStyle = "#f5a623";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
    } else {
      ctx.strokeStyle = "#b8c4d9";
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
    }
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  };

  drawEdge(x, y, x + w, y, cell.borders.topClosed, cell.isContinuationFromPrevPage);
  drawEdge(x, y + h, x + w, y + h, cell.borders.bottomClosed, cell.continuesOnNextPage);
  drawEdge(x, y, x, y + h, cell.borders.leftClosed, false);
  drawEdge(x + w, y, x + w, y + h, cell.borders.rightClosed, false);
}

function drawHeaderFooterBand(
  ctx: CanvasRenderingContext2D,
  band: HeaderFooterBandLayout,
  pageLeft: number,
  toScreenY: (localY: number) => number,
  isActiveBand: boolean,
  activeCaretPos: number | null,
): void {
  const bx = pageLeft + band.x;
  const by = toScreenY(band.y);

  ctx.save();
  if (isActiveBand) {
    ctx.fillStyle = "rgba(79, 140, 255, 0.1)";
    ctx.fillRect(bx - 4, by - 2, band.width + 8, band.height + 4);
    ctx.strokeStyle = "#4f8cff";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(bx - 4, by - 2, band.width + 8, band.height + 4);
    ctx.setLineDash([]);
  } else {
    ctx.strokeStyle = "#eaedf3";
    ctx.lineWidth = 1;
    const ruleY = band.kind === "header" ? by + band.height : by;
    ctx.beginPath();
    ctx.moveTo(bx, ruleY);
    ctx.lineTo(bx + band.width, ruleY);
    ctx.stroke();
  }

  for (const line of band.lines) {
    const ly = toScreenY(line.y);
    for (const frag of line.fragments) {
      const fx = pageLeft + frag.x;
      const fy = toScreenY(frag.y);
      if (frag.isDynamicField) {
        ctx.fillStyle = "#fff3d6";
        ctx.strokeStyle = "#e09b27";
        ctx.lineWidth = 1;
        ctx.fillRect(fx, fy + 1, frag.width - 2, frag.height - 4);
        ctx.strokeRect(fx, fy + 1, frag.width - 2, frag.height - 4);
      }
      ctx.fillStyle = frag.isDynamicField ? "#9c5700" : isActiveBand ? "#1a1f2c" : "#6c768c";
      const weight = frag.marks.includes("bold") ? "700" : "400";
      ctx.font = `${weight} 11px "SF Mono", ui-monospace, monospace`;
      ctx.fillText(frag.text, fx + (frag.isDynamicField ? 3 : 0), fy + 13);
    }

    if (
      isActiveBand &&
      activeCaretPos !== null &&
      activeCaretPos >= line.posFrom &&
      activeCaretPos <= line.posTo
    ) {
      let caretX = pageLeft + line.x;
      for (const frag of line.fragments) {
        if (activeCaretPos <= frag.posFrom) {
          caretX = pageLeft + frag.x;
          break;
        }
        if (activeCaretPos >= frag.posTo) {
          caretX = pageLeft + frag.x + frag.width;
        } else if (frag.posTo > frag.posFrom) {
          const frac = (activeCaretPos - frag.posFrom) / (frag.posTo - frag.posFrom);
          caretX = pageLeft + frag.x + frag.width * frac;
          break;
        }
      }
      ctx.fillStyle = "#4f8cff";
      ctx.fillRect(caretX, ly + 1, 2, line.height - 2);
    }
  }

  // Small owner/inherited tag on right side when active
  if (isActiveBand) {
    const tag = `${band.slotKey} (owner Sec ${band.ownerSectionIndex + 1}${band.inherited ? " · linked" : ""})`;
    ctx.fillStyle = "#2b5fd9";
    ctx.font = "600 9.5px ui-monospace, monospace";
    const tw = ctx.measureText(tag).width;
    ctx.fillText(tag, bx + band.width - tw, by + 10);
  }
  ctx.restore();
}

function renderClientCanvas(canvasId: string, clientId: ClientId): void {
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const snap = controller.getClientRenderSnapshot(clientId);
  const { layout, placements: stack, selection, prevPages, activeSubflow } = snap;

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
    const isReusedRef = prevPages.includes(page);
    const pageLeft = padX + (stack.totalCanvasWidth - padX * 2 - page.pageWidth) / 2;
    const cropTop = pl.canonicalVisibleBounds.cropTop;
    const visH = pl.canonicalVisibleBounds.visibleHeight;

    ctx.save();
    ctx.beginPath();
    ctx.rect(pageLeft, pl.displayOffsetY, page.pageWidth, visH);
    ctx.clip();

    // Paper background
    ctx.fillStyle = snap.isTimeTraveling ? "#fbf8ef" : "#ffffff";
    ctx.fillRect(pageLeft, pl.displayOffsetY, page.pageWidth, visH);

    // Page border (green glow if `PageBox ===` reused from previous layout; amber if time-traveling)
    ctx.strokeStyle = snap.isTimeTraveling ? "#f5a623" : isReusedRef ? "#2ac769" : "#cfd5e2";
    ctx.lineWidth = snap.isTimeTraveling || isReusedRef ? 3 : 1;
    ctx.strokeRect(pageLeft + 0.5, pl.displayOffsetY + 0.5, page.pageWidth - 1, visH - 1);

    const toScreenY = (localY: number): number => pl.displayOffsetY + (localY - cropTop);

    // Header & Footer live subflow bands (hidden automatically in L9 `hidePageWhitespace` mode)
    if (pl.showHeaderFooter) {
      const bands = controller.getPageHeaderFooterBands(clientId, page.pageIndex);
      const isHeaderEditing =
        activeSubflow !== null &&
        activeSubflow.kind === "header" &&
        activeSubflow.ownerSectionIndex === bands.header.ownerSectionIndex &&
        activeSubflow.slotKey === bands.header.slotKey;
      const isFooterEditing =
        activeSubflow !== null &&
        activeSubflow.kind === "footer" &&
        activeSubflow.ownerSectionIndex === bands.footer.ownerSectionIndex &&
        activeSubflow.slotKey === bands.footer.slotKey;

      drawHeaderFooterBand(
        ctx,
        bands.header,
        pageLeft,
        toScreenY,
        isHeaderEditing,
        isHeaderEditing && activeSubflow.pageIndex === page.pageIndex
          ? activeSubflow.state.selection.head
          : null,
      );
      drawHeaderFooterBand(
        ctx,
        bands.footer,
        pageLeft,
        toScreenY,
        isFooterEditing,
        isFooterEditing && activeSubflow.pageIndex === page.pageIndex
          ? activeSubflow.state.selection.head
          : null,
      );
    } else if (pl.pageIndex > 0) {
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

    // 2D Table Grid Cells (`RealizedTableCellBox` merged rowSpan/colSpan & continuation dashed seams)
    if (page.tableCells && page.tableCells.length > 0) {
      for (const cell of page.tableCells) {
        drawTableCellBorders(ctx, cell, pageLeft, toScreenY);
      }
    }

    // Dim body slightly while editing header/footer subflow
    if (activeSubflow !== null) {
      ctx.save();
      ctx.globalAlpha = 0.45;
    }

    // Lines & Inline fragments
    const pageDelta = resolveEffectivePageTokenDelta(layout, page.pageIndex);
    for (const line of page.lines) {
      const ly = toScreenY(line.y);

      if (line.isRepeatedTableHeader && (!page.tableCells || page.tableCells.length === 0)) {
        ctx.fillStyle = "#eef4ff";
        ctx.fillRect(pageLeft + line.x, ly - 2, line.width, line.height);
      }

      // Selection range highlight (adjusted by O(1) pageTokenDelta for === reused pages)
      if (!selection.empty) {
        const lineFrom = line.posFrom + pageDelta;
        const lineTo = line.posTo + pageDelta;
        const overlapFrom = Math.max(lineFrom, selection.from);
        const overlapTo = Math.min(lineTo, selection.to);
        if (
          overlapTo > overlapFrom ||
          (selection.kind === "cell" &&
            overlapFrom === overlapTo &&
            overlapFrom >= selection.from &&
            overlapTo <= selection.to)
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

      for (const frag of line.fragments) {
        const fx = pageLeft + frag.x;
        const fy = toScreenY(frag.y);
        const isRtl = (frag.bidiLevel ?? 0) % 2 === 1;

        if (frag.isDynamicField) {
          ctx.fillStyle = "#fff3d6";
          ctx.strokeStyle = "#e09b27";
          ctx.lineWidth = 1;
          ctx.fillRect(fx, fy + 2, frag.width - 2, frag.height - 6);
          ctx.strokeRect(fx, fy + 2, frag.width - 2, frag.height - 6);
        } else if (isRtl) {
          // Subtle BiDi RTL run highlight
          ctx.fillStyle = "rgba(167, 139, 250, 0.14)";
          ctx.fillRect(fx, fy + 2, frag.width, frag.height - 5);
          ctx.strokeStyle = "rgba(139, 92, 246, 0.55)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(fx, fy + frag.height - 3);
          ctx.lineTo(fx + frag.width, fy + frag.height - 3);
          ctx.stroke();
        }

        ctx.fillStyle = frag.isDynamicField ? "#9c5700" : isRtl ? "#4c1d95" : "#1a1f2c";
        const weight = frag.marks.includes("bold") ? "700" : "400";
        ctx.font = `${weight} 13px "SF Mono", ui-monospace, monospace`;
        ctx.fillText(frag.text, fx + (frag.isDynamicField ? 4 : 0), fy + 16);
      }
    }

    if (activeSubflow !== null) {
      ctx.restore();
    }

    ctx.restore();
  }

  // Paint projected body caret via L9 `paintFormOfCaret` (with split-caret affinity flag!)
  if (activeSubflow === null) {
    const caret = paintFormOfCaret(layout, stack, selection.head, selection.affinity, padX);
    const caretColor = caret.isProjectedCollapsedCarrier
      ? "#f5a623"
      : clientId === "A"
        ? "#e03131"
        : "#7c3aed";
    ctx.fillStyle = caretColor;
    ctx.fillRect(caret.screenX, caret.screenY + 2, 2, caret.height - 4);

    // Split-caret affinity directional flag at top of caret
    const flagDir = selection.affinity === "forward" ? 5 : -5;
    ctx.fillRect(
      flagDir > 0 ? caret.screenX : caret.screenX + flagDir,
      caret.screenY + 2,
      Math.abs(flagDir) + 2,
      3,
    );

    if (clientId === controller.getActiveClientId()) {
      document.getElementById("caret-readout")!.textContent =
        `Client ${clientId} · Caret pos=${selection.head} · Affinity=${selection.affinity} (p${caret.pageIndex + 1}, x=${Math.round(caret.screenX)}${caret.isProjectedCollapsedCarrier ? " · Projected Carrier" : ""})`;
    }
  } else if (clientId === controller.getActiveClientId()) {
    document.getElementById("caret-readout")!.textContent =
      `Client ${clientId} · Subflow ${activeSubflow.slotKey} · pos=${activeSubflow.state.selection.head} (owner Sec ${activeSubflow.ownerSectionIndex + 1})`;
  }
}

function renderTimeTravelBar(): void {
  const activeId = controller.getActiveClientId();
  const headIdx = controller.getTimelineHeadIndex(activeId);
  const scrubIdx = controller.getScrubIndex(activeId);
  const isTT = controller.isTimeTraveling(activeId);

  const slider = document.getElementById("timeline-slider") as HTMLInputElement;
  slider.max = String(headIdx);
  slider.value = String(scrubIdx);
  slider.disabled = headIdx === 0;

  const prevBtn = document.getElementById("timeline-prev-btn") as HTMLButtonElement;
  const nextBtn = document.getElementById("timeline-next-btn") as HTMLButtonElement;
  prevBtn.disabled = scrubIdx <= 0;
  nextBtn.disabled = scrubIdx >= headIdx;

  const readout = document.getElementById("timeline-readout")!;
  const frames = controller.getTimelineFrames(activeId);
  const frameLabel = scrubIdx === 0 ? "Baseline" : (frames[scrubIdx - 1]?.label ?? "Live");
  readout.textContent = isTT
    ? `Frame ${scrubIdx} / ${headIdx} (${frameLabel} · Read-Only)`
    : `Frame ${headIdx} / ${headIdx} (Live)`;

  const liveBtn = document.getElementById("timeline-live-btn")!;
  liveBtn.classList.toggle("hidden", !isTT);

  const banner = document.getElementById("time-travel-banner")!;
  const bannerText = document.getElementById("time-travel-banner-text")!;
  const ttText = controller.getTimeTravelBanner(activeId);
  if (ttText) {
    bannerText.textContent = ttText;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function renderNetworkPanel(): void {
  const net = controller.getNetworkStatus();
  const pill = document.getElementById("convergence-pill")!;
  pill.textContent = `${net.convergenceStatus} · v${net.serverVersion}`;
  pill.className = `convergence-pill ${
    net.convergenceStatus === "CONVERGED"
      ? "converged"
      : net.convergenceStatus === "OFFLINE_BUFFERED"
        ? "offline"
        : "diverged"
  }`;

  const container = document.getElementById("network-controls")!;
  container.innerHTML = "";

  // Top row: AutoSync toggle + Sync All
  const topRow = document.createElement("div");
  topRow.className = "net-row";

  const autoBtn = document.createElement("button");
  autoBtn.textContent = net.autoSync ? "Auto-Sync: ON" : "Auto-Sync: OFF (Manual Queue)";
  if (net.autoSync) autoBtn.classList.add("active");
  autoBtn.onclick = () => {
    controller.setAutoSync(!net.autoSync);
    showToast(
      !net.autoSync
        ? "Auto-Sync enabled: draining online queues to quiescence."
        : "Manual Network Queue Mode enabled: edits stay in outbound flight queues until sent.",
      true,
    );
    renderAll();
  };

  const syncAllBtn = document.createElement("button");
  syncAllBtn.textContent = "Sync All Network";
  syncAllBtn.onclick = () => {
    const res = controller.syncAllNetwork();
    showToast(`Network synced -> ${res.convergenceStatus} (server v${res.serverVersion}).`, true);
    renderAll();
  };

  topRow.append(autoBtn, syncAllBtn);
  container.appendChild(topRow);

  // Per-client rows (A and B)
  for (const cid of ["A", "B"] as const) {
    const online = net.clientOnline[cid];
    const outCount = cid === "A" ? net.pendingOutboundA : net.pendingOutboundB;
    const inCount = cid === "A" ? net.pendingInboundA : net.pendingInboundB;
    const ver = cid === "A" ? net.clientVersionA : net.clientVersionB;
    const hist = controller.getEngine(cid).getHistory();

    const row = document.createElement("div");
    row.className = "net-row";

    const info = document.createElement("span");
    info.className = "mono-pill";
    info.textContent = `Client ${cid} v${ver} · Out:${outCount} In:${inCount}`;

    const btnGroup = document.createElement("div");
    btnGroup.className = "net-btn-group";

    const onlineBtn = document.createElement("button");
    onlineBtn.className = online ? "mini-btn active" : "mini-btn offline-btn";
    onlineBtn.textContent = online ? "Online" : "Offline";
    onlineBtn.onclick = () => {
      controller.setClientOnline(cid, !online);
      showToast(`Client ${cid} is now ${!online ? "ONLINE" : "OFFLINE"}.`, true);
      renderAll();
    };

    const sendBtn = document.createElement("button");
    sendBtn.className = "mini-btn";
    sendBtn.textContent = `Send ${cid}→S`;
    sendBtn.disabled = !online || outCount === 0;
    sendBtn.onclick = () => {
      const r = controller.sendClientToServer(cid);
      showToast(r.message, r.ok);
      renderAll();
    };

    const delivBtn = document.createElement("button");
    delivBtn.className = "mini-btn";
    delivBtn.textContent = `S→${cid}`;
    delivBtn.disabled = !online || inCount === 0;
    delivBtn.onclick = () => {
      const r = controller.deliverServerToClient(cid);
      showToast(r.message, r.ok);
      renderAll();
    };

    const undoBtn = document.createElement("button");
    undoBtn.className = "mini-btn";
    undoBtn.textContent = `Undo ${cid} (${hist.undoBranch.length})`;
    undoBtn.disabled = hist.undoBranch.length === 0;
    undoBtn.onclick = () => {
      controller.undo(cid);
      showToast(`Selective Undo executed on Client ${cid}.`, true);
      renderAll();
    };

    const redoBtn = document.createElement("button");
    redoBtn.className = "mini-btn";
    redoBtn.textContent = `Redo ${cid}`;
    redoBtn.disabled = hist.redoBranch.length === 0;
    redoBtn.onclick = () => {
      controller.redo(cid);
      renderAll();
    };

    btnGroup.append(onlineBtn, sendBtn, delivBtn, undoBtn, redoBtn);
    row.append(info, btnGroup);
    container.appendChild(row);
  }
}

function renderSubflowPanel(): void {
  const activeId = controller.getActiveClientId();
  const snap = controller.getClientRenderSnapshot(activeId);
  const isScrubbing = snap.isTimeTraveling;
  const mgr = controller.getSubflowManager(activeId);
  const session = snap.activeSubflow;

  const badge = document.getElementById("subflow-badge")!;
  if (session) {
    badge.textContent = `SUBFLOW: ${session.slotKey} (Sec ${session.sectionIndex + 1} -> Owner Sec ${session.ownerSectionIndex + 1}${session.inherited ? " · Linked" : ""})`;
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }

  const container = document.getElementById("subflow-controls")!;
  container.innerHTML = "";

  const row = document.createElement("div");
  row.className = "net-row";

  const status = document.createElement("span");
  status.className = "mono-pill";
  status.textContent = isScrubbing
    ? "Time-Travel Preview (Read-Only)"
    : session
      ? `Active: ${session.slotKey} | Focus: ${mgr.getFocusOwner().getSnapshot().owner}`
      : `Body Focus (${mgr.getFocusOwner().getSnapshot().owner})`;

  const btns = document.createElement("div");
  btns.className = "net-btn-group";

  const toggleHeaderBtn = document.createElement("button");
  toggleHeaderBtn.className = session?.kind === "header" ? "mini-btn active" : "mini-btn";
  toggleHeaderBtn.textContent = session?.kind === "header" ? "Exit Header" : "Edit Header";
  toggleHeaderBtn.disabled = isScrubbing;
  toggleHeaderBtn.onclick = () => {
    controller.toggleHeaderFooterSubflow("header", 0, activeId);
    renderAll();
  };

  const toggleFooterBtn = document.createElement("button");
  toggleFooterBtn.className = session?.kind === "footer" ? "mini-btn active" : "mini-btn";
  toggleFooterBtn.textContent = session?.kind === "footer" ? "Exit Footer" : "Edit Footer";
  toggleFooterBtn.disabled = isScrubbing;
  toggleFooterBtn.onclick = () => {
    controller.toggleHeaderFooterSubflow("footer", 0, activeId);
    renderAll();
  };

  btns.append(toggleHeaderBtn, toggleFooterBtn);

  if (session && session.sectionIndex > 0) {
    const linkBtn = document.createElement("button");
    linkBtn.className = session.inherited ? "mini-btn active" : "mini-btn";
    linkBtn.textContent = session.inherited
      ? "LinkToPrev: ON (Detach)"
      : "LinkToPrev: OFF (Relink)";
    linkBtn.disabled = isScrubbing;
    linkBtn.onclick = () => {
      controller.setSubflowLinkToPrevious(
        session.sectionIndex,
        session.slotKey,
        !session.inherited,
        activeId,
      );
      showToast(
        `Section ${session.sectionIndex + 1} ${session.slotKey} linkToPrevious -> ${!session.inherited}`,
        true,
      );
      renderAll();
    };
    btns.appendChild(linkBtn);
  }

  row.append(status, btns);
  container.appendChild(row);
}

function renderInspectorAndToolbar(): void {
  const activeId = controller.getActiveClientId();
  const engine = controller.getEngine(activeId);
  const snap = controller.getClientRenderSnapshot(activeId);
  const state = engine.getState();
  const layout = snap.layout;
  const diag = layout.diagnostics;
  const toolbarVm = engine.getToolbarViewModel();
  const cmdSnap = engine.getCommandStates();

  // 1. Toolbar projected strictly from L9 `getToolbarViewModel()`
  const strip = document.getElementById("toolbar-strip")!;
  strip.innerHTML = "";

  for (const btnVm of toolbarVm) {
    const btn = document.createElement("button");
    btn.textContent = btnVm.label;
    btn.disabled = btnVm.disabled || snap.isTimeTraveling;
    btn.title = btnVm.tooltipZh;
    if (btnVm.pressed) btn.classList.add("active");
    btn.addEventListener("click", () => {
      const params =
        btnVm.id === "insert_text"
          ? { text: "⚡" }
          : btnVm.id === "insert_section_break"
            ? { sectionType: "nextPage" as const }
            : undefined;
      const res = controller.dispatchActiveSurfaceCommand(btnVm.id, params, activeId);
      if (res.status === "denied") {
        showToast(`[${res.denialCode}] ${res.messageZh}`);
      } else if (res.status === "blocked_time_travel") {
        showToast(res.message);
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

  // View mode & Active client switcher
  const viewModeBtn = document.createElement("button");
  const isDual = controller.getViewMode() === "dual";
  viewModeBtn.textContent = isDual ? "View: Dual A|B" : "View: Single Focus";
  if (isDual) viewModeBtn.classList.add("active");
  viewModeBtn.onclick = () => {
    controller.setViewMode(isDual ? "single" : "dual");
    renderAll();
  };
  strip.appendChild(viewModeBtn);

  const clientSwitchBtn = document.createElement("button");
  clientSwitchBtn.textContent = `Active: Client ${activeId}`;
  clientSwitchBtn.classList.add("active");
  clientSwitchBtn.onclick = () => {
    controller.setActiveClient(activeId === "A" ? "B" : "A");
    renderAll();
  };
  strip.appendChild(clientSwitchBtn);

  addDivider();

  // Affinity toggle (BiDi split-caret)
  const affinityBtn = document.createElement("button");
  affinityBtn.textContent = `Affinity: ${snap.selection.affinity}`;
  affinityBtn.title = "Toggle BiDi split-caret affinity (backward | forward)";
  affinityBtn.disabled = snap.isTimeTraveling;
  affinityBtn.onclick = () => {
    const next = controller.toggleCaretAffinity(activeId);
    showToast(`Split-caret affinity switched to '${next}'.`, true);
    renderAll();
  };
  strip.appendChild(affinityBtn);

  // Header/Footer subflow quick toggle
  const hfBtn = document.createElement("button");
  const hasSubflow = snap.activeSubflow !== null;
  hfBtn.textContent = hasSubflow ? "Exit Header/Footer" : "Toggle Header/Footer Subflow";
  if (hasSubflow) hfBtn.classList.add("active");
  hfBtn.disabled = snap.isTimeTraveling;
  hfBtn.onclick = () => {
    controller.toggleHeaderFooterSubflow("header", 0, activeId);
    renderAll();
  };
  strip.appendChild(hfBtn);

  addDivider();

  // Mode toggles: Hide Page Whitespace (L9), Track Revisions (L0/L4), Read-Only (L0/L4)
  const cropBtn = document.createElement("button");
  const hideWs = controller.getHidePageWhitespace();
  cropBtn.textContent = hideWs ? "Whitespace: Cropped (L9)" : "Whitespace: Shown";
  if (hideWs) cropBtn.classList.add("active");
  cropBtn.onclick = () => {
    controller.setHidePageWhitespace(!hideWs);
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
  revBtn.disabled = snap.isTimeTraveling;
  revBtn.onclick = () => {
    controller.setDocumentFlags({ trackRevisions: !revOn }, activeId);
    showToast(
      !revOn
        ? "Track Changes ON: L4 Admission disables Structural Section/Table-Row commands immediately!"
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
  roBtn.disabled = snap.isTimeTraveling;
  roBtn.onclick = () => {
    controller.setDocumentFlags({ readOnly: !roOn }, activeId);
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
      const reused = snap.prevPages.includes(p);
      return `<span class="page-pill ${reused ? "reused" : "reflowed"}">Page ${p.pageIndex + 1}: ${reused ? "=== Reused" : "Reflowed"}</span>`;
    })
    .join("");

  // 3. State / Selection / Annotations / Collab Card
  const collab = engine.getCollabState();
  const hist = engine.getHistory();
  document.getElementById("telemetry-state")!.textContent = [
    `Active Client    : Client ${activeId} (${collab.clientId}) | Rev: ${state.revision}`,
    `Selection        : ${cmdSnap.selectionSummary} | Affinity: ${snap.selection.affinity}`,
    `ComparisonKey    : ${selectionComparisonKey(snap.selection)}`,
    `StoredMarks (G1) : [${snap.selection.storedMarks.join(", ")}] (0 empty text leaves)`,
    `Annotations      : ${
      snap.annotations.length === 0
        ? "none"
        : snap.annotations.map((a) => `${a.kind}#${a.id}[${a.start}..${a.end}]`).join(", ")
    }`,
    `L6 History       : undo=${hist.undoBranch.length} (topId=${hist.undoBranch[hist.undoBranch.length - 1]?.entryId ?? "-"}) | redo=${hist.redoBranch.length}`,
    `L7 Collab        : serverVer=${controller.getServer().getVersion()} | clientVer=${collab.version} | unconfirmed=${collab.unconfirmed.length}`,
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

function renderCanvasStage(): void {
  const stage = document.getElementById("canvas-stage")!;
  const paneA = document.getElementById("client-pane-a")!;
  const paneB = document.getElementById("client-pane-b")!;
  const activeId = controller.getActiveClientId();
  const isDual = controller.getViewMode() === "dual";
  const net = controller.getNetworkStatus();

  stage.className = isDual ? "canvas-stage dual-view" : "canvas-stage single-view";
  paneA.classList.toggle("hidden", !isDual && activeId !== "A");
  paneB.classList.toggle("hidden", !isDual && activeId !== "B");
  paneA.classList.toggle("active-client", activeId === "A");
  paneB.classList.toggle("active-client", activeId === "B");

  document.getElementById("client-a-meta")!.textContent =
    `v${net.clientVersionA} · Out:${net.pendingOutboundA} · In:${net.pendingInboundA}${net.clientOnline.A ? "" : " · OFFLINE"}`;
  document.getElementById("client-b-meta")!.textContent =
    `v${net.clientVersionB} · Out:${net.pendingOutboundB} · In:${net.pendingInboundB}${net.clientOnline.B ? "" : " · OFFLINE"}`;

  if (isDual || activeId === "A") {
    renderClientCanvas("doc-canvas-a", "A");
  }
  if (isDual || activeId === "B") {
    renderClientCanvas("doc-canvas-b", "B");
  }
}

function renderAll(): void {
  renderCanvasStage();
  renderTimeTravelBar();
  renderNetworkPanel();
  renderSubflowPanel();
  renderInspectorAndToolbar();
}

function mountScenarioButtons(): void {
  const bar = document.getElementById("scenario-bar")!;
  const scenarios: ReadonlyArray<{
    readonly id: 1 | 2 | 3 | 4 | 5 | 6 | 7;
    readonly label: string;
  }> = [
    { id: 1, label: "1. Multi-Domain Showcase" },
    { id: 2, label: "2. Page 1 Edit -> === Early-Exit" },
    { id: 3, label: "3. Dual-Client OT + Selective Undo" },
    { id: 4, label: "4. BiDi Split-Caret & Arrows" },
    { id: 5, label: "5. Header/Footer Subflow" },
    { id: 6, label: "6. 6-Cat Paste & Fallback" },
    { id: 7, label: "7. 65p/167-Float Perf Gate" },
  ];

  for (const sc of scenarios) {
    const b = document.createElement("button");
    b.className = "scenario-btn";
    b.textContent = sc.label;
    b.onclick = () => {
      const res = controller.runScenario(sc.id);
      renderAll();
      showToast(res.message, true);
    };
    bar.appendChild(b);
  }
}

function bindEvents(): void {
  const bindCanvas = (canvasId: string, clientId: ClientId): void => {
    const canvas = document.getElementById(canvasId) as HTMLCanvasElement;
    canvas.addEventListener("mousedown", (ev) => {
      const rect = canvas.getBoundingClientRect();
      const res = controller.handleCanvasClick(
        clientId,
        ev.clientX - rect.left,
        ev.clientY - rect.top,
      );
      if (res.hitDynamicField) {
        showToast(
          `Case #09 Geometry Hit-Test (${res.surface}): Clicked inside {PAGE} bounding box -> snapped cleanly to pos=${res.pos}!`,
          true,
        );
      }
      renderAll();
    });

    canvas.addEventListener("dblclick", (ev) => {
      const rect = canvas.getBoundingClientRect();
      const res = controller.handleCanvasDoubleClick(
        clientId,
        ev.clientX - rect.left,
        ev.clientY - rect.top,
      );
      if (res.target !== "body" && res.session) {
        showToast(
          `Entered ${res.target} subflow (${res.session.slotKey}, owner Sec ${res.session.ownerSectionIndex + 1}).`,
          true,
        );
      } else if (res.target === "body") {
        showToast("Returned focus to body document surface.", true);
      }
      renderAll();
    });
  };

  bindCanvas("doc-canvas-a", "A");
  bindCanvas("doc-canvas-b", "B");

  document.getElementById("focus-client-a-btn")!.addEventListener("click", () => {
    controller.setActiveClient("A");
    renderAll();
  });
  document.getElementById("focus-client-b-btn")!.addEventListener("click", () => {
    controller.setActiveClient("B");
    renderAll();
  });

  // Timeline Scrubber bindings
  const slider = document.getElementById("timeline-slider") as HTMLInputElement;
  slider.addEventListener("input", () => {
    const frameIdx = Number.parseInt(slider.value, 10);
    controller.scrubTimeline(frameIdx, controller.getActiveClientId());
    renderAll();
  });

  document.getElementById("timeline-prev-btn")!.addEventListener("click", () => {
    const cid = controller.getActiveClientId();
    controller.scrubTimeline(controller.getScrubIndex(cid) - 1, cid);
    renderAll();
  });

  document.getElementById("timeline-next-btn")!.addEventListener("click", () => {
    const cid = controller.getActiveClientId();
    controller.scrubTimeline(controller.getScrubIndex(cid) + 1, cid);
    renderAll();
  });

  const resumeLive = (): void => {
    controller.resumeLiveTimeline(controller.getActiveClientId());
    showToast("Resumed Live Timeline.", true);
    renderAll();
  };
  document.getElementById("timeline-live-btn")!.addEventListener("click", resumeLive);
  document.getElementById("time-travel-resume-btn")!.addEventListener("click", resumeLive);

  // Keyboard bindings
  window.addEventListener("keydown", (ev) => {
    if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) {
      return;
    }

    const activeId = controller.getActiveClientId();

    if (ev.metaKey || ev.ctrlKey) {
      if (ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        if (controller.isTimeTraveling(activeId)) {
          showToast(`${controller.getTimeTravelBanner(activeId)} — Resume Live to undo/redo.`);
          return;
        }
        if (ev.shiftKey) controller.redo(activeId);
        else controller.undo(activeId);
        renderAll();
      }
      return;
    }

    if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      controller.stepVisualArrow("left", activeId);
      renderAll();
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      controller.stepVisualArrow("right", activeId);
      renderAll();
    } else if (ev.key === "Backspace") {
      ev.preventDefault();
      const out = controller.dispatchActiveSurfaceCommand("delete_backward", undefined, activeId);
      if (out.status === "blocked_time_travel") showToast(out.message);
      else if (out.status === "denied") showToast(`[${out.denialCode}] ${out.messageZh}`);
      renderAll();
    } else if (ev.key === "Delete") {
      ev.preventDefault();
      const out = controller.dispatchActiveSurfaceCommand("delete_forward", undefined, activeId);
      if (out.status === "blocked_time_travel") showToast(out.message);
      else if (out.status === "denied") showToast(`[${out.denialCode}] ${out.messageZh}`);
      renderAll();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const out = controller.dispatchActiveSurfaceCommand("enter_key", undefined, activeId);
      if (out.status === "blocked_time_travel") showToast(out.message);
      else if (out.status === "denied") showToast(`[${out.denialCode}] ${out.messageZh}`);
      renderAll();
    } else if (ev.key.length === 1 && !ev.altKey) {
      const out = controller.dispatchActiveSurfaceCommand(
        "insert_text",
        { text: ev.key },
        activeId,
      );
      if (out.status === "blocked_time_travel") showToast(out.message);
      else if (out.status === "denied") showToast(`[${out.denialCode}] ${out.messageZh}`);
      renderAll();
    }
  });
}

mountScenarioButtons();
bindEvents();
renderAll();
showToast(controller.getLastBannerMessage(), true);
